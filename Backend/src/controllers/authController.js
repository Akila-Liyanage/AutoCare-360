const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const PasswordReset = require('../models/PasswordReset');
const { sendResetCodeEmail } = require('../services/emailService');
const { getJwtSecret } = require('../config/env');
const {
  ALLOWED_IMAGE_EXTENSIONS,
  resolveSafeStoredFilePath,
  safeUnlink,
} = require('../utils/uploadSecurity');

const PROFILE_UPLOAD_DIR = path.join(__dirname, '../../uploads/profile');
const MAX_OTP_ATTEMPTS = 5;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const getSanitizedUserTag = (userId) => String(userId || '').replace(/[^a-zA-Z0-9]/g, '');

const resolveOwnedProfileImagePath = (storedImageUrl, userId) => {
  if (!storedImageUrl || typeof storedImageUrl !== 'string') return null;
  const trimmed = storedImageUrl.trim();
  const match = trimmed.match(/\/(?:uploads\/profile|profile-image)\/([^/?#]+)$/);
  if (!match) return null;

  const candidateFilename = match[1];
  const userTag = getSanitizedUserTag(userId);
  if (!userTag || !candidateFilename.startsWith(`profile-${userTag}-`)) {
    return null;
  }

  const resolved = resolveSafeStoredFilePath(
    PROFILE_UPLOAD_DIR,
    candidateFilename,
    ALLOWED_IMAGE_EXTENSIONS
  );
  return resolved.valid ? resolved.filePath : null;
};

const hashSecret = (value) =>
  crypto.createHash('sha256').update(String(value)).digest('hex');

const generateToken = (userId, role, tokenVersion = 0) => {
  return jwt.sign(
    { id: userId, role, tokenVersion: typeof tokenVersion === 'number' ? tokenVersion : 0 },
    getJwtSecret(),
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
};

// @desc    Register a new user
// @route   POST /api/auth/register
// @access  Public
const register = async (req, res, next) => {
  try {
    const {
      fullName,
      email,
      phone,
      password,
      role,
      workshopName,
      businessRegNumber,
      businessRegistrationNumber,
      city,
    } = req.body;

    // Reject public registration of admin accounts
    if (role === 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Admin accounts cannot be created through public registration.',
      });
    }

    // Required fields check
    if (!fullName || !email || !phone || !password) {
      return res.status(400).json({
        success: false,
        message: 'Full name, email, phone number, and password are required.',
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 8 characters long.',
      });
    }

    const assignedRole = role === 'garage' ? 'garage' : 'owner';
    const emailNormalized = email.toLowerCase().trim();

    const resolvedWorkshopName = workshopName ? String(workshopName).trim() : '';
    const resolvedBusinessRegNumber = String(
      businessRegNumber || businessRegistrationNumber || ''
    ).trim();
    const resolvedCity = city ? String(city).trim() : '';

    if (assignedRole === 'garage') {
      if (!resolvedWorkshopName || !resolvedBusinessRegNumber || !resolvedCity) {
        return res.status(400).json({
          success: false,
          message:
            'Workshop name, business registration number, and city are required for garage partner registration.',
        });
      }
    }

    // Check for existing user
    const existingUser = await User.findOne({ email: emailNormalized });
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: 'An account with this email address already exists.',
      });
    }

    // Owner accounts start active; Garage accounts start pending verification per BRD
    const status = assignedRole === 'garage' ? 'pending' : 'active';

    const userPayload = {
      fullName: fullName.trim(),
      email: emailNormalized,
      phone: phone.trim(),
      password,
      role: assignedRole,
      status,
    };

    if (assignedRole === 'garage') {
      userPayload.workshopName = resolvedWorkshopName;
      userPayload.displayName = resolvedWorkshopName;
      userPayload.businessRegNumber = resolvedBusinessRegNumber;
      userPayload.city = resolvedCity;
    }

    const user = await User.create(userPayload);

    const token = generateToken(user._id, user.role, user.tokenVersion || 0);

    return res.status(201).json({
      success: true,
      message:
        assignedRole === 'garage'
          ? 'Garage partner account created and pending verification.'
          : 'Vehicle owner account registered successfully.',
      data: {
        user,
        token,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Authenticate user & return token
// @route   POST /api/auth/login
// @access  Public
const login = async (req, res, next) => {
  try {
    const { email, password, role, selectedRole } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both email and password.',
      });
    }

    const emailNormalized = email.toLowerCase().trim();
    const user = await User.findOne({ email: emailNormalized });

    // Anti-enumeration: identical generic error for unknown email and wrong password
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
    }

    // Role validation if client specified a role
    const requestedRole = role || selectedRole;
    if (requestedRole && user.role !== requestedRole) {
      return res.status(403).json({
        success: false,
        message: `Role mismatch. Your account is registered as '${user.role}', but you attempted to sign in as '${requestedRole}'.`,
      });
    }

    if (user.status === 'suspended') {
      return res.status(403).json({
        success: false,
        message: 'Your account has been suspended. Please contact support.',
      });
    }

    const token = generateToken(user._id, user.role, user.tokenVersion || 0);

    return res.status(200).json({
      success: true,
      message: 'Authentication successful.',
      data: {
        user,
        token,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get current logged in user profile
// @route   GET /api/auth/me
// @access  Private (Bearer JWT)
const getMe = async (req, res) => {
  return res.status(200).json({
    success: true,
    data: {
      user: req.user,
    },
  });
};

const GENERIC_FORGOT_PASSWORD_MESSAGE =
  'If an account exists for this email, a reset code has been sent.';
const GENERIC_OTP_INVALID_MESSAGE =
  'Invalid or expired verification code. Please check your code or request a new one.';

// @desc    Request password recovery code
// @route   POST /api/auth/forgot-password
// @access  Public
const forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body;

    if (!email || typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid account email address.',
      });
    }

    const emailNormalized = email.toLowerCase().trim();
    const user = await User.findOne({ email: emailNormalized });

    // Anti-enumeration protection: return uniform success response for unknown emails
    if (!user) {
      return res.status(200).json({
        success: true,
        message: GENERIC_FORGOT_PASSWORD_MESSAGE,
      });
    }

    // Invalidate existing recovery requests for this email
    await PasswordReset.deleteMany({ email: emailNormalized });

    // Generate secure 6-digit code and store only its SHA-256 hash
    const code = crypto.randomInt(100000, 999999).toString();
    const codeHash = hashSecret(code);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    await PasswordReset.create({
      email: emailNormalized,
      codeHash,
      attempts: 0,
      maxAttempts: MAX_OTP_ATTEMPTS,
      expiresAt,
    });

    const emailResult = await sendResetCodeEmail(emailNormalized, code);
    const isDevelopment = process.env.NODE_ENV === 'development';
    const deliveryFailed = isDevelopment
      ? !emailResult || !emailResult.success
      : !emailResult || !emailResult.delivered;

    if (deliveryFailed) {
      // Never leave an undelivered reset record usable; log safely without OTP or credentials
      await PasswordReset.deleteMany({ email: emailNormalized });
      console.error(
        `[Auth] Password reset email delivery failed (method=${emailResult?.method || 'unknown'}): ${emailResult?.error || 'SMTP delivery unavailable'}`
      );
      return res.status(200).json({
        success: true,
        message: GENERIC_FORGOT_PASSWORD_MESSAGE,
      });
    }

    return res.status(200).json({
      success: true,
      message: GENERIC_FORGOT_PASSWORD_MESSAGE,
      ...(isDevelopment && { devCode: code }),
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Verify 6-digit recovery code & issue one-time reset token (stored hashed only)
// @route   POST /api/auth/verify-code
// @access  Public
const verifyCode = async (req, res, next) => {
  try {
    const { email, code } = req.body;

    if (!email || !code) {
      return res.status(400).json({
        success: false,
        message: 'Email address and 6-digit verification code are required.',
      });
    }

    const emailNormalized = String(email).toLowerCase().trim();
    const cleanCode = String(code).trim();

    const resetRecord = await PasswordReset.findOne({ email: emailNormalized }).sort({ createdAt: -1 });

    // Generic failure prevents revealing whether an active recovery request/email exists
    if (!resetRecord || resetRecord.usedAt || resetRecord.lockedAt) {
      return res.status(400).json({
        success: false,
        message: GENERIC_OTP_INVALID_MESSAGE,
      });
    }

    const maxAttempts = resetRecord.maxAttempts || MAX_OTP_ATTEMPTS;
    const currentAttempts = resetRecord.attempts || 0;

    if (currentAttempts >= maxAttempts) {
      resetRecord.lockedAt = new Date();
      await resetRecord.save();
      return res.status(400).json({
        success: false,
        message: GENERIC_OTP_INVALID_MESSAGE,
      });
    }

    if (new Date() > new Date(resetRecord.expiresAt)) {
      await PasswordReset.deleteMany({ email: emailNormalized });
      return res.status(400).json({
        success: false,
        message: GENERIC_OTP_INVALID_MESSAGE,
      });
    }

    const candidateHash = hashSecret(cleanCode);
    if (candidateHash !== resetRecord.codeHash) {
      resetRecord.attempts = currentAttempts + 1;
      if (resetRecord.attempts >= maxAttempts) {
        resetRecord.lockedAt = new Date();
        resetRecord.tokenHash = null;
        resetRecord.isVerified = false;
      }
      await resetRecord.save();
      return res.status(400).json({
        success: false,
        message: GENERIC_OTP_INVALID_MESSAGE,
      });
    }

    // Code matches: generate one-time cryptographically secure reset token & store ONLY SHA-256 hash
    const resetToken = crypto.randomBytes(32).toString('hex');
    resetRecord.tokenHash = hashSecret(resetToken);
    resetRecord.isVerified = true;
    await resetRecord.save();

    return res.status(200).json({
      success: true,
      message: 'Verification code confirmed. You may now create a new password.',
      data: {
        resetToken,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Resend a new verification code
// @route   POST /api/auth/resend-code
// @access  Public
const resendCode = async (req, res, next) => {
  try {
    const { email } = req.body;

    if (!email || typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid account email address.',
      });
    }

    const emailNormalized = email.toLowerCase().trim();
    const user = await User.findOne({ email: emailNormalized });

    if (!user) {
      return res.status(200).json({
        success: true,
        message: GENERIC_FORGOT_PASSWORD_MESSAGE,
      });
    }

    // Invalidate previous code
    await PasswordReset.deleteMany({ email: emailNormalized });

    // Generate fresh code and store only hash
    const code = crypto.randomInt(100000, 999999).toString();
    const codeHash = hashSecret(code);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await PasswordReset.create({
      email: emailNormalized,
      codeHash,
      attempts: 0,
      maxAttempts: MAX_OTP_ATTEMPTS,
      expiresAt,
    });

    const emailResult = await sendResetCodeEmail(emailNormalized, code);
    const isDevelopment = process.env.NODE_ENV === 'development';
    const deliveryFailed = isDevelopment
      ? !emailResult || !emailResult.success
      : !emailResult || !emailResult.delivered;

    if (deliveryFailed) {
      // Never leave an undelivered reset record usable; log safely without OTP or credentials
      await PasswordReset.deleteMany({ email: emailNormalized });
      console.error(
        `[Auth] Password reset resend delivery failed (method=${emailResult?.method || 'unknown'}): ${emailResult?.error || 'SMTP delivery unavailable'}`
      );
      return res.status(200).json({
        success: true,
        message: GENERIC_FORGOT_PASSWORD_MESSAGE,
      });
    }

    return res.status(200).json({
      success: true,
      message: GENERIC_FORGOT_PASSWORD_MESSAGE,
      ...(isDevelopment && { devCode: code }),
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Set new password using verified reset token (single-use; invalidates prior JWT sessions)
// @route   POST /api/auth/reset-password
// @access  Public
const resetPassword = async (req, res, next) => {
  try {
    const { email, resetToken, newPassword } = req.body;

    if (!email || !resetToken || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Email, reset authorization token, and new password are required.',
      });
    }

    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 8 characters long.',
      });
    }

    const emailNormalized = String(email).toLowerCase().trim();
    const candidateTokenHash = hashSecret(String(resetToken).trim());

    const resetRecord = await PasswordReset.findOne({
      email: emailNormalized,
      tokenHash: candidateTokenHash,
      isVerified: true,
    });

    if (
      !resetRecord ||
      resetRecord.usedAt ||
      resetRecord.lockedAt ||
      new Date() > new Date(resetRecord.expiresAt)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired password reset session. Please restart recovery.',
      });
    }

    const user = await User.findOne({ email: emailNormalized });
    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired password reset session. Please restart recovery.',
      });
    }

    // Set new password and increment tokenVersion to immediately invalidate prior JWT sessions
    user.password = newPassword;
    user.tokenVersion = (typeof user.tokenVersion === 'number' ? user.tokenVersion : 0) + 1;
    await user.save();

    // Mark used and delete all active reset records for this email to guarantee single-use
    resetRecord.usedAt = new Date();
    await PasswordReset.deleteMany({ email: emailNormalized });

    return res.status(200).json({
      success: true,
      message: 'Password has been reset successfully. You can now sign in with your new password.',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update current authenticated user's profile
// @route   PATCH /api/auth/profile
// @access  Private (Bearer JWT)
const updateProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'Account not found.',
      });
    }

    const {
      fullName,
      phone,
      displayName,
      preferredLanguage,
      timezone,
      city,
      country,
      profileImage,
    } = req.body;

    // Strict validation and whitelisting of mutable profile fields only
    if (fullName !== undefined) {
      const trimmedName = String(fullName).trim();
      if (trimmedName.length < 2) {
        return res.status(400).json({
          success: false,
          message: 'Full name must be at least 2 characters long.',
        });
      }
      user.fullName = trimmedName;
    }

    if (phone !== undefined) {
      const trimmedPhone = String(phone).trim();
      if (!trimmedPhone) {
        return res.status(400).json({
          success: false,
          message: 'Phone number cannot be empty.',
        });
      }
      user.phone = trimmedPhone;
    }

    if (displayName !== undefined) {
      user.displayName = String(displayName).trim();
    }

    if (preferredLanguage !== undefined) {
      user.preferredLanguage = String(preferredLanguage).trim();
    }

    if (timezone !== undefined) {
      user.timezone = String(timezone).trim();
    }

    if (city !== undefined) {
      user.city = String(city).trim();
    }

    if (country !== undefined) {
      user.country = String(country).trim();
    }

    if (profileImage !== undefined) {
      if (typeof profileImage !== 'string' && profileImage !== null) {
        return res.status(400).json({
          success: false,
          message: 'Invalid profile image value.',
        });
      }
      const trimmedProfileImage = profileImage === null ? '' : profileImage.trim();
      const currentProfileImage = (user.profileImage || '').trim();
      if (trimmedProfileImage === '') {
        // Allow explicit avatar removal; unlink only if previously stored & owned by this user
        const ownedPath = resolveOwnedProfileImagePath(currentProfileImage, user._id);
        if (ownedPath) {
          safeUnlink(ownedPath);
        }
        user.profileImage = '';
      } else if (trimmedProfileImage !== currentProfileImage) {
        // Never trust arbitrary client-supplied upload paths; new images must come via upload middleware
        return res.status(400).json({
          success: false,
          message: 'Profile image must be uploaded through the profile image upload endpoint.',
        });
      }
    }

    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Owner profile updated successfully.',
      data: {
        user,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Upload profile image (multipart/form-data)
// @route   POST /api/auth/profile/image
// @access  Private (Bearer JWT)
const uploadProfileImage = async (req, res, next) => {
  try {
    if (!req.file || !req.file.filename) {
      return res.status(400).json({
        success: false,
        message: 'No image file was provided. Please choose a JPG or PNG image.',
      });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      safeUnlink(req.file.path);
      return res.status(404).json({
        success: false,
        message: 'Account not found.',
      });
    }

    const newFilename = path.basename(String(req.file.filename));
    const userTag = getSanitizedUserTag(user._id);
    const resolvedNewUpload = resolveSafeStoredFilePath(
      PROFILE_UPLOAD_DIR,
      newFilename,
      ALLOWED_IMAGE_EXTENSIONS
    );
    if (!resolvedNewUpload.valid || !newFilename.startsWith(`profile-${userTag}-`)) {
      safeUnlink(req.file.path);
      return res.status(400).json({
        success: false,
        message: 'Uploaded profile image failed ownership and path verification.',
      });
    }

    // Clean up ONLY the previous profile image stored in this user's DB record and owned by this user
    const previousOwnedPath = resolveOwnedProfileImagePath(user.profileImage, user._id);
    if (previousOwnedPath && previousOwnedPath !== resolvedNewUpload.filePath) {
      safeUnlink(previousOwnedPath);
    }

    const imageUrl = `${req.protocol}://${req.get('host')}/api/auth/uploads/profile/${newFilename}`;
    user.profileImage = imageUrl;
    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Profile image uploaded and updated successfully.',
      data: {
        user,
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  register,
  login,
  getMe,
  updateProfile,
  uploadProfileImage,
  forgotPassword,
  verifyCode,
  resendCode,
  resetPassword,
};

