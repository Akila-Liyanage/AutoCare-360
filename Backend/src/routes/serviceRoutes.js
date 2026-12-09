const express = require('express');
const router = express.Router({ mergeParams: true });
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const {
  createServiceRecord,
  getVehicleServiceRecords,
  getServiceRecordById,
  updateServiceRecord,
} = require('../controllers/serviceController');
const { protect, authorize, requireActiveGarageIfGarage } = require('../middlewares/authMiddleware');
const {
  SERVICE_MEDIA_MIME_MAP,
  DOCUMENT_MAX_SIZE_BYTES,
  validateUploadType,
  generateSafeFilename,
  validateFileSignature,
  safeUnlink,
} = require('../utils/uploadSecurity');

// Ensure destination directory exists: Backend/uploads/documents/
const uploadDir = path.join(__dirname, '../../uploads/documents');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uploaderTag = req.user && req.user._id
      ? String(req.user._id).replace(/[^a-f0-9]/gi, '')
      : 'anon';
    cb(null, generateSafeFilename(`srv-${uploaderTag}`, file, SERVICE_MEDIA_MIME_MAP));
  },
});

const fileFilter = (req, file, cb) => {
  const { valid } = validateUploadType(file, SERVICE_MEDIA_MIME_MAP);
  if (valid) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Only PDF, JPG, PNG, and WebP files are allowed.'), false);
  }
};

const serviceUpload = multer({
  storage,
  limits: { fileSize: DOCUMENT_MAX_SIZE_BYTES, files: 10 }, // 10 MB per file, max 10 files
  fileFilter,
});

// All service record operations require an authenticated session, valid role, and active garage status for garage callers
router.use(protect);
router.use(authorize('owner', 'garage', 'admin'));
router.use(requireActiveGarageIfGarage);

// Upload endpoint for service invoice and component photos (BR-03, FR-02)
router.post('/upload', (req, res) => {
  serviceUpload.any()(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          message: 'Uploaded file exceeds the 10 MB limit.',
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || 'File upload failed.',
      });
    }

    const files = req.files || [];

    // Validate magic-byte signatures for every uploaded file before accepting batch
    for (const f of files) {
      const ext = path.extname(f.filename).toLowerCase();
      if (!validateFileSignature(f.path, ext)) {
        files.forEach((uploaded) => safeUnlink(uploaded.path));
        return res.status(400).json({
          success: false,
          message: 'Uploaded file content does not match the declared file type.',
        });
      }
    }

    let invoiceUrl = '';
    const photoUrls = [];

    files.forEach((f) => {
      const protectedUrl = `/api/documents/files/${f.filename}`;
      if (f.fieldname === 'invoice' || (!invoiceUrl && f.mimetype === 'application/pdf')) {
        invoiceUrl = protectedUrl;
      } else {
        photoUrls.push(protectedUrl);
      }
    });

    // If only one file uploaded and it wasn't caught as invoice, assign it as primary
    if (files.length === 1 && !invoiceUrl) {
      invoiceUrl = `/api/documents/files/${files[0].filename}`;
    }

    return res.status(200).json({
      success: true,
      message: 'Files uploaded successfully.',
      data: {
        files: files.map((f) => ({
          filename: f.filename,
          originalName: f.originalname,
          fieldname: f.fieldname,
          mimetype: f.mimetype,
          size: f.size,
          fileUrl: `/api/documents/files/${f.filename}`,
        })),
        invoiceUrl,
        photoUrls,
      },
    });
  });
});

router.post('/vehicle/manual-entry', createServiceRecord);

router
  .route('/')
  .post(createServiceRecord)
  .get(getVehicleServiceRecords);

router
  .route('/:id')
  .get(getServiceRecordById)
  .patch(updateServiceRecord);

module.exports = router;
