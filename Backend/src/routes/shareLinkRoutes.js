const express = require('express');
const router = express.Router();
const {
  createShareLink,
  getOwnerShareLinks,
  getShareLinkById,
  revokeShareLink,
  deleteShareLink,
  getPublicSharedRecord,
} = require('../controllers/shareLinkController');
const { protect } = require('../middlewares/authMiddleware');
const { publicEndpointRateLimiter } = require('../middlewares/rateLimitMiddleware');

// Public route to view shared vehicle records (No login required - token validated, rate-limited)
router.get('/public/:token', publicEndpointRateLimiter, getPublicSharedRecord);

// All protected share-link endpoints require an authenticated owner session
router.use(protect);

// Base collection routes
router
  .route('/')
  .post(createShareLink)
  .get(getOwnerShareLinks);

// Revocation status mutation route
router.patch('/:id/revoke', revokeShareLink);

// Individual share-link resource routes
router
  .route('/:id')
  .get(getShareLinkById)
  .delete(deleteShareLink);

module.exports = router;
