const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { randomBytes } = require('node:crypto');
const { config } = require('../config');
const { claims } = require('../middleware/auth');
const { requireThat } = require('../middleware/http');
const { prisma, id, day, name, statusNames, atomic, found } = require('./common');
const links = require('./accountLinks');
const otp = require('./emailOtp');
const records = require('./customerRecords');
const includeUser = { user: true };
const localCredentials = new Set(["admin@example.test", "customer@example.test"]);
const dummyHash = bcrypt.hashSync(randomBytes(24).toString('hex'), 12);

function registered(customer) {
  const { user, userId, updatedAt, status, ...fields } = customer;
  return { ...fields, firstName: user.firstName, lastName: user.lastName, email: user.email,
    emailVerified: user.isVerified, status: statusNames[status] };
}

function session(user) {
  return { userId: user.customer?.id ?? user.id, email: user.email, role: user.role.toLowerCase(),
    ...(user.customer && { mailboxId: user.customer.mailboxId }) };
}

async function register(input) {
  const { email, password, firstName, lastName, documents = [], ...details } = input;
  requireThat(!localCredentials.has(email), 400, 'This address is reserved.');
  const demoAccount = links.isDemoEmail(email);
  const demoChallenge = config.localOtp ? randomBytes(32).toString('hex') : undefined;
  requireThat(config.sesFrom || demoAccount, 503, 'Email verification is temporarily unavailable.');
  const passwordHash = await bcrypt.hash(password, 12);
  const files = documents.map(document => records.fileData(document.type, document.file));
  const { customer, code } = await atomic(async tx => {
    const customer = await tx.customer.create({ data: {
      ...details, demoAccount, id: id('CUS'), mailboxId: 'SRL-' + randomBytes(8).toString('hex').toUpperCase(),
      documents: documents.map((document, index) => ({ type: document.type, fileName: files[index].name })),
      files: { create: files },
      user: { create: { email, passwordHash, firstName, lastName } },
    }, include: includeUser });
    if (demoChallenge) await links.createLocalChallenge(tx, customer.userId, demoChallenge);
    await records.activity(tx, customer.id, customer.userId, 'Account registered');
    await records.notification(tx, customer.id, 'REGISTERED', 'Welcome to Sorreil', 'Your account registration was received.');
    return { customer, code: demoAccount ? undefined : await otp.issue(tx, customer.user) };
  });
  const verificationEmailSent = code ? await otp.send(email, code) : undefined;
  return { ...registered(customer), verificationEmailSent, ...(demoChallenge && { demoChallenge }) };
}

async function activateVerifiedCustomer(tx, user, localOtp) {
  const where = { userId: user.id };
  await tx.user.update({ where: { id: user.id }, data: { isVerified: true } });
  const customer = user.customer;
  if ((localOtp || customer.accountType === 'Personal') && customer.status === 'PENDING_VERIFICATION') {
    await tx.customer.update({ where, data: { status: 'ACTIVE' } });
    customer.status = 'ACTIVE';
  }
  await tx.emailVerification.deleteMany({ where });
  await tx.emailOtp.deleteMany({ where });
  return registered({ ...customer, user: { ...user, isVerified: true } });
}

async function verify(input, localOtp = false) {
  const customer = await atomic(async tx => {
    if (input.token) {
      const verification = await links.validLink(tx, 'verification', input.token, localOtp);
      requireThat(links.eligible(verification?.user, 'verification'), 400, 'Invalid or expired verification token.');
      return activateVerifiedCustomer(tx, verification.user, localOtp);
    }

    requireThat(config.sesFrom, 503, 'Email verification is temporarily unavailable.');
    const user = await tx.user.findUnique({ where: { email: input.email }, include: { customer: true } });
    if (!links.eligible(user, 'verification') || !await otp.check(tx, user, input.code)) return null;
    return activateVerifiedCustomer(tx, user, false);
  });
  requireThat(customer, 400, 'The code is incorrect, expired, or has no attempts remaining. Request a new code if needed.');
  return customer;
}

async function resend({ email }) {
  if (!links.isDemoEmail(email)) {
    requireThat(config.sesFrom, 503, 'Email verification is temporarily unavailable.');
    const code = await atomic(async tx => {
      const user = await tx.user.findUnique({ where: { email }, include: { customer: true } });
      if (!links.eligible(user, 'verification')) return;
      const nextCode = await otp.issue(tx, user);
      await tx.emailVerification.deleteMany({ where: { userId: user.id } });
      return nextCode;
    });
    if (code) requireThat(await otp.send(email, code), 503, 'Email could not be sent. Wait 60 seconds and try again.');
  }
  return { message: 'If the account is eligible, a verification code has been sent.' };
}

