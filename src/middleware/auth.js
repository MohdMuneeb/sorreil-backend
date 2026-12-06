const jwt = require('jsonwebtoken');
const prisma = require('../database');
const { config } = require('../config');
const { requireThat } = require('./http');

const claims = { issuer: 'sorreil-api', audience: 'sorreil-web' };

async function authenticate(req, res, next) {
  const token = /^Bearer ([^ ]+)$/i.exec(req.get('authorization') || '')?.[1];
  let payload;
  if (token) {
    try {
      payload = jwt.verify(token, config.jwtSecret, { ...claims, algorithms: ['HS256'] });
    } catch {
      requireThat(false, 401, 'Invalid or expired session.');
    }
  }
  requireThat(payload?.jti && payload.sub, 401, 'Sign in required.');
  const session = await prisma.session.findUnique({
    where: { id: payload.jti }, include: { user: { include: { customer: true } } },
  });
  requireThat(session && session.userId === payload.sub && session.expiresAt > new Date(), 401, 'Invalid or expired session.');
  const { user } = session;
  requireThat(user.isVerified && (user.role === 'ADMIN' || (user.customer && user.customer.status !== 'SUSPENDED')),
    403, 'Account is unavailable.');
  req.user = user;
  req.sessionId = session.id;
  next();
}

function role(required) {
  return (req, res, next) => {
    requireThat(req.user.role === required, 403, 'Forbidden.');
    next();
  };
}

module.exports = { authenticate, role, claims };
