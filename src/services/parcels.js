const { config } = require('../config');
const { requireThat } = require('../middleware/http');
const { prisma, atomic, found, name, freightName, floridaDay } = require('./common');
const warehouse = require('./warehouse');
const billing = require('./billing');
const { estimate } = require('./shipping');
const records = require('./customerRecords');

const dimensions = p => [p.receipt.length, p.receipt.width, p.receipt.height].join(' × ') + ' in';
const stage = status => ({
  'In Transit': 'transit', 'Arrived in Jamaica': 'jamaica', 'Ready for Pickup': 'ready',
  'Out for Delivery': 'delivery', Completed: 'completed',
})[status] || 'usa';
const location = status => stage(status) === 'usa' ? 'Florida' : stage(status) === 'transit' ? 'Transit' : 'Jamaica';

async function adminPackage(p) {
  const payment = await billing.packageSummary(prisma, p);
  return { id: p.id, customer: name(p.customer), mailbox: p.customer.mailboxId, tracking: p.preAlert.trackingNumber,
    trackingId: p.trackingId, item: warehouse.product(p.preAlert), weight: p.receipt.weight,
    dimensions: dimensions(p), method: p.method, receivedAt: p.receivedAt, status: p.status,
    invoice: payment.finalAmount === null ? 'Not Issued' : 'Issued', location: location(p.status),
    storageLocation: p.storageLocation, handover: p.handover, payment: ({
      PAID: 'Paid', PARTIALLY_PAID: 'Partially Paid', UNPAID: 'Unpaid', ADVANCE_RECEIVED: 'Advance Received', NOT_DUE: 'Not Due',
    })[payment.status] };
}

async function customerPackage(p) {
  const payment = await billing.packageSummary(prisma, p);
  const final = payment.finalAmount !== null;
  const currentStage = stage(p.status);
  return { id: p.id, preAlertId: p.preAlertId, product: warehouse.product(p.preAlert),
    retailer: p.preAlert.details.retailer, trackingNumber: p.trackingId, retailerTracking: p.preAlert.trackingNumber,
    method: freightName(p.method), weight: p.receipt.weight, status: currentStage === 'usa' ? 'Received in USA' : p.status,
    stage: currentStage, actionRequired: final && payment.outstandingAmount > 0,
    charges: final ? payment.finalAmount / 100 : estimate(p).total,
    chargeType: final ? payment.status === 'PAID' ? 'Paid' : 'Final invoice' : 'Estimated',
    invoiceId: final ? p.invoiceId : undefined,
    customerName: name(p.customer), mailboxId: p.customer.mailboxId, quantity: warehouse.quantity(p.preAlert),
    purchaseValue: warehouse.value(p.preAlert),
    receivedDate: p.receivedAt.toLocaleDateString('en-GB', { timeZone: 'America/New_York' }), dimensions: dimensions(p),
    documents: [{ name: p.preAlert.details.invoice, url: warehouse.fileUrl(p.preAlert) }],
    origin: 'Florida, USA', destination: p.preAlert.details.destination };
}

async function listCustomerPackages(user, preview) {
  const items = preview === 'empty' ? [] : await Promise.all((await warehouse.listParcels(user)).map(customerPackage));
  const active = items.filter(p => p.stage !== 'completed');
  return { items, summary: { total: active.length, atUsaWarehouse: active.filter(p => p.stage === 'usa').length,
    inTransit: active.filter(p => p.stage === 'transit').length, actionRequired: active.filter(p => p.actionRequired).length } };
}

const tracking = {
  usa: ['Received in USA', 'Florida, USA Warehouse', 0],
  transit: ['In Transit', 'On the way to Jamaica', 1],
  jamaica: ['Arrived in Jamaica', 'Jamaica Warehouse', 2],
  ready: ['Ready for Pickup', 'Jamaica Warehouse', 2],
  delivery: ['Out for Delivery', 'Jamaica', 2],
  completed: ['Completed', 'Jamaica', 3],
};

async function tracked(p) {
  const parcel = await customerPackage(p);
  const [trackingStatus, location, progress] = tracking[parcel.stage];
  return { ...parcel, trackingStatus, location, progress };
}

