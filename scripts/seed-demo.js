const { config, validateConfig } = require('../src/config');
const { prisma, found } = require('../src/services/common');
const { requireThat } = require('../src/middleware/http');
const accounts = require('../src/services/accounts');
const links = require('../src/services/accountLinks');
const warehouse = require('../src/services/warehouse');
const parcels = require('../src/services/parcels');
const billing = require('../src/services/billing');
const records = require('../src/services/customerRecords');
const { email, password, registration } = require('../src/validation/contracts');

async function customer(accountType, address, secret, actor) {
  requireThat(links.isDemoEmail(address), 400, 'Seed email must be explicitly authorized for demos.');
  const where = { email: address };
  let user = await prisma.user.findUnique({ where, include: { customer: true } });
  if (!user) {
    await accounts.register(registration.parse({
      accountType, email: address, password: secret, firstName: 'Demo', lastName: accountType,
      phone: '+1 876 555 0101', addressLine1: '1 Fictional Way', parish: 'Kingston', branch: 'Kingston',
      shippingMethod: 'Air', acceptedTerms: true,
      ...(accountType === 'Business' && { businessName: 'Fictional Demo Traders', businessRegistration: 'DEMO-001' }),
    }));
    user = await prisma.user.findUnique({ where, include: { customer: true } });
  }
  requireThat(user?.customer?.demoAccount && user.customer.accountType === accountType && user.customer.status !== 'SUSPENDED',
    409, 'Seed only supports active or pending demo fixtures of the configured account type.');
  if (!user.isVerified) {
    const issued = await links.issue(address, 'verification', true);
    await accounts.verify({ token: new URLSearchParams(new URL(issued.url).hash.slice(1)).get('token') });
  }
  if (accountType === 'Business' && user.customer.status !== 'ACTIVE') {
    await accounts.customerStatus(user.customer.id, { status: 'Active' }, actor.id);
  }
  return user.customer;
}

async function fixture(owner, trackingNumber, method, milestone, actor) {
  let alert = await prisma.preAlert.findUnique({ where: { customerId_trackingKey: {
    customerId: owner.id, trackingKey: trackingNumber,
  } } });
  if (!alert) {
    const created = await warehouse.createAlert(owner, {
      trackingNumber, retailer: 'Demo store', carrier: 'Demo carrier', orderNumber: trackingNumber,
      deliveryCodeRequired: true, notes: 'Fictional demo shipment', items: [{ description: 'Demo parcel', quantity: 1, value: 45 }],
      shippingPreference: method === 'Air' ? 'Air Freight' : 'Sea Freight',
      invoice: { name: 'demo-purchase.png', contentType: 'image/png',
        dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jT7cAAAAASUVORK5CYII=' },
    });
    alert = await prisma.preAlert.findUnique({ where: { id: created.id } });
  }
  if (milestone === 'review') return;
  if (alert.status === 'Pending Review') await warehouse.reviewAlert(alert.id, {
    status: 'Accepted', note: '', review: { staffNotes: 'Demo review', checklist: [true, true, true] },
  });
  let parcel = await prisma.parcel.findUnique({ where: { preAlertId: alert.id } });
  if (!parcel) {
    await warehouse.updateCode(alert.id, actor, '074218');
    const received = await warehouse.receive(alert.id, { weight: 3, length: 10, width: 9, height: 5,
      condition: 'Good', notes: '', verified: true, method, approval: '', photoName: '',
      deliveryCode: '074218', deliveryCodeVerified: true,
    }, actor.id);
    parcel = await prisma.parcel.findUnique({ where: { id: received.id } });
  }
  if (milestone === 'received') return;
  if (parcel.status === 'Received') await parcels.updateStatus(parcel.id, actor, 'Ready to Dispatch');
  const manifestId = parcel.manifestId || (await warehouse.createManifest({ method, packageIds: [parcel.id] })).id;
  const manifest = await prisma.manifest.findUnique({ where: { id: manifestId } });
  if (manifest.status === 'Draft') await warehouse.moveManifest(manifestId, false);
  if (milestone === 'transit') return;
  if (manifest.status !== 'Arrived') await warehouse.moveManifest(manifestId, true);
  if (!parcel.invoiceId) {
    await billing.approveBilling(parcel.id, actor);
    const charges = { freight: 250000, serviceDuty: 0, processingFee: 0, handlingFee: 50000,
      missingInvoiceFee: 0, unknownPackageFee: 0, storageFee: 0, discount: 0 };
    const invoice = await billing.createInvoice({ customerId: owner.id, packageIds: [parcel.id], exchangeRate: 150,
      notes: 'Fictional demo invoice', packageCharges: { [parcel.id]: charges } }, actor);
    parcel = { ...parcel, invoiceId: invoice.id };
  }
  const invoice = await billing.getInvoice(prisma, parcel.invoiceId, actor);
  if (invoice.status === 'DRAFT') await billing.moveInvoice(invoice.id, actor, 'submit');
  if (invoice.status === 'DRAFT' || invoice.status === 'PENDING_APPROVAL') await billing.moveInvoice(invoice.id, actor, 'post');
}

async function seed() {
  validateConfig();
  const seedAdmin = email.parse(process.env.DEMO_SEED_OPERATOR_EMAIL);
  const actor = found(await prisma.user.findFirst({ where: { email: seedAdmin, role: 'ADMIN', isVerified: true } }),
    'Provision the demo operator with the admin seed first.');
  const personal = await customer('Personal', email.parse(process.env.DEMO_SEED_PERSONAL_EMAIL),
    password.parse(process.env.DEMO_SEED_PERSONAL_PASSWORD), actor);
  const business = await customer('Business', email.parse(process.env.DEMO_SEED_BUSINESS_EMAIL),
    password.parse(process.env.DEMO_SEED_BUSINESS_PASSWORD), actor);
  await fixture(personal, 'DEMO-REVIEW-01', 'Air', 'review', actor);
  await fixture(personal, 'DEMO-RECEIVED-01', 'Air', 'received', actor);
  await fixture(business, 'DEMO-TRANSIT-01', 'Sea', 'transit', actor);
  await fixture(business, 'DEMO-INVOICE-01', 'Air', 'invoice', actor);
  if (!(await records.notes(business.id)).some(note => note.text === 'Fictional business demonstration account.')) {
    await records.modifyNote(business.id, actor, 'created', null, 'Fictional business demonstration account.');
  }
  console.log('Demo fixtures ready. Use the credentials provided through the operator environment.');
}

seed().catch(error => {
  console.error(error.name === 'ZodError' ? 'Provide the expected demo seed emails and strong passwords.' :
    error.status ? error.message : 'Demo provisioning failed (' + error.name + ').');
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
