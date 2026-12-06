const { randomUUID } = require('node:crypto');
const prisma = require('../database');
const { requireThat } = require('../middleware/http');

const id = (prefix) => prefix + '-' + randomUUID().toUpperCase();
const day = date => date.toISOString().slice(0, 10);
const floridaDay = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
  year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
const freightName = method => method === 'Air' ? 'Air Freight' : 'Sea Freight';
const name = customer => customer.accountType === 'Business' && customer.businessName ||
  [customer.user.firstName, customer.user.lastName].filter(Boolean).join(' ');
const statusNames = { ACTIVE: 'Active', PENDING_VERIFICATION: 'Pending Verification', SUSPENDED: 'Suspended' };
const newest = { createdAt: 'desc' };
const scope = user => user.role === 'CUSTOMER' ? { customerId: user.customer.id } : {};

async function atomic(work) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(work, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (error.code !== 'P2034' || attempt === 2) throw error;
    }
  }
}

function found(value, message = 'Record not found.') {
  requireThat(value, 404, message);
  return value;
}

module.exports = { prisma, id, day, floridaDay, freightName, name, statusNames, newest, scope, atomic, found };
