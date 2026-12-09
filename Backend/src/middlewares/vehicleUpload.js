const path = require('path');
const fs = require('fs');
const multer = require('multer');
const {
  IMAGE_MIME_MAP,
  IMAGE_MAX_SIZE_BYTES,
  validateUploadType,
  generateSafeFilename,
  validateFileSignature,
  safeUnlink,
} = require('../utils/uploadSecurity');

// Destination directory for vehicle photos: Backend/uploads/vehicles/
const uploadDir = path.join(__dirname, '../../uploads/vehicles');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Multer disk storage with server-generated UUID filenames (never trusts originalname)
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const ownerTag = req.user && req.user._id
      ? String(req.user._id).replace(/[^a-f0-9]/gi, '')
      : 'anon';
    cb(null, generateSafeFilename(`vehicle-${ownerTag}`, file, IMAGE_MIME_MAP));
  },
});

const fileFilter = (req, file, cb) => {
  const { valid } = validateUploadType(file, IMAGE_MIME_MAP);
  if (valid) {
    cb(null, true);
  } else {
    cb(new Error('Invalid image format. Only JPG, PNG, and WEBP image files are allowed.'), false);
  }
};

const upload = multer({
  storage,
  limits: { fileSize: IMAGE_MAX_SIZE_BYTES }, // 5 MB limit
  fileFilter,
});

// Wrapper middleware supporting existing field names: 'image', 'photo', 'vehicleImage', 'file'
const uploadVehicleImage = (req, res, next) => {
  upload.fields([
    { name: 'image', maxCount: 1 },
    { name: 'photo', maxCount: 1 },
    { name: 'vehicleImage', maxCount: 1 },
    { name: 'file', maxCount: 1 },
  ])(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          message: 'Vehicle image file exceeds the 5 MB limit.',
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || 'Vehicle image upload failed.',
      });
    }

    if (!req.file && req.files) {
      req.file =
        req.files.image?.[0] ||
        req.files.photo?.[0] ||
        req.files.vehicleImage?.[0] ||
        req.files.file?.[0];
    }

    if (req.file) {
      const ext = path.extname(req.file.filename).toLowerCase();
      if (!validateFileSignature(req.file.path, ext)) {
        safeUnlink(req.file.path);
        req.file = undefined;
        return res.status(400).json({
          success: false,
          message: 'Uploaded image content does not match the declared image format.',
        });
      }
    }

    next();
  });
};

module.exports = {
  uploadVehicleImage,
  vehicleUploadDir: uploadDir,
};
