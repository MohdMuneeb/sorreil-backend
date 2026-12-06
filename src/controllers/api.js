const accounts = require('../services/accounts');
const accountLinks = require('../services/accountLinks');
const records = require('../services/customerRecords');
const warehouse = require('../services/warehouse');
const parcels = require('../services/parcels');
const billing = require('../services/billing');
const { quote, estimate } = require('../services/shipping');
const { config } = require('../config');
const { prisma, newest, found } = require('../services/common');
const { requireThat } = require('../middleware/http');

const json = (work, status = 200) => async (req, res) => res.status(status).json(await work(req));
const noContent = work => async (req, res) => {
  await work(req);
  res.status(204).end();
};
const own = req => req.user.customer.id;
const parcel = req => warehouse.getParcel(prisma, req.params.id, req.user);
const invoice = req => billing.getInvoice(prisma, req.params.id, req.user);
const notifications = req => ({ customerId: own(req) });

function query(req, key, fallback, choices) {
  const value = req.query[key] ?? fallback;
  requireThat(typeof value === 'string' && value.length <= 255 && (!choices || choices.includes(value)),
    400, 'Invalid query parameter.');
  return value;
}

module.exports = {
  register: json(req => accounts.register(req.input), 201),
  verify: json(req => accounts.verify(req.input)),
  verifyLocalOtp: json(req => accounts.verify(req.input, true)),
  operatorLink: json(req => accountLinks.issue(req.input.email, req.input.kind, true)),
  forgotPassword: json(async req => {
    if (!accountLinks.isDemoEmail(req.input.email)) await accountLinks.issue(req.input.email, 'reset');
    return { message: 'If the account is eligible, a password reset link can be delivered.' };
  }, 202),
  resetPassword: noContent(req => accountLinks.resetPassword(req.input)),
  resend: json(req => accounts.resend(req.input), 202),
  login: json(req => accounts.login(req.input)),
  session: json(req => accounts.session(req.user)),
  logout: noContent(req => accounts.logout(req.sessionId)),
  currentCustomer: json(req => accounts.registered({ ...req.user.customer, user: req.user })),
  mailbox: json(req => ({ mailboxId: req.user.customer.mailboxId, recipient: [req.user.firstName, req.user.lastName].filter(Boolean).join(' ')
    || req.user.customer.businessName, ...config.mailbox })),
  listCustomers: json(accounts.listCustomers),
  registeredCustomers: json(async () => (await prisma.customer.findMany({ include: { user: true },
    orderBy: { registeredAt: 'desc' } })).map(accounts.registered)),
  getCustomer: json(async req => accounts.registered(found(await prisma.customer.findUnique({
    where: { id: req.params.id }, include: { user: true },
  })))),
  customerStatus: json(req => accounts.customerStatus(req.params.id, req.input, req.user.id)),
  editCustomer: json(req => accounts.updateProfile(req.params.id, req.input, req.user)),
  customerActivity: json(req => prisma.customerActivity.findMany({ where: { customerId: req.params.id }, orderBy: newest })),
  staffNotes: json(req => records.notes(req.params.id)),
  createNote: json(req => records.modifyNote(req.params.id, req.user, 'created', null, req.input.text), 201),
  editNote: json(req => records.modifyNote(req.params.id, req.user, 'edited', req.params.noteId, req.input.text)),
  deleteNote: noContent(req => records.modifyNote(req.params.id, req.user, 'deleted', req.params.noteId)),
  staffMessage: json(req => records.sendCustomerMessage(req.params.id, req.user, req.input), 201),
  customerFiles: json(req => records.files({ customerId: req.params.id, packageId: null })),
  ownFiles: json(req => records.files({ customerId: own(req), packageId: null })),
  packageFiles: json(req => records.files({ packageId: req.params.id })),
  downloadFile: async (req, res) => {
    const file = await records.downloadFile(req.params.id, req.user);
    res.attachment(file.name).type(file.contentType).send(Buffer.from(file.data));
  },
  profile: json(req => accounts.profile({ ...req.user.customer, user: req.user })),
  updateProfile: json(req => accounts.updateProfile(own(req), req.input, req.user)),
  history: json(req => prisma.profileChange.findMany({ where: { customerId: own(req) }, orderBy: { changedAt: 'desc' } })),
  adminProfile: json(req => accounts.adminProfile(req.user)),
  updateAdminProfile: json(async req => accounts.adminProfile(await prisma.user.update({
    where: { id: req.user.id }, data: req.input,
  }))),
  alerts: json(req => warehouse.listAlerts(req.user)),
  customerAlert: json(req => warehouse.getCustomerAlert(req.params.id, req.user)),
  createAlert: json(req => warehouse.createAlert(req.user.customer, req.input), 201),
  resubmitAlert: json(req => warehouse.resubmitAlert(req.params.id, req.user, req.input)),
  reviewAlert: json(async req => {
    await warehouse.reviewAlert(req.params.id, req.input);
    return warehouse.listAlerts(req.user);
  }),
  upcoming: json(req => warehouse.listAlerts(req.user, { status: 'Accepted' })),
  eligibleCodes: json(req => warehouse.listAlerts(req.user, { status: { not: 'Received' } })),
  code: json(req => warehouse.readCode(req.params.id, req.user)),
  saveCode: json(req => warehouse.updateCode(req.params.id, req.user, req.input.code)),
  clearCode: noContent(req => warehouse.updateCode(req.params.id, req.user, null)),
  invoiceFile: async (req, res) => {
    const file = await warehouse.invoiceFile(req.params.id, req.user);
    res.attachment(file.name).type(file.contentType).send(file.bytes);
  },
  receipts: json(async req => (await warehouse.listParcels(req.user)).map(warehouse.receipt)),
  receive: json(req => warehouse.receive(req.params.id, req.input, req.user.id), 201),
  packages: json(req => parcels.listCustomerPackages(req.user, query(req, 'preview', 'active', ['active', 'empty']))),
  package: json(async req => parcels.customerPackage(await parcel(req))),
  adminPackages: json(async req => Promise.all((await warehouse.listParcels(req.user)).map(parcels.adminPackage))),
  adminPackage: json(async req => parcels.adminPackage(await parcel(req))),
  updateStatus: json(req => parcels.updateStatus(req.params.id, req.user, req.input.status)),
  handover: json(req => parcels.updateStatus(req.params.id, req.user, 'Completed', req.input)),
  assignLocation: json(req => parcels.assignLocation(req.params.id, req.user, req.input)),
  ready: json(req => parcels.updateStatus(req.params.id, req.user, 'Ready to Dispatch')),
  quote: json(req => quote(req.input)),
  rates: json(() => ({ currency: 'USD', demo: config.mailbox.demo, rates: config.rates })),
  receivingEstimate: json(req => estimate({ receipt: { ...req.input, ...config.rates[req.input.method] } })),
  estimate: json(async req => parcels.shippingEstimate(await parcel(req))),
  track: json(req => parcels.track(req.user, query(req, 'q', ''))),
  trackDetail: json(req => parcels.track(req.user, req.params.tracking, true)),
  manifests: json(warehouse.listManifests),
  createManifest: json(req => warehouse.createManifest(req.input), 201),
  dispatch: json(req => warehouse.moveManifest(req.params.id, false)),
  arrive: json(req => warehouse.moveManifest(req.params.id, true)),
  exportManifest: json(req => parcels.exportManifest(req.params.id)),
  invoiceList: json(req => billing.listInvoices(req.user)),
  invoice: json(async req => billing.invoiceView(await invoice(req))),
  packageInvoice: json(async req => {
    const row = (await parcel(req)).invoice;
    return row?.status === 'POSTED' ? billing.invoiceView(row) : null;
  }),
  invoiceSummary: json(async req => billing.invoiceSummary(prisma, await invoice(req))),
  packageSummary: json(async req => billing.packageSummary(prisma, await parcel(req))),
  billingCandidates: json(req => billing.billingCandidates(req.user, false, parcels.adminPackage)),
  billingEligible: json(req => billing.billingCandidates(req.user, true, parcels.adminPackage)),
  approveBilling: noContent(req => billing.approveBilling(req.params.id, req.user)),
  createInvoice: json(req => billing.createInvoice(req.input, req.user), 201),
  editInvoice: json(req => billing.editInvoice(req.params.id, req.input, req.user)),
  submitInvoice: json(req => billing.moveInvoice(req.params.id, req.user, 'submit')),
  postInvoice: json(req => billing.moveInvoice(req.params.id, req.user, 'post')),
  cancelInvoice: json(req => billing.moveInvoice(req.params.id, req.user, 'cancel')),
  paymentPolicy: json(() => billing.policy()),
  updatePolicy: json(req => billing.updatePolicy(req.input)),
  payments: json(req => billing.listPayments(req.user)),
  preference: json(req => billing.setPreference(req.params.id, req.user, req.input)),
  demoAdvance: json(req => billing.advancePayment(req.input, req.user), 201),
  demoInvoice: json(req => billing.invoicePayment(req.input, req.user, true), 201),
  recordPayment: json(req => billing.invoicePayment(req.input, req.user, false), 201),
  notifications: json(req => prisma.notification.findMany({ where: notifications(req), orderBy: newest })),
  unread: json(req => prisma.notification.count({ where: { ...notifications(req), read: false } })),
  readAll: noContent(req => prisma.notification.updateMany({ where: { ...notifications(req), read: false }, data: { read: true } })),
  readOne: noContent(async req => {
    const result = await prisma.notification.updateMany({ where: { ...notifications(req), id: req.params.id }, data: { read: true } });
    found(result.count, 'Notification not found.');
  }),
  dashboard: json(req => parcels.dashboard(req.user, query(req, 'range', '7d', ['today', '7d', '30d']))),
};
