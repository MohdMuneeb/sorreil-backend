const { ZodError } = require('zod');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireThat(condition, status, message) {
  if (!condition) throw new HttpError(status, message);
}

function validate(schema) {
  return (req, res, next) => {
    req.input = schema.parse(req.body);
    next();
  };
}

function errors(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (error instanceof ZodError) {
    return res.status(400).json({ success: false, message: 'Invalid input.', issues: error.issues.map(
      ({ path, message }) => ({ path, message })) });
  }
  if (error.code === 'P2002') return res.status(409).json({ success: false, message: 'A matching record already exists.' });
  if (error.code === 'P2025') return res.status(404).json({ success: false, message: 'Record not found.' });
  if (error.code === 'P2034') return res.status(409).json({ success: false, message: 'Concurrent update. Retry the request.' });
  if (error instanceof HttpError) return res.status(error.status).json({ success: false, message: error.message });
  if (error.type === 'entity.too.large') return res.status(413).json({ success: false, message: 'Request body is too large.' });
  if (error.type === 'entity.parse.failed') return res.status(400).json({ success: false, message: 'Invalid JSON.' });
  console.error('Request failed', error.name, error.code || '');
  res.status(500).json({ success: false, message: 'Internal server error.' });
}

function authThrottle() {
  const attempts = new Map();
  let sweepAt = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (now >= sweepAt) {
      for (const [ip, entry] of attempts) if (entry.until <= now) attempts.delete(ip);
      sweepAt = now + 60_000;
    }
    if (!attempts.has(req.ip) && attempts.size >= 10_000) {
      return next(new HttpError(429, 'Too many requests. Try again later.'));
    }
    const entry = attempts.get(req.ip);
    const current = entry?.until > now ? entry : { count: 0, until: now + 60_000 };
    current.count++;
    attempts.set(req.ip, current);
    if (current.count > 30) {
      res.set('Retry-After', String(Math.ceil((current.until - now) / 1000)));
      return next(new HttpError(429, 'Too many requests. Try again later.'));
    }
    next();
  };
}

module.exports = { HttpError, requireThat, validate, errors, authThrottle };
