const path = require('path');
const fs = require('fs');
const multer = require('multer');
const {
  DOCUMENT_MIME_MAP,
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

// Multer storage configuration with server-generated UUID filenames (never trusts originalname)
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    cb(null, generateSafeFilename('doc', file, DOCUMENT_MIME_MAP));
  },
});

const fileFilter = (req, file, cb) => {
  const { valid } = validateUploadType(file, DOCUMENT_MIME_MAP);
  if (valid) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Only PDF, JPG, and PNG files are allowed.'), false);
  }
};

const upload = multer({
  storage,
  limits: { fileSize: DOCUMENT_MAX_SIZE_BYTES }, // 10 MB limit
  fileFilter,
});

// Middleware wrapper to enforce magic-byte verification and handle multer errors cleanly
const uploadDocument = (req, res, next) => {
  upload.single('document')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          message: 'File size exceeds the 10 MB limit.',
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || 'Document file upload failed.',
      });
    }

    if (req.file) {
      const ext = path.extname(req.file.filename).toLowerCase();
      if (!validateFileSignature(req.file.path, ext)) {
        safeUnlink(req.file.path);
        req.file = undefined;
        return res.status(400).json({
          success: false,
          message: 'Uploaded file content does not match the declared file type.',
        });
      }
    }

    next();
  });
};

module.exports = {
  uploadDocument,
  documentUploadDir: uploadDir,
};
