const { Prisma } = require('@prisma/client');
const { config } = require('../config');
const { requireThat } = require('../middleware/http');
const { prisma, id, name, newest, scope, atomic, found } = require('./common');
const { estimate } = require('./shipping');
const { getParcel, listParcels, notify, product, value } = require('./warehouse');
const records = require('./customerRecords');

const policyDefaults = { allowAdvancePayment: false, allowPartialPayment: false, requirePaymentBeforeRelease: true };
const billable = ['In Transit', 'Arrived in Jamaica'];
const subtotal = ({ discount, ...charges }) => Object.values(charges).reduce((sum, amount) => sum + amount, 0);
const total = charges => subtotal(charges) - charges.discount;
const paymentStatus = (due, paid) => paid >= due ? 'PAID' : paid > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
const paymentView = ({ invoiceId, recordedBy, ...payment }) =>
  ({ ...payment, ...(invoiceId && { invoiceId }), status: 'SUCCESSFUL' });
const invoiceView = ({ details, exchangeRate, submittedAt, approvedAt, approvedBy, postedAt, ...fields }) => ({
  ...fields, ...details, currency: 'JMD', exchangeRate: Number(exchangeRate),
  submittedAt: submittedAt || undefined, approvedAt: approvedAt || undefined, approvedBy: approvedBy || undefined,
  postedAt: postedAt || undefined,
});

async function policy(db = prisma) {
  const row = await db.paymentPolicy.findUnique({ where: { id: 1 }, omit: { id: true } });
  return row || policyDefaults;
}

async function updatePolicy(data) {
  return atomic(tx => tx.paymentPolicy.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data, omit: { id: true } }));
}

async function getInvoice(db, invoiceId, user) {
  return found(await db.invoice.findFirst({ where: { id: invoiceId, ...scope(user),
    ...(user.role === 'CUSTOMER' && { status: 'POSTED' }) } }), 'Invoice not found.');
}

async function listInvoices(user) {
  return (await prisma.invoice.findMany({ where: { ...scope(user), ...(user.role === 'CUSTOMER' && { status: 'POSTED' }) },
    orderBy: newest })).map(invoiceView);
}

async function invoiceSummary(db, invoice) {
  const payments = await db.payment.findMany({ where: { customerId: invoice.customerId, simulated: invoice.demo, OR: [
    { invoiceId: invoice.id, purpose: 'INVOICE', currency: 'JMD' },
    { packageId: { in: invoice.details.packages.map(p => p.packageId) }, purpose: 'ADVANCE' },
  ] } });
  const paidAmount = payments.reduce((sum, payment) => sum + (payment.currency === 'USD'
    ? new Prisma.Decimal(payment.amount).times(invoice.exchangeRate).toDecimalPlaces(0).toNumber() : payment.amount), 0);
  return { invoiceId: invoice.id, total: invoice.total, paidAmount, outstandingAmount: Math.max(0, invoice.total - paidAmount),
    creditAmount: Math.max(0, paidAmount - invoice.total), status: paymentStatus(invoice.total, paidAmount) };
}

async function packageSummary(db, parcel, includeSimulation = false) {
  const packageId = parcel.id;
  const { customerId, invoice } = parcel;
  const estimateMinor = Math.round(estimate(parcel).total * 100);
  if (invoice?.status === 'POSTED') {
    const summary = await invoiceSummary(db, invoice);
    const packages = invoice.details.packages;
    const index = packages.findIndex(p => p.packageId === packageId);
    const finalAmount = total(packages[index].charges);
    const earlier = packages.slice(0, index).reduce((sum, p) => sum + total(p.charges), 0);
    const settled = Math.min(invoice.total, summary.paidAmount);
    const allocation = amount => invoice.total
      ? new Prisma.Decimal(settled).times(amount).dividedBy(invoice.total).toDecimalPlaces(0).toNumber() : 0;
    const paidAmount = allocation(earlier + finalAmount) - allocation(earlier);
    return { packageId, customerId, preference: 'POSTPAID',
      estimatedAmount: new Prisma.Decimal(estimateMinor).times(invoice.exchangeRate).toDecimalPlaces(0).toNumber(),
      finalAmount, paidAmount, outstandingAmount: finalAmount - paidAmount, creditAmount: 0, currency: 'JMD',
      status: paymentStatus(finalAmount, paidAmount) };
  }
  const payments = await db.payment.aggregate({ where: { packageId, customerId, purpose: 'ADVANCE', currency: 'USD',
    simulated: includeSimulation }, _sum: { amount: true } });
  const paidAmount = payments._sum.amount || 0;
  return { packageId, customerId, preference: parcel.preference, estimatedAmount: estimateMinor, finalAmount: null,
    paidAmount, outstandingAmount: null, creditAmount: 0, currency: 'USD', status: paidAmount ? 'ADVANCE_RECEIVED' : 'NOT_DUE' };
}

