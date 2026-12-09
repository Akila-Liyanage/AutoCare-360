const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { getJwtSecret } = require('../config/env');

const protect = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer ')
  ) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Access denied. No authentication token provided.',
    });
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret());

    const user = await User.findById(decoded.id).select('-password');
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication failed. User no longer exists.',
      });
    }

    if (user.status === 'suspended') {
      return res.status(403).json({
        success: false,
        message: 'Account has been suspended. Please contact support.',
      });
    }

    // Reject JWTs issued before the user's latest password reset (tokenVersion mismatch)
    const currentTokenVersion = typeof user.tokenVersion === 'number' ? user.tokenVersion : 0;
    const jwtTokenVersion = typeof decoded.tokenVersion === 'number' ? decoded.tokenVersion : 0;
    if (jwtTokenVersion !== currentTokenVersion) {
      return res.status(401).json({
        success: false,
        message: 'Session has been invalidated. Please sign in again.',
      });
    }

    req.user = user;
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired authentication token.',
      error: error.message,
    });
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Forbidden. Role '${req.user ? req.user.role : 'unauthenticated'}' is not authorized to access this resource.`,
      });
    }
    next();
  };
};

const requireActiveGarage = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: 'Access denied. Authentication required.',
    });
  }

  if (req.user.role === 'admin') {
    return next();
  }

  if (req.user.role !== 'garage') {
    return res.status(403).json({
      success: false,
      message: `Forbidden. Role '${req.user.role}' is not authorized to access garage resources.`,
    });
  }

  if (req.user.status !== 'active') {
    return res.status(403).json({
      success: false,
      message: 'Garage account is not active.',
    });
  }

  return next();
};

// Enforces active status for Garage callers while allowing Owner and Admin roles through on shared routes
const requireActiveGarageIfGarage = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: 'Access denied. Authentication required.',
    });
  }

  if (req.user.role === 'garage' && req.user.status !== 'active') {
    return res.status(403).json({
      success: false,
      message: 'Garage account is not active.',
    });
  }

  return next();
};

module.exports = { protect, authorize, requireActiveGarage, requireActiveGarageIfGarage };

