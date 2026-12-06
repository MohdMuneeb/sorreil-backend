require('dotenv').config({ quiet: true });
const bcrypt = require('bcryptjs');
const prisma = require('../src/database');
const { email, password } = require('../src/validation/contracts');

async function seed() {
  const address = email.parse(process.env.ADMIN_EMAIL);
  const secret = password.parse(process.env.ADMIN_PASSWORD);
  const existing = await prisma.user.findUnique({ where: { email: address } });
  if (existing) {
    if (existing.role !== 'ADMIN') throw new Error('Email belongs to a customer.');
    console.log('Admin already exists.');
    return;
  }
  await prisma.user.create({ data: { email: address, passwordHash: await bcrypt.hash(secret, 12), role: 'ADMIN', isVerified: true,
    firstName: process.env.ADMIN_FIRST_NAME?.trim().slice(0, 80) || 'Sorreil',
    lastName: process.env.ADMIN_LAST_NAME?.trim().slice(0, 80) || 'Admin' } });
  console.log('Admin created.');
}

seed().catch(error => {
  console.error(error.name === 'ZodError' ? 'Set a valid ADMIN_EMAIL and a 12–72 byte ADMIN_PASSWORD.' :
    error.code === 'P2002' ? 'An account already uses this email.' :
      error.message === 'Email belongs to a customer.' ? error.message : 'Admin provisioning failed.');
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
