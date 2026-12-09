require('dotenv').config();
const { validateRequiredEnv } = require('./config/env');
validateRequiredEnv();

const path = require('path');
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const {
  createCorsOptions,
  configureOptionalDevDnsFallback,
  securityHeadersMiddleware,
  globalErrorHandler,
} = require('./config/security');
const { generalApiRateLimiter } = require('./middlewares/rateLimitMiddleware');
const authRoutes = require('./routes/authRoutes');
const vehicleRoutes = require('./routes/vehicleRoutes');
const serviceRoutes = require('./routes/serviceRoutes');
const documentRoutes = require('./routes/documentRoutes');
const expenseRoutes = require('./routes/expenseRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const transferRoutes = require('./routes/transferRoutes');
const shareLinkRoutes = require('./routes/shareLinkRoutes');
const serviceImportRoutes = require('./routes/serviceImportRoutes');
const garageRoutes = require('./routes/garageRoutes');
const adminRoutes = require('./routes/adminRoutes');

// Production ALWAYS uses host/system DNS. Public DNS fallback is strictly opt-in for local dev troubleshooting only.
configureOptionalDevDnsFallback();

const app = express();
app.disable('x-powered-by');
if (process.env.NODE_ENV === 'production' || process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}

// 1. Security Headers (before CORS and routes)
app.use(securityHeadersMiddleware);

// 2. Strict Environment-Aware CORS (no wildcard origin with credentials)
app.use(cors(createCorsOptions()));

// 3. Body Parsers with conservative payload limits
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// 4. General API Rate Limiting
app.use('/api', generalApiRateLimiter);

// Basic Health Check Route (omit internal DB host/name details in production)
app.get('/', (req, res) => {
  const isConnected = mongoose.connection.readyState === 1;
  const isProd = process.env.NODE_ENV === 'production';
  res.json({
    status: 'ok',
    service: 'AutoCare 360 Backend API',
    database: isConnected ? 'connected' : 'disconnected',
    ...(!isProd && {
      readyState: mongoose.connection.readyState,
      host: isConnected ? mongoose.connection.host : null,
      name: isConnected ? mongoose.connection.name : null,
    }),
  });
});

// Fail-fast guard for database-dependent API routes
app.use('/api', (req, res, next) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      success: false,
      message: 'Database service is temporarily unavailable. Please try again.',
    });
  }
  next();
});

// Mount Authentication Routes
app.use('/api/auth', authRoutes);

// Mount Service & Maintenance Records Routes
app.use('/api/services', serviceRoutes);
app.use('/api/vehicles/:vehicleId/services', serviceRoutes);

// Mount Vehicle Documents Routes
app.use('/api/documents', documentRoutes);
app.use('/api/vehicles/:vehicleId/documents', documentRoutes);

// Static serving restricted strictly to public-safe image directories (private documents are served via authorized API routes only)
app.use('/uploads/vehicles', express.static(path.join(__dirname, '../uploads/vehicles')));
app.use('/uploads/profile', express.static(path.join(__dirname, '../uploads/profile')));

// Mount Vehicle Expense Tracking Routes
app.use('/api/expenses', expenseRoutes);
app.use('/api/vehicles/:vehicleId/expenses', expenseRoutes);

// Mount Notifications Routes
app.use('/api/notifications', notificationRoutes);

// Mount Vehicle Ownership Transfer Routes
app.use('/api/transfers', transferRoutes);

// Mount Secure Vehicle Link Sharing Routes
app.use('/api/share-links', shareLinkRoutes);

// Mount Service Bill QR Import Routes (Garage token generation + Owner preview/confirm)
app.use('/api/service-import', serviceImportRoutes);

// Mount Vehicle Digital Passport Routes
app.use('/api/vehicles', vehicleRoutes);

// Mount Verified Garage Operations & Dashboard Routes (BR-03)
app.use('/api/garage', garageRoutes);

// Mount System Administrator & Audit Trail Routes (FR-05, BR-08)
app.use('/api/admin', adminRoutes);

// 404 JSON Handler for unmatched routes
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Resource not found: ${req.method} ${req.originalUrl}`,
  });
});

// Global Production-Safe Error Handler
app.use(globalErrorHandler);

// Startup handling with awaited database connection
const startServer = async () => {
  const PORT = process.env.PORT || 5000;

  try {
    console.log('[AutoCare 360]: Awaiting MongoDB database connection...');
    const conn = await connectDB();
    app.locals.dbConnected = true;
    console.log(`[AutoCare 360]: MongoDB ready on ${conn.connection.host}`);
  } catch (error) {
    app.locals.dbConnected = false;
    console.error(`[AutoCare 360 Startup Notice]: Database connection failed: ${error.message}`);
    if (
      error.message.includes('whitelist') ||
      error.message.includes('Could not connect') ||
      error.message.includes('ETIMEOUT')
    ) {
      console.error(
        '[AutoCare 360 Blocker]: MongoDB Atlas rejected connection. Ensure current machine IP is whitelisted in MongoDB Atlas Network Access.'
      );
    }
  }

  const server = app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[AutoCare 360 Fatal]: Port ${PORT} is already in use by another process.`);
    } else {
      console.error(`[AutoCare 360 Server Error]:`, err.message);
    }
  });
};

if (require.main === module) {
  startServer();
}

module.exports = app;
