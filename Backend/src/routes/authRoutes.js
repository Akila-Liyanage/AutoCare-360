const path = require('path');
const fs = require('fs');
const express = require('express');
const router = express.Router();
const multer = require('multer');
const {
  register,
  login,
  getMe,
  updateProfile,
  uploadProfileImage,
  forgotPassword,
  verifyCode,
  resendCode,
  resetPassword,
} = require('../controllers/authController');
const { protect } = require('../middlewares/authMiddleware');
const {
  authLoginRateLimiter,
  passwordRecoveryRateLimiter,
} = require('../middlewares/rateLimitMiddleware');
const {
  IMAGE_MIME_MAP,
  IMAGE_MAX_SIZE_BYTES,
  validateUploadType,
  generateSafeFilename,
  validateFileSignature,
  safeUnlink,
} = require('../utils/uploadSecurity');

const uploadDir = path.join(__dirname, '../../uploads/profile');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const userId = req.user ? String(req.user._id).replace(/[^a-zA-Z0-9]/g, '') : 'user';
    cb(null, generateSafeFilename(`profile-${userId}`, file, IMAGE_MIME_MAP));
  },
});

const upload = multer({
  storage,
  limits: { fileSize: IMAGE_MAX_SIZE_BYTES }, // 5 MB limit
  fileFilter: (req, file, cb) => {
    const { valid } = validateUploadType(file, IMAGE_MIME_MAP);
    if (valid) {
      cb(null, true);
    } else {
      cb(new Error('Only JPG, PNG, and WEBP images are supported.'), false);
    }
  },
});

const uploadAvatarMiddleware = (req, res, next) => {
  upload.fields([
    { name: 'profileImage', maxCount: 1 },
    { name: 'image', maxCount: 1 },
    { name: 'avatar', maxCount: 1 },
  ])(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          message: 'Profile image exceeds the 5 MB limit.',
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || 'Image upload failed',
      });
    }
    if (!req.file && req.files) {
      req.file = req.files.profileImage?.[0] || req.files.image?.[0] || req.files.avatar?.[0];
    }
    if (req.file) {
      const ext = path.extname(req.file.filename).toLowerCase();
      if (!validateFileSignature(req.file.path, ext)) {
        safeUnlink(req.file.path);
        req.file = undefined;
        return res.status(400).json({
          success: false,
          message: 'Uploaded profile image content does not match the declared image format.',
        });
      }
    }
    next();
  });
};

// Static file serving restricted ONLY to profile images (never exposing private documents directory)
const allowedProfileImageExtensions = ['.jpg', '.jpeg', '.png', '.webp'];
const resolvedProfileUploadDir = path.resolve(uploadDir);

router.use('/uploads/profile', express.static(uploadDir));
router.get('/profile-image/:filename', (req, res) => {
  const rawFilename = req.params.filename;
  if (
    !rawFilename ||
    typeof rawFilename !== 'string' ||
    !rawFilename.trim() ||
    rawFilename.includes('\0') ||
    rawFilename.includes('..') ||
    rawFilename.includes('/') ||
    rawFilename.includes('\\') ||
    /%2e|%2f|%5c/i.test(rawFilename)
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid profile image filename.',
    });
  }

  const safeFilename = path.basename(rawFilename);
  const ext = path.extname(safeFilename).toLowerCase();
  if (
    safeFilename !== rawFilename ||
    safeFilename === '.' ||
    safeFilename === '..' ||
    !allowedProfileImageExtensions.includes(ext)
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid profile image filename.',
    });
  }

  const filePath = path.resolve(resolvedProfileUploadDir, safeFilename);
  if (!filePath.startsWith(resolvedProfileUploadDir + path.sep)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid profile image filename.',
    });
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return res.status(404).json({
      success: false,
      message: 'Profile image not found.',
    });
  }

  if (!stat.isFile()) {
    return res.status(404).json({
      success: false,
      message: 'Profile image not found.',
    });
  }

  return res.sendFile(filePath, (err) => {
    if (err && !res.headersSent) {
      res.status(404).json({
        success: false,
        message: 'Profile image not found.',
      });
    }
  });
});

// Standard Auth (rate-limited for login/register abuse protection)
router.post('/register', authLoginRateLimiter, register);
router.post('/login', authLoginRateLimiter, login);
router.get('/me', protect, getMe);
router.patch('/profile', protect, updateProfile);
router.post('/profile/image', protect, uploadAvatarMiddleware, uploadProfileImage);
router.post('/profile-image', protect, uploadAvatarMiddleware, uploadProfileImage);

// Password Recovery Flow (rate-limited to protect OTP/reset tokens)
router.post('/forgot-password', passwordRecoveryRateLimiter, forgotPassword);
router.post('/verify-code', passwordRecoveryRateLimiter, verifyCode);
router.post('/resend-code', passwordRecoveryRateLimiter, resendCode);
router.post('/reset-password', passwordRecoveryRateLimiter, resetPassword);

module.exports = router;