async function setPreference(packageId, user, { preference }) {
  return atomic(async tx => {
    const parcel = await getParcel(tx, packageId, user);
    const current = await packageSummary(tx, parcel);
    requireThat(preference === current.preference || (current.finalAmount === null && current.paidAmount === 0),
      409, 'Payment preference cannot be changed after invoicing or payment.');
    requireThat(preference !== 'PREPAID' || (await policy(tx)).allowAdvancePayment, 409, 'Advance payment is not enabled.');
    await tx.parcel.update({ where: { id: packageId }, data: { preference } });
    return { ...current, preference };
  });
}

async function billingCandidates(user, eligible, adminPackage) {
  const packages = await listParcels(user, { status: { in: billable }, invoiceId: null,
    ...(eligible && { billingApproved: true }) });
  return Promise.all(packages.map(async p => {
    const { freight, handling } = estimate(p);
    return { ...await adminPackage(p), customerId: p.customerId, branch: p.preAlert.details.destination,
      declaredValue: value(p.preAlert), freightUSD: freight, handlingUSD: handling, approved: p.billingApproved };
  }));
}

async function approveBilling(packageId, user) {
  return atomic(async tx => {
    const parcel = await getParcel(tx, packageId, user);
    requireThat(billable.includes(parcel.status) && !parcel.invoiceId, 409, 'Package is not eligible for billing.');
    await tx.parcel.update({ where: { id: packageId }, data: { billingApproved: true } });
  });
}

async function createInvoice(input, user) {
  const ids = [...new Set(input.packageIds)];
  return atomic(async tx => {
    const selected = await Promise.all(ids.map(packageId => getParcel(tx, packageId, user)));
    const first = selected[0];
    const branch = first.preAlert.details.destination;
    requireThat(selected.every(p => !p.invoiceId && p.billingApproved && billable.includes(p.status) &&
      input.customerId === p.customerId && p.preAlert.details.destination === branch),
    409, 'Select eligible packages from the same mailbox and branch.');
    const packages = selected.map(p => {
      const charges = Object.hasOwn(input.packageCharges, p.id) && input.packageCharges[p.id];
      requireThat(charges && total(charges) >= 0, 400, 'Provide valid charges and discounts for each package.');
      return { packageId: p.id, trackingNumber: p.trackingId, description: product(p.preAlert),
        weightLb: p.receipt.weight, weightKg: p.receipt.weight * 0.45359237, shippingMethod: p.method, charges };
    });
    const invoiceSubtotal = packages.reduce((sum, p) => sum + subtotal(p.charges), 0);
    requireThat(invoiceSubtotal <= 2_147_483_647, 400, 'Invoice subtotal exceeds the supported amount.');
    const invoice = await tx.invoice.create({ data: { id: id('INV'), customerId: input.customerId,
      details: { customerName: name(first.customer), mailboxId: first.customer.mailboxId, branch, packages, notes: input.notes },
      exchangeRate: input.exchangeRate, subtotal: invoiceSubtotal, total: packages.reduce((sum, p) => sum + total(p.charges), 0),
      demo: first.customer.demoAccount, assigned: { connect: ids.map(packageId => ({ id: packageId })) },
    } });
    await records.activity(tx, input.customerId, user.id, 'Invoice generated', { invoiceId: invoice.id });
    return invoiceView(invoice);
  });
}

