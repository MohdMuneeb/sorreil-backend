const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
require('dotenv').config({ quiet: true });

test('customer-to-admin workflows against isolated PostgreSQL', async t => {
  const schema = 'sorreil_test_' + randomBytes(8).toString('hex');
  const database = new URL(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);
  database.searchParams.set('schema', schema);
  process.env.DATABASE_URL = database.toString();
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.ENABLE_DEMO_VERIFICATION = 'true';
  process.env.ENABLE_LOCAL_DEMO_OTP = 'false';
  process.env.ENABLE_DEMO_RELEASE = 'true';
  process.env.DEMO_ACCOUNT_EMAILS = 'jane@example.test,business@example.test';
  process.env.RESET_PASSWORD_PAGE_URL = 'https://customer.example/forgot-password';
  process.env.CORS_ORIGINS = 'http://localhost:3000';
  Object.assign(process.env, { AIR_RATE_USD: '6', AIR_HANDLING_USD: '5', SEA_RATE_USD: '3.6', SEA_HANDLING_USD: '4',
    WAREHOUSE_ADDRESS_LINE1: '100 Test Blvd', WAREHOUSE_CITY: 'Miami', WAREHOUSE_POSTAL_CODE: '33010' });

  process.env.EMAIL_WEBHOOK_URL = '';
  process.env.VERIFICATION_PAGE_URL = 'https://customer.example/verify';
  process.env.AWS_REGION = 'us-east-1';
  process.env.SES_FROM_EMAIL = 'accounts@example.test';
  process.env.EMAIL_OTP_SECRET = randomBytes(32).toString('hex');

  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  const mail = new Map();
  let failDelivery = false;
  t.mock.method(SESv2Client.prototype, 'send', async command => {
    assert.ok(command instanceof SendEmailCommand);
    const { FromEmailAddress, Destination, Content } = command.input;
    assert.equal(FromEmailAddress, process.env.SES_FROM_EMAIL);
    assert.equal(Destination.ToAddresses.length, 1);
    if (failDelivery) throw new Error('Simulated SES failure');
    const code = /\b([0-9]{6})\b/.exec(Content.Simple.Body.Text.Data)?.[1];
    assert.ok(code);
    mail.set(Destination.ToAddresses[0], code);
    return { MessageId: 'test-message' };
  });

  const prisma = require('../src/database');
  t.after(async () => {
    try {
      // The schema name contains a fixed prefix and random hex generated above.
      await prisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
    } finally {
      await prisma.$disconnect();
    }
  });
  const migrate = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
    encoding: 'utf8', timeout: 45_000,
  });
  assert.equal(migrate.status, 0, migrate.stdout + migrate.stderr);
  const adminPassword = randomBytes(18).toString('hex');
  const seeded = spawnSync(process.execPath, ['scripts/seed-admin.js'], { encoding: 'utf8',
    env: { ...process.env, ADMIN_EMAIL: 'integration-admin@example.test', ADMIN_PASSWORD: adminPassword }, timeout: 20_000 });
  assert.equal(seeded.status, 0, seeded.stderr);

  const { createApp } = require('../src/app');
  const server = createApp().set('trust proxy', 'loopback').listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  let root = 'http://127.0.0.1:' + server.address().port + '/api';
  let clientIp = '192.0.2.1';

  async function api(method, path, status, body, token, origin) {
    const response = await fetch(root + path, { method, headers: {
      'X-Forwarded-For': clientIp,
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: 'Bearer ' + token }), ...(origin && { Origin: origin }),
    }, body: body === undefined ? undefined : JSON.stringify(body) });
    const content = response.status === 204 ? undefined : response.headers.get('content-type')?.includes('json')
      ? await response.json() : Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, status, method + ' ' + path + ' ' + JSON.stringify(content));
    return content;
  }

  const password = randomBytes(18).toString('hex');
  const registration = { firstName: 'Jane', lastName: 'Logistics', accountType: 'Personal', phone: '+1 876 555 0101',
    email: 'jane@example.test', password, addressLine1: '1 Harbour St', parish: 'Kingston', branch: 'Kingston',
    shippingMethod: 'Air', acceptedTerms: true };
  const image = { name: 'test.png', contentType: 'image/png', dataBase64: 'iVBORw0KGgo=' };
  let customer, other, admin, account, liveAccount, alert, pkg, manifest, invoice;
  const fromLink = url => new URLSearchParams(new URL(url).hash.slice(1)).get('token');

  await t.test('registration, one-time email verification, demo verification, roles and mailbox', async () => {
    await api('GET', '/health', 200, undefined, undefined, 'http://localhost:3000');
    await api('GET', '/health', 403, undefined, undefined, 'https://unknown.example');
    await api('GET', '/ready', 200);
    await api('GET', '/customer/packages', 401);
    await api('POST', '/auth/register', 400, { ...registration, acceptedTerms: false });
    account = await api('POST', '/auth/register', 201, { ...registration, documents: [{ type: 'Personal ID',
      fileName: image.name, file: image }] });
    assert.equal(account.status, 'Pending Verification');
    assert.equal(account.passwordHash, undefined);
    await api('POST', '/auth/register', 409, registration);
    await api('POST', '/auth/login', 403, { email: registration.email, password });
    admin = (await api('POST', '/auth/login', 200, { email: 'integration-admin@example.test', password: adminPassword, role: 'admin' })).token;
    await api('POST', '/admin/demo/account-link', 401, { email: registration.email, kind: 'verification' });
    const link = await api('POST', '/admin/demo/account-link', 200, { email: registration.email, kind: 'verification' }, admin);
    const token = fromLink(link.url);
    assert.equal((await api('POST', '/auth/verify-email', 200, { token })).status, 'Active');
    await api('POST', '/auth/verify-email', 400, { token });
    const session = await api('POST', '/auth/login', 200, { email: registration.email, password });
    customer = session.token;
    assert.equal(session.userId, account.id);
    assert.equal((await api('GET', '/customer/mailbox', 200, undefined, customer)).mailboxId, account.mailboxId);
    await api('GET', '/admin/customers', 403, undefined, customer);
    const business = await api('POST', '/auth/register', 201, { ...registration, email: 'business@example.test',
      accountType: 'Business', businessName: 'Example Logistics', businessRegistration: 'REG-1' });
    const businessLink = await api('POST', '/admin/demo/account-link', 200, { email: business.email, kind: 'verification' }, admin);
    assert.equal((await api('POST', '/auth/verify-email', 200, { token: fromLink(businessLink.url) })).status, 'Pending Verification');
    other = (await api('POST', '/auth/login', 200, { email: business.email, password })).token;
    const [file] = await api('GET', '/customer/documents', 200, undefined, customer);
    const filePath = file.url.replace(/^\/api/, '');
    await api('GET', filePath, 404, undefined, other);
    assert.deepEqual(await api('GET', filePath, 200, undefined, admin), Buffer.from(image.dataBase64, 'base64'));
    await api('PATCH', '/admin/customers/' + business.id + '/status', 200, { status: 'Active' }, admin);
    assert.equal((await api('GET', '/admin/customers', 200, undefined, admin)).length, 2);
    liveAccount = await api('POST', '/auth/register', 201, { ...registration, email: 'provider@example.test' });
    await api('POST', '/admin/demo/account-link', 404, { email: liveAccount.email, kind: 'verification' }, admin);
    assert.equal(liveAccount.verificationEmailSent, true);
    assert.equal(liveAccount.code, undefined);
    assert.equal((await api('POST', '/auth/verify-email', 200, {
      email: liveAccount.email, code: mail.get(liveAccount.email),
    })).status, 'Active');
    await api('POST', '/auth/forgot-password', 202, { email: registration.email });
    const reset = await api('POST', '/admin/demo/account-link', 200, { email: registration.email, kind: 'reset' }, admin);
    const recovery = { token: fromLink(reset.url), password, confirmPassword: password };
    await api('POST', '/auth/reset-password', 204, recovery);
    await api('POST', '/auth/reset-password', 400, recovery);
    await api('GET', '/auth/session', 401, undefined, customer);
    customer = (await api('POST', '/auth/login', 200, { email: registration.email, password })).token;
    await api('PATCH', '/customer/profile', 200, { phone: '+1 876 555 0102' }, customer);
    assert.equal((await api('GET', '/customer/profile/history', 200, undefined, customer))[0].field, 'phone');
    await api('PATCH', '/customer/profile', 409, { email: 'changed@example.test' }, customer);
    assert.equal((await api('PATCH', '/admin/profile', 200, { phone: '+1 876 555 0103' }, admin)).phone, '+1 876 555 0103');
    const customerUrl = '/admin/customers/' + business.id;
    await api('PATCH', customerUrl + '/profile', 200, { parish: 'St Andrew' }, admin);
    const note = await api('POST', customerUrl + '/notes', 201, { text: 'Initial customer note.' }, admin);
    const noteUrl = customerUrl + '/notes/' + note.id;
    await api('PATCH', noteUrl, 200, { text: 'Updated customer note.' }, admin);
    await api('DELETE', noteUrl, 204, undefined, admin);
    await api('POST', customerUrl + '/notifications', 201, { title: 'Welcome', message: 'Account setup is ready.' }, admin);
    assert.ok((await api('GET', customerUrl + '/activity', 200, undefined, admin)).some(event => event.action === 'Staff note deleted'));
  });

  await t.test('pre-alert review, delivery code, warehouse receiving, notification and ownership', async () => {
    const pdf = Buffer.from('%PDF-1.7\n');
    const input = { retailer: 'Test Retailer', carrier: 'Test Carrier', trackingNumber: 'TRACK-101',
      items: [{ description: 'Shirt', quantity: 2, value: 15 }], shippingPreference: 'Air Freight',
      invoice: { name: 'proof.pdf', contentType: 'application/pdf', dataBase64: pdf.toString('base64') } };
    await api('POST', '/customer/pre-alerts', 400, input, customer);
    await api('POST', '/customer/pre-alerts', 400, { ...input, deliveryCodeRequired: false }, customer);
    input.deliveryCodeRequired = true;
    alert = await api('POST', '/customer/pre-alerts', 201, input, customer);
    assert.equal(alert.deliveryCodeRequired, true);
    const initialCode = await api('GET', '/admin/pre-alerts/' + alert.id + '/delivery-code', 200, undefined, admin);
    assert.equal(initialCode.required, true);
    assert.equal(initialCode.code, null);
    await api('POST', '/customer/pre-alerts', 409, { ...input, trackingNumber: 'track-101' }, customer);
    assert.deepEqual(await api('GET', '/customer/pre-alerts', 200, undefined, other), []);
    await api('GET', '/pre-alerts/' + alert.id + '/invoice', 404, undefined, other);
    assert.deepEqual(await api('GET', '/pre-alerts/' + alert.id + '/invoice', 200, undefined, admin), pdf);
    const codeUrl = '/pre-alerts/' + alert.id + '/delivery-code';
    assert.ok((await api('GET', '/customer/delivery-codes/eligible', 200, undefined, customer)).some(row => row.id === alert.id));
    await api('GET', '/customer' + codeUrl, 404, undefined, other);
    await api('GET', '/admin' + codeUrl, 403, undefined, customer);
    await api('PUT', '/customer' + codeUrl, 200, { required: true }, customer);
    assert.equal((await api('GET', '/admin' + codeUrl, 200, undefined, admin)).required, true);
    await api('PUT', '/customer' + codeUrl, 404, { code: '123456' }, other);
    await api('PUT', '/customer' + codeUrl, 200, { code: '023456' }, customer);
    assert.equal((await api('GET', '/admin' + codeUrl, 200, undefined, admin)).code, '023456');
    const reviewUrl = '/admin/pre-alerts/' + alert.id + '/review';
    await api('PATCH', reviewUrl, 400, { status: 'Accepted' }, admin);
    await api('PATCH', reviewUrl, 200, { status: 'Correction Required', note: 'Confirm the tracking number.' }, admin);
    await api('PUT', '/customer/pre-alerts/' + alert.id, 404, input, other);
    const corrected = await api('PUT', '/customer/pre-alerts/' + alert.id, 200, { ...input, invoice: { name: 'proof.pdf' } }, customer);
    assert.equal(corrected.status, 'Pending Review');
    assert.deepEqual(await api('GET', '/pre-alerts/' + alert.id + '/invoice', 200, undefined, admin), pdf);
    await api('PATCH', reviewUrl, 200, { status: 'Accepted', review: { staffNotes: '', checklist: [true, true, true] } }, admin);
    assert.equal((await api('GET', '/admin/pre-alerts/upcoming', 200, undefined, admin)).length, 1);
    const receipt = { weight: 2, length: 7, width: 4, height: 3, condition: 'Good', verified: true, method: 'Air', deliveryCode: '023456', deliveryCodeVerified: true };
    const receiveUrl = '/admin/pre-alerts/' + alert.id + '/receive';
    await api('DELETE', '/admin' + codeUrl, 204, undefined, admin);
    const missing = await api('GET', '/admin' + codeUrl, 200, undefined, admin);
    assert.equal(missing.required, true);
    assert.equal(missing.code, null);
    assert.match((await api('POST', receiveUrl, 409, receipt, admin)).message, /Ask the customer/);
    await api('PUT', '/customer' + codeUrl, 200, { code: '000001' }, customer);
    await api('PUT', '/customer' + codeUrl, 200, { code: '023456' }, customer);
    assert.equal((await api('GET', '/admin' + codeUrl, 200, undefined, admin)).code, '023456');
    await api('POST', receiveUrl, 409, { ...receipt, deliveryCode: '000000' }, admin);
    await api('POST', receiveUrl, 409, { ...receipt, deliveryCodeVerified: false }, admin);
    const results = await Promise.all([1, 2].map(() => fetch(root + receiveUrl, { method: 'POST',
      headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...receipt, photoName: image.name, photo: image }) })));
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
    for (const response of results) {
      const body = await response.json();
      if (response.status === 201) pkg = body;
    }
    assert.equal(await api('GET', '/admin' + codeUrl, 200, undefined, admin), null);
    const receivedAlert = await prisma.preAlert.findUnique({ where: { id: alert.id } });
    assert.equal(receivedAlert.deliveryCode, null);
    assert.equal(receivedAlert.codeUpdatedAt, null);
    await api('PUT', '/customer' + codeUrl, 409, { code: '765432' }, customer);
    assert.equal(await api('GET', '/customer/notifications/unread-count', 200, undefined, customer), 4);
    const entries = await api('GET', '/customer/notifications', 200, undefined, customer);
    await api('PATCH', '/customer/notifications/' + entries[0].id + '/read', 404, undefined, other);
    await api('PATCH', '/customer/notifications/' + entries[0].id + '/read', 204, undefined, customer);
    await api('PATCH', '/customer/notifications/read-all', 204, undefined, customer);
    assert.equal(await api('GET', '/customer/notifications/unread-count', 200, undefined, customer), 0);
    await api('GET', '/customer/packages/' + pkg.id, 404, undefined, other);
    assert.equal(await api('GET', '/customer/tracking?q=' + pkg.trackingId, 200, undefined, other), null);
    assert.equal((await api('GET', '/customer/packages/' + pkg.id + '/estimate', 200, undefined, customer)).total, 17);
  });

  await t.test('advance, dispatch, invoices, payment policy, arrival and release', async () => {
    const packageUrl = '/packages/' + pkg.id;
    const [inspection] = await api('GET', '/admin' + packageUrl + '/files', 200, undefined, admin);
    await api('GET', inspection.url.replace(/^\/api/, ''), 404, undefined, customer);
    assert.equal((await api('PATCH', '/admin' + packageUrl + '/location', 200, { storageLocation: 'A-12' }, admin)).storageLocation, 'A-12');
    await api('PUT', '/customer' + packageUrl + '/payment-preference', 409, { preference: 'PREPAID' }, customer);
    await api('PATCH', '/admin/payment-policy', 200, { allowAdvancePayment: true, allowPartialPayment: true }, admin);
    await api('PUT', '/customer' + packageUrl + '/payment-preference', 200, { preference: 'PREPAID' }, customer);
    await api('POST', '/demo/payments/advance', 404, { packageId: pkg.id, amount: 500, reference: 'ADV-1' }, customer);
    await api('POST', '/admin' + packageUrl + '/ready', 200, undefined, admin);
    manifest = await api('POST', '/admin/manifests', 201, { method: 'Air', packageIds: [pkg.id] }, admin);
    const manifestUrl = '/admin/manifests/' + manifest.id;
    assert.equal((await api('GET', manifestUrl + '/export', 200, undefined, admin))[0].Prefix, account.mailboxId);
    await api('POST', manifestUrl + '/dispatch', 200, undefined, admin);
    await api('POST', manifestUrl + '/dispatch', 409, undefined, admin);
    const charges = { freight: 10000, handlingFee: 0, serviceDuty: 0, processingFee: 0, missingInvoiceFee: 0,
      unknownPackageFee: 0, storageFee: 0, discount: 0 };
    const draft = { customerId: account.id, packageIds: [pkg.id], exchangeRate: 10, packageCharges: { [pkg.id]: charges } };
    await api('POST', '/admin/invoices', 409, draft, admin);
    await api('POST', '/admin' + packageUrl + '/billing-approval', 204, undefined, admin);
    const cancelled = await api('POST', '/admin/invoices', 201, draft, admin);
    await api('POST', '/admin/invoices/' + cancelled.id + '/cancel', 200, undefined, admin);
    invoice = await api('POST', '/admin/invoices', 201, draft, admin);
    await api('GET', '/customer/invoices/' + invoice.id, 404, undefined, customer);
    const invoiceUrl = '/admin/invoices/' + invoice.id;
    assert.equal((await api('PATCH', invoiceUrl, 200, { ...draft, notes: 'Updated freight invoice' }, admin)).notes, 'Updated freight invoice');
    await api('POST', invoiceUrl + '/submit', 200, undefined, admin);
    await api('POST', invoiceUrl + '/post', 200, undefined, admin);
    await api('PATCH', invoiceUrl, 409, draft, admin);
    await api('GET', '/customer/invoices/' + invoice.id, 404, undefined, other);
    assert.equal((await api('GET', invoiceUrl + '/payment-summary', 200, undefined, admin)).outstandingAmount, 10000);
    await api('POST', manifestUrl + '/arrive', 200, undefined, admin);
    await api('PATCH', '/admin' + packageUrl + '/status', 409, { status: 'Completed' }, admin);
    await api('POST', '/admin/payments/record', 404, { invoiceId: invoice.id, amount: 5000, reference: 'CASH-1', method: 'CASH' }, admin);
    const payment = { invoiceId: invoice.id, amount: 5000, reference: 'INV-1' };
    await api('POST', '/demo/payments/invoice', 404, payment, other);
    await api('POST', '/demo/payments/invoice', 404, payment, customer);
    await api('PATCH', '/admin' + packageUrl + '/status', 200, { status: 'Ready for Pickup' }, admin);
    const released = await api('POST', '/admin' + packageUrl + '/handover', 200, { trackingId: pkg.trackingId,
      recipient: 'Demo recipient', method: 'pickup', signature: { name: 'signature.png', contentType: 'image/png',
        dataBase64: 'iVBORw0KGgo=' } }, admin);
    assert.equal(released.payment, 'Unpaid');
    assert.equal(await prisma.payment.count(), 0);
    const shipment = await api('GET', '/customer/tracking/' + pkg.trackingId, 200, undefined, customer);
    assert.equal(shipment.trackingStatus, 'Completed');
    assert.deepEqual(shipment.events.map(event => event.title), ['Completed', 'Ready for Pickup', 'Arrived in Jamaica', 'In Transit', 'Received at USA Warehouse']);
    assert.equal((await api('GET', '/admin/dashboard?range=today', 200, undefined, admin)).activity.length, 1);
    await api('POST', '/auth/logout', 204, undefined, customer);
    await api('GET', '/auth/session', 401, undefined, customer);
    const businessId = (await api('GET', '/auth/session', 200, undefined, other)).userId;
    await api('PATCH', '/admin/customers/' + businessId + '/status', 200, { status: 'Suspended' }, admin);
    await api('GET', '/auth/session', 401, undefined, other);
  });

  await t.test('SES OTP expiry, attempt limit, resend, business approval and delivery recovery', async () => {
    clientIp = '192.0.2.2';
    const email = 'real-business@example.test';
    failDelivery = true;
    const business = await api('POST', '/auth/register', 201, { ...registration, email,
      accountType: 'Business', businessName: 'SES Logistics', businessRegistration: 'SES-1' });
    failDelivery = false;
    assert.equal(business.verificationEmailSent, false);
    assert.equal(mail.has(email), false);
    await api('PATCH', '/admin/customers/' + business.id + '/status', 409, { status: 'Active' }, admin);
    await api('POST', '/auth/resend-verification', 429, { email });
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const where = { userId: user.id };
    const age = () => prisma.emailOtp.update({ where, data: { issuedAt: new Date(Date.now() - 61_000) } });
    const resend = () => api('POST', '/auth/resend-verification', 202, { email });
    const verify = (status, code) => api('POST', '/auth/verify-email', status, { email, code });
    await age();
    await resend();
    const initialCode = mail.get(email);
    const challenge = await prisma.emailOtp.findUniqueOrThrow({ where });
    assert.match(challenge.codeHash, /^[a-f0-9]{64}$/);
    assert.equal(challenge.expiresAt - challenge.issuedAt, 300_000);

    const wrongCode = initialCode === '000000' ? '000001' : '000000';
    for (let attempt = 0; attempt < 5; attempt++) await verify(400, wrongCode);
    await verify(400, initialCode);
    assert.equal((await prisma.emailOtp.findUniqueOrThrow({ where })).attempts, 5);

    await age();
    await resend();
    const expiredCode = mail.get(email);
    assert.notEqual(expiredCode, initialCode);
    await verify(400, initialCode);
    await prisma.emailOtp.update({ where, data: { expiresAt: new Date(0) } });
    await verify(400, expiredCode);
    await age();
    await resend();
    await age();
    await resend();
    await age();
    await api('POST', '/auth/resend-verification', 429, { email });
    assert.equal((await verify(200, mail.get(email))).status, 'Pending Verification');
    await verify(400, mail.get(email));
    assert.equal(await prisma.emailOtp.findUnique({ where }), null);
    await api('PATCH', '/admin/customers/' + business.id + '/status', 200, { status: 'Active' }, admin);
  });

  await t.test('production leaves non-demo invoices unpaid and enforces the release policy', async () => {
    const child = spawn(process.execPath, ['scripts/start-production.js'], { env: {
      ...process.env, PORT: '0', HOST: '127.0.0.1', CORS_ORIGINS: 'https://customer.example',
      ENABLE_DEMO_VERIFICATION: 'false',
    }, stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = once(child, 'exit');
    const output = createInterface({ input: child.stdout });
    try {
      const listening = await Promise.race([
        once(output, 'line', { signal: AbortSignal.timeout(10_000) }).then(([line]) => line),
        exited.then(([code]) => { throw new Error('Production server exited: ' + code); }),
      ]);
      const port = /127\.0\.0\.1:(\d+)$/.exec(listening)?.[1];
      assert.ok(port, listening);
      root = 'http://127.0.0.1:' + port + '/api';
      await api('GET', '/ready', 200);
      await api('POST', '/demo/verify-email', 404, { customerId: account.id, code: '123456' });
      await api('POST', '/auth/verify-local-otp', 404, { token: 'a'.repeat(64), code: '123456' });
      customer = (await api('POST', '/auth/login', 200, { email: liveAccount.email, password })).token;
      await api('POST', '/demo/payments/invoice', 404, { invoiceId: invoice.id, amount: 1, reference: 'NO-DEMO' }, customer);
      const newAlert = await api('POST', '/customer/pre-alerts', 201, { retailer: 'Store', carrier: 'Carrier',
        trackingNumber: 'PROD-101', items: [{ description: 'Book', quantity: 1, value: 15 }],
        shippingPreference: 'Sea Freight', deliveryCodeRequired: true, invoice: image }, customer);
      const alertUrl = '/admin/pre-alerts/' + newAlert.id;
      await api('PATCH', alertUrl + '/review', 200, { status: 'Accepted', review: { staffNotes: '', checklist: [true, true, true] } }, admin);
      await api('PUT', '/customer/pre-alerts/' + newAlert.id + '/delivery-code', 200, { code: '013579' }, customer);
      const parcel = await api('POST', alertUrl + '/receive', 201, {
        weight: 2, length: 7, width: 4, height: 3, condition: 'Good', verified: true, method: 'Sea', deliveryCode: '013579', deliveryCodeVerified: true,
      }, admin);
      const packageUrl = '/admin/packages/' + parcel.id;
      await api('POST', packageUrl + '/ready', 200, undefined, admin);
      const shipment = await api('POST', '/admin/manifests', 201, { method: 'Sea', packageIds: [parcel.id] }, admin);
      await api('POST', '/admin/manifests/' + shipment.id + '/dispatch', 200, undefined, admin);
      await api('POST', packageUrl + '/billing-approval', 204, undefined, admin);
      const charges = { freight: 10000, handlingFee: 0, serviceDuty: 0, processingFee: 0, missingInvoiceFee: 0,
        unknownPackageFee: 0, storageFee: 0, discount: 0 };
      const draft = await api('POST', '/admin/invoices', 201, { customerId: liveAccount.id, packageIds: [parcel.id],
        exchangeRate: 150, packageCharges: { [parcel.id]: charges } }, admin);
      assert.equal(draft.demo, false);
      await api('POST', '/admin/invoices/' + draft.id + '/submit', 200, undefined, admin);
      await api('POST', '/admin/invoices/' + draft.id + '/post', 200, undefined, admin);
      const payment = { invoiceId: draft.id, amount: 10000, reference: 'CONFIRMED-CASH-1', method: 'CASH' };
      await api('POST', '/admin/payments/record', 403, payment, customer);
      await api('POST', '/admin/payments/record', 404, payment, admin);
      assert.equal((await api('GET', '/customer/invoices/' + draft.id + '/payment-summary', 200, undefined, customer)).status, 'UNPAID');
      await api('POST', '/admin/manifests/' + shipment.id + '/arrive', 200, undefined, admin);
      await api('PATCH', packageUrl + '/status', 409, { status: 'Ready for Pickup' }, admin);
    } finally {
      output.close();
      child.kill();
      await exited;
    }
  });
});
