const { config } = require('../config');
const { requireThat } = require('../middleware/http');
const { prisma, id, day, name, newest, scope, atomic, found, freightName } = require('./common');
const { estimate, attachment } = require('./shipping');
const records = require('./customerRecords');

const customerJoin = { include: { user: true } };
const compactAlert = { omit: { invoiceData: true } };
const alertJoin = { customer: customerJoin, parcel: { select: { id: true } } };
const parcelJoin = { customer: customerJoin, preAlert: compactAlert, invoice: true };
const parcelOrder = { receivedAt: 'desc' };
const manifestJoin = { packages: { select: { id: true }, orderBy: { id: 'asc' } } };

const product = alert => alert.details.items.map(item => item.description).join(', ');
const value = alert => alert.details.items.reduce((sum, item) => sum + item.value, 0);
const quantity = alert => alert.details.items.reduce((sum, item) => sum + item.quantity, 0);
const fileUrl = alert => alert.details.invoiceMime ? '/api/pre-alerts/' + alert.id + '/invoice' : undefined;

const requiresDeliveryCode = alert => alert.details.deliveryCodeRequired === true || Boolean(alert.deliveryCode);

function customerAlert(alert) {
  return { id: alert.id, product: product(alert), retailer: alert.details.retailer, trackingNumber: alert.trackingNumber,
    submittedDate: day(alert.createdAt), status: alert.status === 'Accepted' ? 'Awaiting Arrival' : alert.status,
    deliveryCodeRequired: requiresDeliveryCode(alert),
    shippingPreference: freightName(alert.method), correctionNote: alert.details.correctionNote,
    packageId: alert.parcel?.id, carrier: alert.details.carrier, orderNumber: alert.details.orderNumber,
    items: alert.details.items, notes: alert.details.notes,
    invoice: { name: alert.details.invoice, url: fileUrl(alert) } };
}

async function getCustomerAlert(alertId, user) {
  return customerAlert(found(await prisma.preAlert.findFirst({
    where: { id: alertId, ...scope(user) }, ...compactAlert, include: { parcel: alertJoin.parcel },
  }), 'Pre-alert not found.'));
}

function adminAlert(alert) {
  const { customer, details } = alert;
  return { id: alert.id, customer: name(customer), mailbox: customer.mailboxId, email: customer.user.email,
    customerId: customer.id, account: customer.accountType, retailer: details.retailer, carrier: details.carrier,
    tracking: alert.trackingNumber, item: product(alert), value: '$' + value(alert).toFixed(2), quantity: quantity(alert),
    invoice: details.invoice, invoiceUrl: fileUrl(alert), invoiceSize: details.invoiceSize, date: day(alert.createdAt),
    submittedTime: alert.createdAt.toISOString(), status: alert.status, correctionNote: details.correctionNote,
    deliveryCodeRequired: requiresDeliveryCode(alert), review: details.review, acceptedAt: details.acceptedAt, expectedArrival: details.expectedArrival,
    destination: details.destination, shippingMethod: alert.method, customerNotes: details.notes, orderNumber: details.orderNumber };
}

async function listAlerts(user, filter = {}) {
  const admin = user.role === 'ADMIN';
  const alerts = await prisma.preAlert.findMany({ where: { ...scope(user), ...filter }, ...compactAlert,
    include: admin ? alertJoin : { parcel: alertJoin.parcel }, orderBy: newest });
  return alerts.map(admin ? adminAlert : customerAlert);
}

function alertData(customer, input) {
  const { invoice, shippingPreference, trackingNumber, ...details } = input;
  const invoiceData = attachment(invoice);
  return {
    trackingNumber, trackingKey: trackingNumber.toUpperCase(),
    method: shippingPreference === 'Air Freight' ? 'Air' : 'Sea',
    details: { ...details, destination: customer.branch, invoice: invoice.name,
      ...(invoiceData && { invoiceMime: invoice.contentType, invoiceSize: invoiceData.length + ' bytes' }) },
    invoiceData,
  };
}

async function createAlert(customer, input) {
  requireThat(input.deliveryCodeRequired === true, 400, 'Delivery Security Code Required must be checked.');
  const data = alertData(customer, input);
  requireThat(data.invoiceData, 400, 'Upload the purchase invoice contents.');
  const alert = await prisma.preAlert.create({
    data: { id: id('PA'), customerId: customer.id, ...data }, ...compactAlert,
  });
  return customerAlert(alert);
}

