const path = require('path');
const fs = require('fs');
const express = require('express');
const router = express.Router();
const multer = require('multer');
const {
  createVehicle,
  getMyVehicles,
  getVehicleById,
  updateVehicle,
  lookupVehicle,
  publicSearchVehicle,
  getVehicleAuditLogs,
  getVehicleQuotations,
  updateQuotationStatus,
  uploadVehiclePhoto,
  updateVehiclePhoto,
} = require('../controllers/vehicleController');
const { getVehicleHealthScore } = require('../controllers/healthController');
const { protect, authorize, requireActiveGarageIfGarage } = require('../middlewares/authMiddleware');
const { publicEndpointRateLimiter } = require('../middlewares/rateLimitMiddleware');
const { uploadVehicleImage, vehicleUploadDir } = require('../middlewares/vehicleUpload');
const {
  ALLOWED_IMAGE_EXTENSIONS,
  resolveSafeStoredFilePath,
} = require('../utils/uploadSecurity');

// Serve uploaded vehicle photo files safely with strict path-traversal protection
router.get('/images/:filename', (req, res) => {
  const resolved = resolveSafeStoredFilePath(
    vehicleUploadDir,
    req.params.filename,
    ALLOWED_IMAGE_EXTENSIONS
  );

  if (!resolved.valid) {
    return res.status(resolved.status).json({
      success: false,
      message: resolved.status === 404 ? 'Vehicle photo not found.' : 'Invalid vehicle photo filename.',
    });
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.sendFile(resolved.filePath, (err) => {
    if (err && !res.headersSent) {
      res.status(404).json({
        success: false,
        message: 'Vehicle photo not found.',
      });
    }
  });
});

// Public-safe Home VIN/plate verification search (minimal non-PII vehicle summary only, rate-limited)
router.get('/public-search', publicEndpointRateLimiter, publicSearchVehicle);

// All vehicle operations below require an authenticated session
router.use(protect);

// Upload vehicle photo (Owner only)
router.post('/upload-image', authorize('owner'), uploadVehicleImage, uploadVehiclePhoto);

// Upload or replace photo for an existing vehicle (Owner only)
router.post('/:id/image', authorize('owner'), uploadVehicleImage, updateVehiclePhoto);

// Vehicle lookup by registration number or VIN (Owner, Active Garage, and Admin)
router.get('/lookup', authorize('owner', 'garage', 'admin'), requireActiveGarageIfGarage, lookupVehicle);

// AI Vehicle Health Assessment & Trust Score (BR-09, FR-10)
router.get('/:id/health-score', authorize('owner', 'garage', 'admin'), requireActiveGarageIfGarage, getVehicleHealthScore);

// Vehicle Audit Trail logs (BR-08)
router.get('/:id/audit-logs', authorize('owner', 'admin'), getVehicleAuditLogs);

// Vehicle Quotations issued by verified garages (BR-03, BR-04)
router.get('/:id/quotations', authorize('owner', 'garage', 'admin'), requireActiveGarageIfGarage, getVehicleQuotations);

// Quotation Status Management (Accept / Decline by Owner; Draft/Sent/Cancelled/Expired by Active Garage)
router.patch('/quotations/:id/status', authorize('owner', 'garage', 'admin'), requireActiveGarageIfGarage, updateQuotationStatus);
router.put('/quotations/:id/status', authorize('owner', 'garage', 'admin'), requireActiveGarageIfGarage, updateQuotationStatus);

// Owner vehicle digital passport management
router.route('/')
  .post(authorize('owner'), uploadVehicleImage, createVehicle)
  .get(authorize('owner'), getMyVehicles);

// Single vehicle passport view and modification
router.route('/:id')
  .get(authorize('owner', 'garage', 'admin'), requireActiveGarageIfGarage, getVehicleById)
  .patch(authorize('owner'), uploadVehicleImage, updateVehicle);

module.exports = router;
