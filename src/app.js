const { config, validateConfig } = require('./config');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { HttpError, errors } = require('./middleware/http');
const prisma = require('./database');
const api = require('./routes/api');

function createApp() {
  validateConfig();
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_LOOPBACK_PROXY === 'true') app.set('trust proxy', 'loopback');
  app.use(helmet());
  if (config.localOtp) {
    app.use((req, res, next) => {
      const localPeer = ['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      const localHost = /^(?:localhost|127\.0\.0\.1):5000$/i.test(req.get('host') || '');
      if (!localPeer || !localHost || req.get('forwarded') ||
          Object.keys(req.headers).some(header => header.startsWith('x-forwarded-'))) {
        return next(new HttpError(403, 'This demo is available only on localhost.'));
      }
      next();
    });
  }
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(cors({
    origin: (origin, callback) => {
      if (!origin || config.origins.includes(origin)) return callback(null, Boolean(origin));
      callback(new HttpError(403, 'Origin is not allowed.'));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    exposedHeaders: ['Content-Disposition'],
  }));
  app.get('/api/health', (req, res) => res.json({ success: true, message: 'Sorreil Backend is running' }));
  app.get('/api/ready', async (req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ success: true, database: 'ready' });
    } catch {
      res.status(503).json({ success: false, database: 'unavailable' });
    }
  });
  app.use('/api/auth/register', express.json({ limit: '17mb' }));
  app.use('/api', express.json({ limit: '5mb' }), api);
  app.use((req, res, next) => next(new HttpError(404, 'Route not found.')));
  app.use(errors);
  return app;
}

module.exports = { createApp };