async function resubmitAlert(alertId, user, input) {
  const data = alertData(user.customer, input);
  return atomic(async tx => {
    const where = { id: alertId, ...scope(user) };
    const alert = found(await tx.preAlert.findFirst({ where, ...compactAlert }));
    requireThat(alert.status === 'Correction Required', 409, 'Only a pre-alert requiring correction can be resubmitted.');
    const sameTracking = data.trackingKey === alert.trackingKey;
    const keepFile = !data.invoiceData && data.details.invoice === alert.details.invoice;
    requireThat(data.invoiceData || (keepFile && alert.details.invoiceMime), 400, 'Upload the purchase invoice contents.');
    const updated = await tx.preAlert.update({ where, ...compactAlert, data: {
      ...data, invoiceData: keepFile ? undefined : data.invoiceData,
      details: { ...data.details, deliveryCodeRequired: requiresDeliveryCode(alert) || data.details.deliveryCodeRequired === true, ...(keepFile && alert.details.invoiceMime && {
        invoiceMime: alert.details.invoiceMime, invoiceSize: alert.details.invoiceSize,
      }) },
      status: 'Pending Review', createdAt: new Date(),
      ...(!sameTracking && { deliveryCode: null, codeUpdatedAt: null }),
    } });
    return customerAlert(updated);
  });
}

async function reviewAlert(alertId, input) {
  requireThat(input.status === 'Accepted' ? input.review?.checklist.every(Boolean) : input.note,
    400, input.status === 'Accepted' ? 'Complete the review checklist.' : 'Enter a correction message.');
  return atomic(async tx => {
    const alert = found(await tx.preAlert.findUnique({ where: { id: alertId }, ...compactAlert }));
    requireThat(alert.status === 'Pending Review', 409, 'This declaration is no longer pending review.');
    const updated = await tx.preAlert.update({ where: { id: alertId }, data: { status: input.status,
      details: { ...alert.details, ...(input.review && { review: input.review }),
        ...(input.status === 'Accepted' ? { acceptedAt: new Date().toISOString(),
          ...(input.expectedArrival && { expectedArrival: input.expectedArrival }) } : { correctionNote: input.note }) },
    }, ...compactAlert, include: alertJoin });
    await records.notification(tx, alert.customerId, id('REVIEW'), 'Pre-alert ' + input.status.toLowerCase(),
      input.status === 'Accepted' ? 'Your parcel is awaiting arrival at the USA warehouse.' : input.note, { preAlertId: alertId });
    return adminAlert(updated);
  });
}

async function invoiceFile(alertId, user) {
  const alert = found(await prisma.preAlert.findFirst({ where: { id: alertId, ...scope(user) },
    select: { details: true, invoiceData: true } }));
  found(alert.invoiceData, 'Invoice attachment not found.');
  return { name: alert.details.invoice, contentType: alert.details.invoiceMime, bytes: Buffer.from(alert.invoiceData) };
}

function deliveryCode(alert) {
  return alert.status !== 'Received' && requiresDeliveryCode(alert) ? {
    preAlertId: alert.id, required: true, code: alert.deliveryCode, updatedAt: alert.codeUpdatedAt,
  } : null;
}

async function readCode(alertId, user) {
  return deliveryCode(found(await prisma.preAlert.findFirst({ where: { id: alertId, ...scope(user) }, ...compactAlert })));
}

async function updateCode(alertId, user, code) {
  return atomic(async tx => {
    const where = { id: alertId, ...scope(user) };
    const alert = found(await tx.preAlert.findFirst({ where, ...compactAlert }));
    requireThat(alert.status !== 'Received', 409, 'This package is no longer eligible.');
    const updated = await tx.preAlert.update({ where, data: {
      details: { ...alert.details, deliveryCodeRequired: code !== null || requiresDeliveryCode(alert) },
      ...(code !== undefined && { deliveryCode: code, codeUpdatedAt: code ? new Date() : null }),
    },
      ...compactAlert });
    return deliveryCode(updated);
  });
}

function receipt(parcel) {
  const { rate, handling, ...fields } = parcel.receipt;
  return { ...fields, id: parcel.id, trackingId: parcel.trackingId, preAlertId: parcel.preAlertId, method: parcel.method,
    customer: name(parcel.customer), mailbox: parcel.customer.mailboxId, tracking: parcel.preAlert.trackingNumber,
    receivedAt: parcel.receivedAt };
}

async function receive(alertId, input, actorId) {
  requireThat(input.condition === 'Good' || input.notes, 400, 'Enter inspection notes.');
  return atomic(async tx => {
    const alert = found(await tx.preAlert.findUnique({ where: { id: alertId }, ...compactAlert }));
    requireThat(alert.status === 'Accepted', 409, 'Parcel is not eligible or already received.');
    requireThat(alert.method === input.method, 409, 'Customer shipping method cannot be changed.');
    const { method, photo, photoName, deliveryCode, deliveryCodeVerified, ...fields } = input;
    if (requiresDeliveryCode(alert)) {
      requireThat(alert.deliveryCode, 409, 'Delivery security code required. Ask the customer to provide it before receiving.');
      requireThat(deliveryCodeVerified === true && deliveryCode, 409, 'Verify the retailer delivery security code at intake.');
      requireThat(deliveryCode === alert.deliveryCode, 409, 'The delivery security code does not match.');
    }
    requireThat(!photoName || photo, 400, 'Upload the inspection photo contents.');
    const inspection = photo && records.fileData('Inspection photo', photo);
    const parcel = await tx.parcel.create({ data: { id: id('PKG'), trackingId: id('SRL-TRK'),
      customerId: alert.customerId, preAlertId: alertId, method,
      receipt: { ...fields, photoName: inspection?.name || '', ...config.rates[method] },
      events: { create: { status: 'Received' } },
    }, include: parcelJoin });
    await tx.preAlert.update({ where: { id: alertId }, data: { status: 'Received', deliveryCode: null, codeUpdatedAt: null },
      select: { id: true } });
    if (inspection) await tx.privateFile.create({ data: { ...inspection, customerId: alert.customerId, packageId: parcel.id } });
    await records.activity(tx, alert.customerId, actorId, 'Parcel received', { packageId: parcel.id });
    await notify(tx, parcel, 'PACKAGE_RECEIVED', 'Package Received at USA Warehouse',
      'Your package has been received at our USA warehouse.');
    return receipt(parcel);
  });
}

