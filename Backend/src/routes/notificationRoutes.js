const express = require('express');
const router = express.Router();
const {
  createNotification,
  getNotifications,
  getNotificationById,
  markNotificationRead,
  markAllNotificationsRead,
  markNotificationUnread,
  dismissNotification,
  deleteNotification,
  getUnreadCount,
  getNotificationSettings,
  updateNotificationSettings,
  createNotificationDraft,
  getNotificationDrafts,
  getNotificationDraftById,
  updateNotificationDraft,
  deleteNotificationDraft,
} = require('../controllers/notificationController');
const { protect } = require('../middlewares/authMiddleware');

// All notification endpoints require an authenticated session
router.use(protect);

// Aggregate, settings, draft & bulk routes (registered before /:id to prevent route shadowing)
router.get('/unread-count', getUnreadCount);
router.patch('/mark-all-read', markAllNotificationsRead);
router.route('/settings').get(getNotificationSettings).patch(updateNotificationSettings);
router.route('/drafts').post(createNotificationDraft).get(getNotificationDrafts);
router
  .route('/drafts/:id')
  .get(getNotificationDraftById)
  .patch(updateNotificationDraft)
  .delete(deleteNotificationDraft);

// Base notification collection routes
router
  .route('/')
  .post(createNotification)
  .get(getNotifications);

// Individual notification status mutation routes
router.patch('/:id/read', markNotificationRead);
router.patch('/:id/unread', markNotificationUnread);
router.patch('/:id/dismiss', dismissNotification);

// Single notification resource operations
router
  .route('/:id')
  .get(getNotificationById)
  .delete(deleteNotification);

module.exports = router;
