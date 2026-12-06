const { z } = require('zod');
const text = (max = 255) => z.string().trim().max(max);
const required = (max) => text(max).min(1);
const email = z.email().max(254).transform(value => value.toLowerCase());
const phone = text(20).regex(/^$|^\+?[\d\s()-]{7,20}$/);
const dob = z.union([z.literal(''), z.iso.date().refine(value => Date.parse(value) <= Date.now())]);
const trn = text(30).transform(value => value.replace(/[\s-]/g, '')).pipe(z.string().regex(/^$|^\d{9}$/));
const password = z.string().min(12).max(72).refine(value => Buffer.byteLength(value) <= 72, 'Password exceeds 72 UTF-8 bytes.');
const method = z.enum(['Air', 'Sea']);
const uploaded = z.object({ name: required(), contentType: z.enum(['application/pdf', 'image/png', 'image/jpeg']),
  dataBase64: z.base64().min(4).max(4_194_304) });
const measure = z.number().positive().max(500);
const money = z.number().int().min(0).max(100_000_000);
const ids = z.array(required(100)).min(1).max(50);
const person = { firstName: required(80), lastName: required(80), email, phone };
const registration = z.object({
  ...person, firstName: text(80), lastName: text(80), phone: phone.refine(Boolean), password,
  accountType: z.enum(['Personal', 'Business']), dateOfBirth: dob.optional(), trn: trn.optional(),
  businessName: required().optional(), businessRegistration: required().optional(),
  primaryContactName: text().optional(), primaryContactEmail: email.optional().or(z.literal('')),
  primaryContactPhone: phone.optional(), businessEmail: email.optional().or(z.literal('')), businessPhone: phone.optional(),
  billingContactName: text().optional(), billingContactEmail: email.optional().or(z.literal('')), website: text(500).optional(),
  documents: z.array(z.object({ type: required(), fileName: required(), file: uploaded })).max(4).optional(),
  addressLine1: required(), addressLine2: text().optional(), parish: required(), branch: required(),
  shippingMethod: method, referralSource: text().optional(), referralCode: text().optional(), acceptedTerms: z.literal(true),
}).refine(value => value.accountType === 'Personal' ? value.firstName && value.lastName
  : value.businessName && value.businessRegistration, 'Provide the required personal or business details.');

const preAlert = z.object({
  retailer: required(), carrier: required(), trackingNumber: required(), orderNumber: text().default(''),
  items: z.array(z.object({ description: required(300), quantity: z.number().int().min(1).max(10000),
    value: z.number().min(0).max(1_000_000) })).min(1).max(50),
  deliveryCodeRequired: z.boolean().optional(),
  notes: text(3000).default(''), shippingPreference: z.enum(['Air Freight', 'Sea Freight']),
  invoice: z.object({
    name: required(), contentType: z.enum(['application/pdf', 'image/png', 'image/jpeg']).optional(),
    dataBase64: z.base64().max(4_194_304).optional(),
  }).refine(value => Boolean(value.contentType) === Boolean(value.dataBase64), 'Provide both contentType and dataBase64.'),
});

const charges = z.object(Object.fromEntries(['freight', 'serviceDuty', 'processingFee', 'handlingFee',
  'missingInvoiceFee', 'unknownPackageFee', 'storageFee', 'discount'].map(key => [key, money])));

module.exports = {
  registration, password, email, preAlert,
  createPreAlert: preAlert.extend({ deliveryCodeRequired: z.literal(true) }),
  login: z.object({ email, password: z.string().min(1).max(72).refine(value => Buffer.byteLength(value) <= 72),
    role: z.enum(['customer', 'admin']).default('customer') }),
  localOtp: z.object({ token: z.string().regex(/^[a-f0-9]{64}$/), code: z.literal('123456') }),
  verify: z.union([
    z.strictObject({ email, code: z.string().regex(/^\d{6}$/) }),
    z.strictObject({ token: z.string().regex(/^[a-f0-9]{64}$/) }),
  ]),
  resend: z.object({ email }),
  reset: z.object({ token: z.string().regex(/^[a-f0-9]{64}$/), password, confirmPassword: z.string().max(72) })
    .refine(input => input.password === input.confirmPassword, 'Passwords must match.'),
  operatorLink: z.object({ email, kind: z.enum(['verification', 'reset']) }),
  profile: z.object({ ...person, trn, dateOfBirth: dob, address: required(500), parish: required() }).partial(),
  adminProfile: z.object(person).partial(),
  staffNote: z.object({ text: required(3000) }),
  staffMessage: z.object({ title: required(160), message: required(3000) }),
  location: z.object({ storageLocation: required(100) }),
  handover: z.object({ trackingId: required(100), recipient: required(160),
    signature: uploaded.refine(file => file.contentType !== 'application/pdf'), method: z.enum(['pickup', 'delivery']) }),
  customerStatus: z.object({ status: z.enum(['Active', 'Pending Verification', 'Suspended']) }),
  review: z.object({ status: z.enum(['Accepted', 'Correction Required']), note: text(3000).default(''),
    review: z.object({ staffNotes: text(3000), checklist: z.array(z.boolean()).length(3), correctionReason: text(3000).optional() }).optional(),
    expectedArrival: z.iso.date().optional() }),
  deliveryCode: z.object({ code: z.string().trim().regex(/^\d{6}$/).optional(), required: z.literal(true).optional() })
    .refine(input => input.code !== undefined || input.required === true, 'Provide a code or mark it required.'),
  receipt: z.object({ weight: measure, length: measure, width: measure, height: measure, condition: required(),
    notes: text(3000).default(''), method, verified: z.literal(true), approval: text().default(''),
    photoName: text().default(''), photo: uploaded.refine(file => file.contentType !== 'application/pdf').optional(),
    deliveryCode: z.string().regex(/^\d{6}$/).optional(), deliveryCodeVerified: z.boolean().optional() }),
  packageStatus: z.object({ status: z.enum(['Processing', 'Ready to Dispatch', 'Ready for Pickup', 'Out for Delivery', 'Completed']) }),
  manifest: z.object({ method, packageIds: ids.optional() }),
  receivingEstimate: z.object({ weight: measure, length: measure, width: measure, height: measure, method }),
  quote: z.object({ weight: measure, length: measure, width: measure, height: measure, weightUnit: z.enum(['lbs', 'kg']),
    dimensionUnit: z.enum(['in', 'cm']), declaredValue: z.number().min(0).max(1_000_000), currency: z.enum(['USD', 'JMD']) }),
  invoice: z.object({ customerId: required(100), packageIds: ids, exchangeRate: z.number().min(0.000001).max(1000),
    packageCharges: z.record(required(100), charges), notes: text(3000).default('') }),
  editInvoice: z.object({ exchangeRate: z.number().min(0.000001).max(1000),
    packageCharges: z.record(required(100), charges), notes: text(3000).default('') }),
  preference: z.object({ preference: z.enum(['PREPAID', 'POSTPAID']) }),
  policy: z.object({ allowAdvancePayment: z.boolean(), allowPartialPayment: z.boolean(), requirePaymentBeforeRelease: z.boolean() }).partial(),
  advance: z.object({ packageId: required(100), amount: money.positive(), reference: required() }),
  payment: z.object({ invoiceId: required(100), amount: money.positive(), reference: required(),
    method: z.enum(['CARD', 'BANK_TRANSFER', 'CASH']).default('CARD') }),
  recordedPayment: z.object({ invoiceId: required(100), amount: money.positive(), reference: required(),
    method: z.enum(['BANK_TRANSFER', 'CASH']) }),
};