async function login(input) {
  requireThat(config.localOtp || !localCredentials.has(input.email), 401, "Invalid credentials.");
  const user = await prisma.user.findUnique({ where: { email: input.email }, include: { customer: true } });
  const valid = await bcrypt.compare(input.password, user?.passwordHash || dummyHash);
  requireThat(valid && user?.role.toLowerCase() === input.role &&
    (user.role === 'ADMIN' || user.customer), 401, 'Invalid credentials.');
  requireThat(user.isVerified, 403, 'Please verify your email first.');
  requireThat(user.customer?.status !== 'SUSPENDED', 403, 'Your account is suspended.');
  const expiresIn = 3600;
  const entry = await atomic(async tx => {
    const current = await tx.user.findUnique({ where: { id: user.id }, include: { customer: true } });
    requireThat(current?.passwordHash === user.passwordHash && current.email === user.email, 401, 'Invalid credentials.');
    requireThat(current.isVerified && current.customer?.status !== 'SUSPENDED', 403, 'Account is unavailable.');
    await tx.session.deleteMany({ where: { userId: user.id, expiresAt: { lte: new Date() } } });
    return tx.session.create({ data: { userId: user.id, expiresAt: new Date(Date.now() + expiresIn * 1000) } });
  });
  const token = jwt.sign({}, config.jwtSecret, { ...claims, expiresIn, algorithm: 'HS256', subject: user.id, jwtid: entry.id });
  return { ...session(user), token };
}

async function logout(sessionId) {
  await prisma.session.deleteMany({ where: { id: sessionId } });
}

async function listCustomers() {
  const customers = await prisma.customer.findMany({ include: includeUser, orderBy: { registeredAt: 'desc' } });
  return customers.map(customer => {
    const displayName = name(customer);
    return { id: customer.id, mailbox: customer.mailboxId, name: displayName,
      initials: displayName.split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase(),
      type: customer.accountType, email: customer.user.email, phone: customer.phone,
      registered: day(customer.registeredAt), status: statusNames[customer.status] };
  });
}

async function customerStatus(customerId, { status }, actorId) {
  return atomic(async tx => {
    const customer = found(await tx.customer.findUnique({ where: { id: customerId }, include: includeUser }));
    const state = Object.keys(statusNames).find(key => statusNames[key] === status);
    requireThat(state !== 'ACTIVE' || customer.user.isVerified, 409, 'Verify the email before activating the account.');
    const updated = await tx.customer.update({ where: { id: customerId }, data: { status: state }, include: includeUser });
    if (state !== customer.status) {
      await records.activity(tx, customerId, actorId, 'Account status changed', { previous: customer.status, status });
      if (state === 'ACTIVE' && customer.accountType === 'Business') {
        await records.notification(tx, customerId, 'BUSINESS_APPROVED', 'Business account approved', 'Your business account is active.');
      }
    }
    if (state === 'SUSPENDED') await tx.session.deleteMany({ where: { userId: customer.userId } });
    return registered(updated);
  });
}

function profile(customer) {
  return { customerId: customer.id, mailboxId: customer.mailboxId, firstName: customer.user.firstName,
    lastName: customer.user.lastName, email: customer.user.email, phone: customer.phone,
    trn: customer.trn || '', dateOfBirth: customer.dateOfBirth || '', accountType: customer.accountType,
    branch: customer.branch, address: [customer.addressLine1, customer.addressLine2].filter(Boolean).join(', '),
    parish: customer.parish, country: 'Jamaica', status: customer.status === 'ACTIVE' ? 'Active' : 'Inactive' };
}

async function updateProfile(customerId, input, actor) {
  return atomic(async tx => {
    const customer = found(await tx.customer.findUnique({ where: { id: customerId }, include: includeUser }));
    const current = profile(customer);
    const { firstName, lastName, email, address, ...details } = input;
    requireThat(email === undefined || email === current.email, 409, 'Email changes require account verification.');
    const changes = Object.entries(input).filter(([field, value]) => value !== current[field]).map(([field, value]) =>
      ({ customerId, field, previousValue: current[field], newValue: value, changedBy: actor.role === 'ADMIN' ? 'Admin' : 'Customer' }));
    if (!changes.length) return current;
    const updated = await tx.customer.update({ where: { id: customerId }, data: {
      ...details, ...(address !== undefined && address !== current.address && { addressLine1: address, addressLine2: null }),
      user: { update: { firstName, lastName } },
    }, include: includeUser });
    await tx.profileChange.createMany({ data: changes });
    await records.activity(tx, customerId, actor.id, 'Profile updated', { fields: changes.map(change => change.field) });
    return profile(updated);
  });
}

function adminProfile(user) {
  return { employeeId: user.id, firstName: user.firstName, lastName: user.lastName, email: user.email, phone: user.phone,
    role: 'Admin', department: 'Administration', location: 'Head Office', status: 'Active' };
}

module.exports = { registered, session, register, verify, resend, login, logout, listCustomers, customerStatus, profile,
  updateProfile, adminProfile };