async function notify(tx, parcel, eventKey, title, message) {
  await tx.notification.create({ data: { customerId: parcel.customerId, packageId: parcel.id,
    preAlertId: parcel.preAlertId, product: product(parcel.preAlert), shippingMethod: parcel.method,
    weight: parcel.receipt.weight, estimatedCharges: estimate(parcel).total, title, message, eventKey } });
}

async function getParcel(db, packageId, user) {
  return found(await db.parcel.findFirst({ where: { id: packageId, ...scope(user) }, include: parcelJoin }), 'Package not found.');
}

function listParcels(user, filter = {}) {
  return prisma.parcel.findMany({ where: { ...scope(user), ...filter }, include: parcelJoin, orderBy: parcelOrder });
}

async function transition(tx, parcels, status) {
  const packageIds = parcels.map(parcel => parcel.id);
  const leavesWarehouse = ['In Transit', 'Out for Delivery', 'Completed'].includes(status);
  await tx.parcel.updateMany({ where: { id: { in: packageIds } },
    data: { status, ...(leavesWarehouse && { storageLocation: null }) } });
  await tx.trackingEvent.createMany({ data: packageIds.map(packageId => ({ packageId, status })) });
  if (['In Transit', 'Arrived in Jamaica', 'Ready for Pickup', 'Out for Delivery', 'Completed'].includes(status)) {
    await tx.notification.createMany({ data: parcels.map(p => ({ customerId: p.customerId,
      packageId: p.id, preAlertId: p.preAlertId, title: status === 'Completed' ? 'Parcel delivered' : status,
      message: 'Your parcel status is now ' + status.toLowerCase() + '.', product: '', shippingMethod: p.method,
      weight: p.receipt.weight, estimatedCharges: estimate(p).total, eventKey: status })) });
  }
}

function manifest(row) {
  const { packages, dispatchedAt, arrivedAt, ...fields } = row;
  return { ...fields, packageIds: packages.map(p => p.id), dispatchedAt: dispatchedAt || undefined, arrivedAt: arrivedAt || undefined };
}

async function listManifests() {
  return (await prisma.manifest.findMany({ include: manifestJoin, orderBy: newest })).map(manifest);
}

async function createManifest({ method, packageIds }) {
  return atomic(async tx => {
    const requested = packageIds && [...new Set(packageIds)];
    const packages = await tx.parcel.findMany({ where: { method, status: 'Ready to Dispatch', manifestId: null,
      ...(requested && { id: { in: requested } }) } });
    requireThat(packages.length && (!requested || requested.length === packages.length), 409, 'Select only eligible packages.');
    const row = await tx.manifest.create({ data: { id: id('MNF-' + method.toUpperCase()), method,
      totalWeight: packages.reduce((total, parcel) => total + parcel.receipt.weight, 0), origin: 'Florida, USA',
      destination: 'Jamaica', packages: { connect: packages.map(p => ({ id: p.id })) },
    }, include: manifestJoin });
    await transition(tx, packages, 'Manifest Assigned');
    return manifest(row);
  });
}

async function moveManifest(manifestId, arrive) {
  return atomic(async tx => {
    const row = found(await tx.manifest.findUnique({ where: { id: manifestId }, include: { packages: true } }));
    const expected = arrive ? 'Dispatched' : 'Draft';
    const packageStatus = arrive ? 'In Transit' : 'Manifest Assigned';
    requireThat(row.status === expected && row.packages.length && row.packages.every(p => p.status === packageStatus),
      409, 'Manifest or package status does not permit this action.');
    await transition(tx, row.packages, arrive ? 'Arrived in Jamaica' : 'In Transit');
    return manifest(await tx.manifest.update({ where: { id: manifestId }, data: arrive ?
      { status: 'Arrived', arrivedAt: new Date() } : { status: 'Dispatched', dispatchedAt: new Date() }, include: manifestJoin }));
  });
}

module.exports = { listAlerts, getCustomerAlert, createAlert, resubmitAlert, reviewAlert, invoiceFile, readCode, updateCode, receipt, receive,
  getParcel, listParcels, transition, listManifests, createManifest, moveManifest, manifest, manifestJoin, parcelJoin,
  product, value, quantity, fileUrl, notify };