async function track(user, input, detail = false) {
  const query = input.trim().toUpperCase();
  const filter = !detail && (!query || query === user.customer.mailboxId.toUpperCase()) ? {} : {
    OR: [{ trackingId: query }, { preAlert: { trackingKey: query } }],
  };
  const matches = await warehouse.listParcels(user, filter);
  if (!matches.length && Object.keys(filter).length) return null;
  if (!detail) return Promise.all(matches.map(tracked));
  const p = matches[0];
  const rows = await prisma.trackingEvent.findMany({ where: { packageId: p.id }, orderBy: { createdAt: 'desc' } });
  const events = rows.filter(row => row.status === 'Received' || stage(row.status) !== 'usa').map(row => {
    const [title, location] = tracking[stage(row.status)];
    return { title: row.status === 'Received' ? 'Received at USA Warehouse' : title, location,
      description: row.status === 'Received' ? 'Your package was physically received and verified at our USA facility.' :
        'Shipment status updated.',
      date: row.createdAt.toISOString() };
  });
  return { ...await tracked(p), estimatedArrival: p.preAlert.details.expectedArrival, events };
}

function shippingEstimate(p) {
  const { weight, length, width, height } = p.receipt;
  const { volume, chargeable, ...charges } = estimate(p);
  return { id: p.id.replace(/^PKG-/, 'EST-'), packageId: p.id, preAlertId: p.preAlertId, customerName: name(p.customer),
    mailboxId: p.customer.mailboxId, product: warehouse.product(p.preAlert), retailer: p.preAlert.details.retailer,
    trackingNumber: p.trackingId, shippingMethod: freightName(p.method), receivedDate: p.receivedAt,
    origin: 'Florida, USA', destination: p.preAlert.details.destination, weight, weightKg: weight * 0.45359237,
    length, width, height, volumetricWeight: volume, chargeableWeight: chargeable, ...charges, currency: 'USD', status: 'Estimated' };
}

async function updateStatus(packageId, user, status, handover) {
  const from = { Processing: ['Received'], 'Ready to Dispatch': ['Received', 'Processing'],
    'Ready for Pickup': ['Arrived in Jamaica'], 'Out for Delivery': ['Arrived in Jamaica', 'Ready for Pickup'],
    Completed: ['Arrived in Jamaica', 'Ready for Pickup', 'Out for Delivery'] };
  const parcel = await atomic(async tx => {
    const parcel = await warehouse.getParcel(tx, packageId, user);
    requireThat(from[status].includes(parcel.status), 409, 'Package status does not permit this action.');
    if (status === 'Completed') {
      requireThat(handover && handover.trackingId.toUpperCase() === parcel.trackingId.toUpperCase(),
        409, 'Scan the parcel tracking ID and record a signature before completing handover.');
      requireThat(handover.method === 'pickup' ? parcel.status === 'Ready for Pickup' : parcel.status === 'Out for Delivery',
        409, 'Handover method must match the parcel status.');
    }
    const demoRelease = config.demoRelease && parcel.customer.demoAccount &&
      parcel.invoice?.demo && parcel.invoice.status === 'POSTED';
    if (stage(status) !== 'usa' && !demoRelease && (await billing.policy(tx)).requirePaymentBeforeRelease) {
      const summary = await billing.packageSummary(tx, parcel);
      requireThat(!parcel.invoice?.demo && summary.finalAmount !== null && summary.outstandingAmount === 0,
        409, 'A fully paid invoice is required before release.');
    }
    if (handover) {
      const file = await tx.privateFile.create({ data: { ...records.fileData('Handover signature', handover.signature),
        customerId: parcel.customerId, packageId }, select: { id: true } });
      parcel.handover = { recipient: handover.recipient, method: handover.method, fileId: file.id,
        signedAt: new Date().toISOString(), recordedBy: user.id };
      await tx.parcel.update({ where: { id: packageId }, data: { handover: parcel.handover } });
    }
    await warehouse.transition(tx, [parcel], status);
    await records.activity(tx, parcel.customerId, user.id, 'Parcel: ' + status, { packageId });
    return { ...parcel, status, ...(['Out for Delivery', 'Completed'].includes(status) && { storageLocation: null }) };
  });
  return adminPackage(parcel);
}

