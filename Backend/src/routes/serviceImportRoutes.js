const express = require('express');
const router = express.Router();
const {
  createServiceImportToken,
  previewServiceImport,
  confirmServiceImport,
} = require('../controllers/serviceImportController');
const {
  protect,
  authorize,
  requireActiveGarage,
} = require('../middlewares/authMiddleware');
const { publicEndpointRateLimiter } = require('../middlewares/rateLimitMiddleware');

// All service bill QR import endpoints require authentication
router.use(protect);

// Garage creates opaque import token for its own invoice
router.post(
  '/tokens',
  authorize('garage'),
  requireActiveGarage,
  createServiceImportToken
);

// Owner previews service bill before confirming import (rate-limited against token brute-force)
router.get(
  '/preview/:token',
  publicEndpointRateLimiter,
  authorize('owner'),
  previewServiceImport
);

// Owner confirms service bill import to create/link verified ServiceRecord
router.post(
  '/confirm',
  publicEndpointRateLimiter,
  authorize('owner'),
  confirmServiceImport
);

module.exports = router;
