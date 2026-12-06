const { createHash, randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { config } = require('../config');
const { requireThat } = require('../middleware/http');
const { prisma, atomic } = require('./common');

const hash = token => createHash('sha256').update(token).digest('hex');
const isDemoEmail = email => config.localOtp || (config.demoVerification && config.demoEmails.has(email));
const isDemoAccount = user => user.role === 'CUSTOMER' && user.customer?.demoAccount && isDemoEmail(user.email);
const kinds = {
  verification: { table: 'emailVerification', page: () => config.verificationPage, template: 'verify-email' },
  reset: { table: 'passwordReset', page: () => config.resetPage, template: 'reset-password' },
};

function eligible(user, kind) {
  return user && user.role === 'CUSTOMER' && user.customer && user.customer.status !== 'SUSPENDED' &&
    user.isVerified === (kind === 'reset');
}

async function issue(email, kind, operator = false) {
  const { table, page, template } = kinds[kind];
  if (!operator && (!config.emailWebhook || !page())) return;
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 30 * 60_000);
  const issued = await atomic(async tx => {
    const user = await tx.user.findUnique({ where: { email }, include: { customer: true } });
    if (!eligible(user, kind) || (operator && !isDemoAccount(user))) return false;
    const current = await tx[table].findUnique({ where: { userId: user.id } });
    if (!operator && Date.now() - (current?.issuedAt.getTime() || 0) < 60_000) return false;
    const data = { tokenHash: hash(token), expiresAt, issuedAt: new Date() };
    await tx[table].upsert({ where: { userId: user.id }, update: data, create: { userId: user.id, ...data } });
    return true;
  });
  if (operator) requireThat(issued, 404, 'Eligible demo account not found.');
  if (!issued) return;
  const link = new URL(page());
  link.hash = new URLSearchParams({ token }).toString();
  if (operator) return { url: link.href, expiresAt };
  try {
    const response = await fetch(config.emailWebhook, { method: 'POST', redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.emailKey },
      body: JSON.stringify({ to: email, template, verificationUrl: link.href, expiresAt }),
    });
    if (!response.ok) throw new Error('Email provider rejected request.');
  } catch {
    console.error('Account email delivery failed.');
  }
}

function validLink(tx, kind, token, localOtp = false) {
  return tx[kinds[kind].table].findFirst({ where: { tokenHash: hash(localOtp ? 'local-otp:' + token : token), expiresAt: { gt: new Date() } },
    include: { user: { include: { customer: true } } } });
}

async function resetPassword({ token, password }) {
  const candidate = await validLink(prisma, 'reset', token);
  requireThat(eligible(candidate?.user, 'reset'), 400, 'Invalid or expired reset link.');
  const passwordHash = await bcrypt.hash(password, 12);
  await atomic(async tx => {
    const link = await validLink(tx, 'reset', token);
    requireThat(eligible(link?.user, 'reset'), 400, 'Invalid or expired reset link.');
    await tx.user.update({ where: { id: link.userId }, data: { passwordHash } });
    await tx.passwordReset.delete({ where: { tokenHash: link.tokenHash } });
    await tx.session.deleteMany({ where: { userId: link.userId } });
  });
}

function createLocalChallenge(tx, userId, token) {
  return tx.emailVerification.create({ data: {
    userId, tokenHash: hash('local-otp:' + token),
    expiresAt: new Date(Date.now() + 30 * 60_000),
  } });
}

module.exports = { createLocalChallenge, isDemoEmail, eligible, issue, validLink, resetPassword };
