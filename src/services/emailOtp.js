const { createHmac, randomInt, timingSafeEqual } = require('node:crypto');
const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
const { config } = require('../config');
const { requireThat } = require('../middleware/http');

const cooldown = 60_000;
const lifetime = 5 * cooldown;
const sendWindow = 60 * cooldown;
const maxAttempts = 5;
const ses = config.sesFrom && new SESv2Client({ region: config.sesRegion, maxAttempts: 1 });

function hash(user, code) {
  return createHmac('sha256', Buffer.from(config.emailOtpSecret, 'hex'))
    .update(JSON.stringify([user.id, user.email, code])).digest('hex');
}

async function issue(tx, user) {
  const current = await tx.emailOtp.findUnique({ where: { userId: user.id } });
  const now = Date.now();
  const sameWindow = current && now - current.windowStart.getTime() < sendWindow;
  requireThat(!current || now - current.issuedAt.getTime() >= cooldown, 429,
    'Wait 60 seconds before requesting another code.');
  requireThat(!sameWindow || current.sendCount < 5, 429,
    'Too many verification emails. Try again later.');

  let code, codeHash;
  do {
    code = String(randomInt(1_000_000)).padStart(6, '0');
    codeHash = hash(user, code);
  } while (codeHash === current?.codeHash);

  const data = {
    codeHash, expiresAt: new Date(now + lifetime), issuedAt: new Date(now), attempts: 0,
    windowStart: sameWindow ? current.windowStart : new Date(now),
    sendCount: sameWindow ? current.sendCount + 1 : 1,
  };
  await tx.emailOtp.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
  return code;
}

async function send(email, code) {
  try {
    await ses.send(new SendEmailCommand({
      FromEmailAddress: config.sesFrom,
      Destination: { ToAddresses: [email] },
      Content: { Simple: {
        Subject: { Data: 'Your Sorreil verification code' },
        Body: { Text: { Data: `Your Sorreil verification code is ${code}. It expires in 5 minutes. If you did not sign up, you can ignore this email.` } },
      } },
    }), { abortSignal: AbortSignal.timeout(5000) });
    return true;
  } catch {
    console.error('SES verification email delivery failed.');
    return false;
  }
}

async function check(tx, user, code) {
  const where = { userId: user.id };
  const current = await tx.emailOtp.findUnique({ where });
  if (!current || current.expiresAt <= new Date() || current.attempts >= maxAttempts) return false;
  const matches = timingSafeEqual(Buffer.from(current.codeHash, 'hex'), Buffer.from(hash(user, code), 'hex'));
  if (!matches) await tx.emailOtp.update({ where, data: { attempts: { increment: 1 } } });
  return matches;
}

module.exports = { issue, send, check };