async function editInvoice(invoiceId, input, user) {
  return atomic(async tx => {
    const invoice = await getInvoice(tx, invoiceId, user);
    requireThat(invoice.status === 'DRAFT', 409, 'Only draft invoices can be edited.');
    const packages = invoice.details.packages.map(pkg => {
      const charges = Object.hasOwn(input.packageCharges, pkg.packageId) && input.packageCharges[pkg.packageId];
      requireThat(charges && total(charges) >= 0, 400, 'Provide valid charges for every assigned package.');
      return { ...pkg, charges };
    });
    const invoiceSubtotal = packages.reduce((sum, p) => sum + subtotal(p.charges), 0);
    requireThat(invoiceSubtotal <= 2_147_483_647, 400, 'Invoice subtotal exceeds the supported amount.');
    return invoiceView(await tx.invoice.update({ where: { id: invoiceId }, data: {
      details: { ...invoice.details, notes: input.notes, packages }, exchangeRate: input.exchangeRate,
      subtotal: invoiceSubtotal, total: packages.reduce((sum, p) => sum + total(p.charges), 0),
    } }));
  });
}

async function moveInvoice(invoiceId, user, action) {
  return atomic(async tx => {
    const invoice = await getInvoice(tx, invoiceId, user);
    const allowed = { submit: ['DRAFT'], post: ['PENDING_APPROVAL'], cancel: ['DRAFT', 'PENDING_APPROVAL'] };
    requireThat(allowed[action].includes(invoice.status), 409, 'Invoice status does not permit this action.');
    const now = new Date();
    const updates = {
      submit: { status: 'PENDING_APPROVAL', submittedAt: now },
      post: { status: 'POSTED', postedAt: now, approvedAt: now, approvedBy: user.id },
      cancel: { status: 'CANCELLED' },
    };
    const row = await tx.invoice.update({ where: { id: invoiceId }, data: updates[action] });
    if (action === 'cancel') await tx.parcel.updateMany({ where: { invoiceId }, data: { invoiceId: null } });
    await records.activity(tx, invoice.customerId, user.id, 'Invoice: ' + row.status, { invoiceId });
    if (action === 'post') await records.notification(tx, invoice.customerId, invoiceId,
      'Invoice available', 'Your posted invoice ' + invoiceId + ' is available in your portal.');
    return invoiceView(row);
  });
}

async function listPayments(user) {
  return (await prisma.payment.findMany({ where: scope(user), orderBy: newest })).map(paymentView);
}

function checkAmount(amount, remaining, settings) {
  requireThat(amount <= remaining, 409, 'Payment exceeds outstanding balance.');
  requireThat(settings.allowPartialPayment || amount === remaining, 409, 'Partial payment is disabled.');
}

async function advancePayment(input, user) {
  requireThat(config.demoPayments, 404, 'Route not found.');
  return atomic(async tx => {
    const parcel = await getParcel(tx, input.packageId, user);
    const settings = await policy(tx);
    requireThat(settings.allowAdvancePayment, 409, 'Advance payment is disabled.');
    const summary = await packageSummary(tx, parcel);
    requireThat(summary.finalAmount === null && summary.preference === 'PREPAID' && parcel.status !== 'Completed',
      409, 'Package is not eligible for advance payment.');
    checkAmount(input.amount, summary.estimatedAmount - summary.paidAmount, settings);
    const payment = await tx.payment.create({ data: { ...input, id: id('PAY'), customerId: parcel.customerId,
      currency: 'USD', method: 'CARD', purpose: 'ADVANCE', simulated: true } });
    await notify(tx, parcel, payment.id, 'Advance Payment Successful', 'Your simulated advance payment was recorded.');
    return paymentView(payment);
  });
}

async function invoicePayment(input, user, simulated) {
  if (simulated) requireThat(config.demoPayments, 404, 'Route not found.');
  return atomic(async tx => {
    const invoice = await getInvoice(tx, input.invoiceId, user);
    requireThat(invoice.status === 'POSTED' && invoice.demo === simulated, 409, 'Invoice is not available for this payment method.');
    const summary = await invoiceSummary(tx, invoice);
    checkAmount(input.amount, summary.outstandingAmount, await policy(tx));
    const packageId = invoice.details.packages[0].packageId;
    return paymentView(await tx.payment.create({ data: { ...input, id: id('PAY'), customerId: invoice.customerId,
      packageId, currency: 'JMD', purpose: 'INVOICE', simulated, ...(!simulated && { recordedBy: user.id }) } }));
  });
}

module.exports = { policy, updatePolicy, getInvoice, listInvoices, invoiceView, invoiceSummary, packageSummary, setPreference,
  billingCandidates, approveBilling, createInvoice, editInvoice, moveInvoice, listPayments, advancePayment, invoicePayment };
