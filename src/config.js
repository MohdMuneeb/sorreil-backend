require('dotenv').config({ quiet: true });

const production = process.env.NODE_ENV === 'production';
const config = {
  production,
  localOtp: process.env.ENABLE_LOCAL_DEMO_OTP === "true",
  jwtSecret: process.env.JWT_SECRET,
  origins: (process.env.CORS_ORIGINS || (production ? '' : 'http://localhost:3000')).split(',').map(origin => origin.trim()).filter(Boolean),
  demoVerification: process.env.ENABLE_DEMO_VERIFICATION === 'true',
  demoRelease: process.env.ENABLE_DEMO_RELEASE === 'true',
  demoEmails: new Set((process.env.DEMO_ACCOUNT_EMAILS || '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean)),
  emailWebhook: process.env.EMAIL_WEBHOOK_URL,
  emailKey: process.env.EMAIL_WEBHOOK_SECRET,
  sesRegion: process.env.AWS_REGION,
  sesFrom: process.env.SES_FROM_EMAIL,
  emailOtpSecret: process.env.EMAIL_OTP_SECRET,
  verificationPage: process.env.VERIFICATION_PAGE_URL,
  resetPage: process.env.RESET_PASSWORD_PAGE_URL,
  mailbox: {
    addressLine1: process.env.WAREHOUSE_ADDRESS_LINE1 || '',
    addressLine2: process.env.WAREHOUSE_ADDRESS_LINE2 || '',
    city: process.env.WAREHOUSE_CITY || '',
    state: process.env.WAREHOUSE_STATE || 'FL',
    postalCode: process.env.WAREHOUSE_POSTAL_CODE || '',
    country: 'USA',
    demo: process.env.WAREHOUSE_IS_DEMO === 'true',
  },
  rates: {
    Air: { rate: Number(process.env.AIR_RATE_USD ?? 6), handling: Number(process.env.AIR_HANDLING_USD ?? 5) },
    Sea: { rate: Number(process.env.SEA_RATE_USD ?? 3.6), handling: Number(process.env.SEA_HANDLING_USD ?? 4) },
  },
};

function validateConfig() {
  if (!config.jwtSecret || Buffer.byteLength(config.jwtSecret) < 32) throw new Error('JWT_SECRET needs at least 32 bytes.');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  if (!Object.values(config.rates).every(({ rate, handling }) =>
    rate > 0 && rate <= 100 && handling >= 0 && handling <= 1000)) throw new Error('Invalid shipping rates.');
  if (config.localOtp) {
    const database = new URL(process.env.DATABASE_URL);
    if (process.env.NODE_ENV !== 'development' || process.env.HOST !== '127.0.0.1' ||
        process.env.TRUST_LOOPBACK_PROXY === 'true' || config.emailWebhook || config.sesFrom || config.demoVerification ||
        database.hostname !== '127.0.0.1' || database.pathname !== '/surreil_local_demo' ||
        config.origins.length !== 1 || config.origins[0] !== 'http://localhost:3000' ||
        !config.mailbox.demo) {
      throw new Error('Local OTP requires the isolated loopback demo configuration.');
    }
  }
  if ((config.sesFrom || config.emailOtpSecret) &&
      (!/^[a-z0-9-]+$/.test(config.sesRegion || '') || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(config.sesFrom || '') ||
        !/^[a-f0-9]{64}$/i.test(config.emailOtpSecret || ''))) {
    throw new Error('Email OTP requires AWS_REGION, SES_FROM_EMAIL and a 32-byte hex EMAIL_OTP_SECRET.');
  }
  const validLink = value => value && (new URL(value).protocol === 'https:' ||
    (!production && new URL(value).protocol === 'http:'));
  if (config.demoVerification && (!config.demoEmails.size || ![...config.demoEmails].every(email =>
    /^[^@\s]+@[^@\s]+\.test$/.test(email)) || !validLink(config.verificationPage) || !validLink(config.resetPage))) {
    throw new Error('Demo verification requires explicit .test emails and verification and reset page URLs.');
  }
  if (config.emailWebhook && (!validLink(config.emailWebhook) || !config.emailKey ||
    !validLink(config.resetPage))) throw new Error('The password reset webhook requires a secret and a reset page URL.');
  if (production) {
    const https = value => value && new URL(value).protocol === 'https:';
    if (!config.origins.length || !config.origins.every(origin => https(origin) && new URL(origin).origin === origin) ||
        (!config.sesFrom && !config.demoVerification) ||
        !config.mailbox.addressLine1 || !config.mailbox.city || !config.mailbox.postalCode ||
        !['AIR_RATE_USD', 'AIR_HANDLING_USD', 'SEA_RATE_USD', 'SEA_HANDLING_USD'].every(key => process.env[key])) {
      throw new Error('Production requires explicit HTTPS origins, email delivery, warehouse address and shipping rates.');
    }
  }
}

module.exports = { config, validateConfig };
