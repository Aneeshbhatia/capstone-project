const cors = require('cors');
const express = require('express');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const apiRoutes = require('./routes');

function sendRateLimitError(req, res, next, options) {
  res.status(options.statusCode).json({ error: 'Too many requests. Please try again shortly.' });
}

function createApp() {
  const app = express();
  const allowedOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim());

  app.use(helmet());
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(Object.assign(new Error('Origin is not allowed'), { status: 403 }));
    },
    exposedHeaders: ['X-Page', 'X-Limit', 'X-Total-Count', 'Retry-After'],
  }));
  app.use(rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 3000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: sendRateLimitError,
  }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/auth', rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: sendRateLimitError,
  }));
  app.use('/api/public', rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 90,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: sendRateLimitError,
  }));
  app.use('/api', rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: (req) => ['GET', 'HEAD', 'OPTIONS'].includes(req.method)
      || req.originalUrl.startsWith('/api/auth/'),
    handler: sendRateLimitError,
  }));
  app.get('/health/live', (req, res) => res.json({ status: 'ok' }));
  app.get('/health', async (req, res) => {
    const mongodb = require('mongoose').connection.readyState === 1 ? 'ok' : 'unavailable';
    const forecastUrl = (process.env.FORECAST_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
    let forecast = 'unavailable';
    try {
      const response = await fetch(`${forecastUrl}/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) forecast = 'ok';
    } catch {
      forecast = 'unavailable';
    }
    const ready = mongodb === 'ok';
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ok' : 'unavailable',
      dependencies: { mongodb, forecast },
    });
  });
  app.use('/api', apiRoutes);
  app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status
      || (error.name === 'ValidationError' ? 400 : error.code === 11000 ? 409 : 500);
    res.status(status).json({ error: status === 500 ? 'Internal server error' : error.message });
  });

  return app;
}

module.exports = createApp;