async function assignLocation(packageId, user, { storageLocation }) {
  const updated = await atomic(async tx => {
    const parcel = await warehouse.getParcel(tx, packageId, user);
    requireThat(['Florida', 'Jamaica'].includes(location(parcel.status)) && parcel.status !== 'Completed' &&
      parcel.status !== 'Out for Delivery', 409, 'The parcel must be in a warehouse.');
    const row = await tx.parcel.update({ where: { id: packageId }, data: { storageLocation }, include: warehouse.parcelJoin });
    await records.activity(tx, row.customerId, user.id, 'Warehouse location assigned', { packageId, storageLocation });
    return row;
  });
  return adminPackage(updated);
}

async function exportManifest(manifestId) {
  const manifest = found(await prisma.manifest.findUnique({ where: { id: manifestId }, include: {
    packages: { include: warehouse.parcelJoin, orderBy: { id: 'asc' } },
  } }));
  return manifest.packages.map(p => ({
    id: p.id, TrackingNumber: p.preAlert.trackingNumber, Prefix: p.customer.mailboxId,
    FirstName: p.customer.user.firstName, LastName: p.customer.user.lastName, TRN: '',
    Description: warehouse.product(p.preAlert), Weight: p.receipt.weight, Shipper: p.preAlert.details.retailer,
    HouseNumber: '', Type: 'Regular', DateArrived: manifest.arrivedAt ? floridaDay(manifest.arrivedAt) : '',
    PackageStatus: p.status, Cost: '', Location: location(p.status),
  }));
}

async function dashboard(user, range) {
  const [customers, alerts, packages, manifests, approvals] = await Promise.all([
    prisma.customer.count(), warehouse.listAlerts(user), warehouse.listParcels(user), warehouse.listManifests(),
    prisma.invoice.count({ where: { status: 'PENDING_APPROVAL' } }),
  ]);
  const today = floridaDay();
  const count = (rows, status) => rows.filter(row => row.status === status).length;
  const received = day => packages.filter(p => floridaDay(p.receivedAt) === day).length;
  const days = { today: 1, '7d': 7, '30d': 30 }[range];
  const activity = Array.from({ length: days }, (_, index) => {
    const date = new Date(today + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate() - days + 1 + index);
    const key = floridaDay(date);
    return { day: date.toLocaleDateString('en-US', days === 7 ? { weekday: 'short', timeZone: 'UTC' } :
      { month: 'short', day: 'numeric', timeZone: 'UTC' }), received: received(key),
      dispatched: manifests.filter(m => m.dispatchedAt && floridaDay(m.dispatchedAt) === key)
        .reduce((sum, m) => sum + m.packageIds.length, 0) };
  });
  return { counts: [customers, count(alerts, 'Pending Review'), count(alerts, 'Accepted'), received(today), approvals,
    count(packages, 'Ready to Dispatch'), count(packages, 'In Transit'), count(packages, 'Arrived in Jamaica')],
    activity, shipping: ['Air', 'Sea'].map(method => ({ name: freightName(method), value: packages.filter(p => p.method === method).length })),
    tables: [
      { title: 'Recent Pre-Alerts', link: '/admin/pre-alerts',
        headers: ['ID', 'Customer', 'Mailbox', 'Retailer', 'Method', 'Date', 'Status'],
        rows: alerts.slice(0, 5).map(a => [a.id, a.customer, a.mailbox, a.retailer, freightName(a.shippingMethod), a.date, a.status]) },
      { title: 'Recent Warehouse Activity', link: '/admin/packages',
        headers: ['ID', 'Customer / Mailbox', 'Tracking', 'Weight', 'Method', 'Received', 'Status'],
        rows: packages.slice(0, 5).map(p => [p.id, name(p.customer) + ' / ' + p.customer.mailboxId, p.preAlert.trackingNumber,
          p.receipt.weight + ' lb', p.method, p.receivedAt.toLocaleString('en-US', { timeZone: 'America/New_York' }), p.status]) },
      { title: 'Recent Manifests', link: '/admin/manifests', headers: ['ID', 'Method', 'Packages', 'Weight', 'Date', 'Status'],
        rows: manifests.slice(0, 5).map(m => [m.id, m.method, String(m.packageIds.length), m.totalWeight.toFixed(2) + ' lb',
          floridaDay(m.createdAt), m.status]) },
    ],
  };
}

module.exports = { adminPackage, customerPackage, listCustomerPackages, track, shippingEstimate, updateStatus, assignLocation, exportManifest, dashboard };
