const express = require('express');
const router = express.Router({ mergeParams: true });
const {
  createVehicleDocument,
  getVehicleDocuments,
  getVehicleDocumentById,
  updateVehicleDocument,
  deleteVehicleDocument,
  downloadVehicleDocumentFile,
  downloadDocumentByFilename,
} = require('../controllers/documentController');
const { protect, authorize, requireActiveGarageIfGarage } = require('../middlewares/authMiddleware');
const { uploadDocument } = require('../middlewares/documentUpload');

// All vehicle document operations — including private file delivery — require authentication, role authorization, and active garage status for garage callers
router.use(protect);
router.use(authorize('owner', 'garage', 'admin'));
router.use(requireActiveGarageIfGarage);

// Authorized backward-compatible filename route (registered before /:id to prevent shadowing)
router.get('/files/:filename', downloadDocumentByFilename);

router
  .route('/')
  .post(authorize('owner', 'garage', 'admin'), uploadDocument, createVehicleDocument)
  .get(getVehicleDocuments);

// Authorized private document file download/view route by document ID
router.get('/:id/file', downloadVehicleDocumentFile);

router
  .route('/:id')
  .get(getVehicleDocumentById)
  .patch(authorize('owner', 'garage', 'admin'), updateVehicleDocument)
  .delete(authorize('owner', 'garage', 'admin'), deleteVehicleDocument);

module.exports = router;
