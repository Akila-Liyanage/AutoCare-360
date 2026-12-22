/**
 * Central Notification & Email Orchestration Service for AutoCare 360
 * - Reuses the existing Notification model, User model, and emailService.js (no parallel systems).
 * - Respects user preferences for optional categories while NEVER allowing critical/system alerts
 *   (account status, garage verification, security) to be disabled.
 * - Guarantees that outbound email failures NEVER crash or roll back normal business operations.
 * - Never logs secrets, passwords, OTPs, reset tokens, or SMTP credentials.
 */

const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const User = require('../models/User');

const DEFAULT_NOTIFICATION_SETTINGS = Object.freeze({
  inAppNotifications: true,
  serviceReminders: true,
  documentExpiryAlerts: true,
  emailNotifications: true,
  serviceEmails: true,
  documentExpiryEmails: true,
  quotationEmails: true,
  transferEmails: true,
});

const ALLOWED_NOTIFICATION_SETTING_KEYS = Object.keys(DEFAULT_NOTIFICATION_SETTINGS);

const CRITICAL_CATEGORIES = new Set([
  'critical',
  'system',
  'security',
  'account_status',
  'garage_verification',
]);

const resolveNotificationSettings = (prefs) => ({
  inAppNotifications:
    typeof prefs?.inAppNotifications === 'boolean'
      ? prefs.inAppNotifications
      : DEFAULT_NOTIFICATION_SETTINGS.inAppNotifications,
  serviceReminders:
    typeof prefs?.serviceReminders === 'boolean'
      ? prefs.serviceReminders
      : DEFAULT_NOTIFICATION_SETTINGS.serviceReminders,
  documentExpiryAlerts:
    typeof prefs?.documentExpiryAlerts === 'boolean'
      ? prefs.documentExpiryAlerts
      : DEFAULT_NOTIFICATION_SETTINGS.documentExpiryAlerts,
  emailNotifications:
    typeof prefs?.emailNotifications === 'boolean'
      ? prefs.emailNotifications
      : DEFAULT_NOTIFICATION_SETTINGS.emailNotifications,
  serviceEmails:
    typeof prefs?.serviceEmails === 'boolean'
      ? prefs.serviceEmails
      : DEFAULT_NOTIFICATION_SETTINGS.serviceEmails,
  documentExpiryEmails:
    typeof prefs?.documentExpiryEmails === 'boolean'
      ? prefs.documentExpiryEmails
      : DEFAULT_NOTIFICATION_SETTINGS.documentExpiryEmails,
  quotationEmails:
    typeof prefs?.quotationEmails === 'boolean'
      ? prefs.quotationEmails
      : DEFAULT_NOTIFICATION_SETTINGS.quotationEmails,
  transferEmails:
    typeof prefs?.transferEmails === 'boolean'
      ? prefs.transferEmails
      : DEFAULT_NOTIFICATION_SETTINGS.transferEmails,
});

// Detect whether a Mongoose model method is an unmocked model call while DB is disconnected.
// In real runtime (readyState 1 or 2) or mocked unit tests (method replaced), returns true.
const canInvokeModelMethod = (model, methodName) => {
  if (!model || typeof model[methodName] !== 'function') {
    return false;
  }
  const isUnmockedMongooseMethod =
    typeof mongoose.Model?.[methodName] === 'function' &&
    model[methodName] === mongoose.Model[methodName];
  if (isUnmockedMongooseMethod && mongoose.connection?.readyState === 0) {
    return false;
  }
  return true;
};

const safeFindUserById = async (userId, selectFields = '') => {
  if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
    return null;
  }
  if (!canInvokeModelMethod(User, 'findById')) {
    return null;
  }
  try {
    const queryOrDoc = User.findById(userId);
    if (!queryOrDoc) return null;
    if (selectFields && typeof queryOrDoc.select === 'function') {
      return await queryOrDoc.select(selectFields);
    }
    return await queryOrDoc;
  } catch {
    return null;
  }
};

const isCriticalCategory = (category) =>
  !category || CRITICAL_CATEGORIES.has(String(category).trim().toLowerCase());

/**
 * Evaluate whether an in-app notification should be created for a user.
 * Critical/system alerts can NEVER be suppressed.
 */
const shouldCreateNotification = async (userId, category, userDoc = null) => {
  if (isCriticalCategory(category)) {
    return true;
  }
  const inAppKey = ALLOWED_NOTIFICATION_SETTING_KEYS.includes(category)
    ? category
    : null;
  const user = userDoc || (await safeFindUserById(userId, 'notificationPreferences'));
  const settings = resolveNotificationSettings(user?.notificationPreferences);
  if (!settings.inAppNotifications) {
    return false;
  }
  if (inAppKey && !settings[inAppKey]) {
    return false;
  }
  return true;
};

/**
 * Evaluate whether an outbound email notification should be sent for a user.
 * Critical/system security & account-status emails can NEVER be suppressed.
 */
const shouldSendEmailNotification = async (userId, emailCategory, userDoc = null) => {
  if (isCriticalCategory(emailCategory)) {
    return true;
  }
  const user = userDoc || (await safeFindUserById(userId, 'notificationPreferences'));
  const settings = resolveNotificationSettings(user?.notificationPreferences);
  if (!settings.emailNotifications) {
    return false;
  }
  if (ALLOWED_NOTIFICATION_SETTING_KEYS.includes(emailCategory)) {
    return Boolean(settings[emailCategory]);
  }
  return true;
};

/**
 * Centralized MongoDB Notification creator with optional preference & deduplication enforcement.
 */
const createUserNotification = async ({
  userId,
  type,
  title,
  message,
  vehicleId = null,
  priority = 'medium',
  source = 'system',
  dueDate = null,
  reminderDate = null,
  relatedServiceRecordId = null,
  relatedDocumentId = null,
  relatedEntity = null,
  metadata = null,
  preferenceCategory = 'critical',
  dedupKey = null,
  dedupWindowMs = null,
  userDoc = null,
  notificationModel = Notification,
}) => {
  if (!userId || !title || !message || !type) {
    return { created: false, skipped: true, reason: 'missing_fields', notification: null };
  }

  const allowed = await shouldCreateNotification(userId, preferenceCategory, userDoc);
  if (!allowed) {
    return { created: false, skipped: true, reason: 'preference_disabled', notification: null };
  }

  if (!canInvokeModelMethod(notificationModel, 'create')) {
    return { created: false, skipped: true, reason: 'model_unavailable', notification: null };
  }

  // Optional deduplication check (used for document expiry reminders and idempotent alerts)
  if (dedupKey && canInvokeModelMethod(notificationModel, 'findOne')) {
    try {
      const dedupQuery = { userId, dedupKey };
      if (Number.isFinite(dedupWindowMs) && dedupWindowMs > 0) {
        dedupQuery.createdAt = { $gte: new Date(Date.now() - dedupWindowMs) };
      }
      const existing = await notificationModel.findOne(dedupQuery);
      if (existing) {
        return {
          created: false,
          skipped: true,
          duplicate: true,
          reason: 'deduplicated',
          notification: existing,
        };
      }
    } catch {
      // Fall through safely if dedup query fails on partial mock
    }
  }

  const payload = {
    userId,
    vehicleId: vehicleId || null,
    title: String(title).trim(),
    message: String(message).trim(),
    type: String(type).trim(),
    priority: ['low', 'medium', 'high'].includes(priority) ? priority : 'medium',
    status: 'unread',
    deliveryStatus: 'sent',
    source: ['manual', 'service', 'document', 'system'].includes(source) ? source : 'system',
    dueDate: dueDate || null,
    reminderDate: reminderDate || null,
    relatedServiceRecordId: relatedServiceRecordId || null,
    relatedDocumentId: relatedDocumentId || null,
    ...(relatedEntity ? { relatedEntity } : {}),
    ...(metadata ? { metadata } : {}),
    ...(dedupKey ? { dedupKey } : {}),
  };

  try {
    const created = await notificationModel.create(payload);
    return { created: true, skipped: false, duplicate: false, notification: created };
  } catch (err) {
    console.warn(`[Notification Service]: Failed to create notification (${type}): ${err.message}`);
    return { created: false, skipped: false, error: err.message, notification: null };
  }
};

/**
 * Safely execute an outbound informational email call so SMTP errors NEVER break
 * the primary business transaction and NEVER expose credentials or sensitive tokens.
 */
const dispatchEmailSafely = async (sendFn, contextLabel = 'BusinessEvent') => {
  if (typeof sendFn !== 'function') {
    return { success: false, delivered: false, method: 'skipped', error: 'No email function provided.' };
  }
  try {
    const result = await sendFn();
    if (result && !result.delivered && result.method !== 'unconfigured') {
      console.warn(
        `[Email Service (${contextLabel})]: Outbound email not delivered (method=${result.method || 'unknown'}).`
      );
    }
    return result || { success: false, delivered: false, method: 'unknown' };
  } catch (err) {
    console.warn(
      `[Email Service (${contextLabel})]: Non-fatal email dispatch error: ${err?.message || 'Unknown error'}`
    );
    return {
      success: false,
      delivered: false,
      method: 'error',
      error: err?.message || 'Email dispatch error',
    };
  }
};

/**
 * Resolve recipient user details cleanly from either an already-loaded user object or userId.
 */
const resolveRecipientUser = async (userId, userDoc = null) => {
  if (userDoc && typeof userDoc === 'object' && userDoc.email) {
    return userDoc;
  }
  if (!userId) return userDoc || null;
  const loaded = await safeFindUserById(
    userId,
    'fullName displayName workshopName email role status notificationPreferences'
  );
  return loaded || userDoc || null;
};

module.exports = {
  DEFAULT_NOTIFICATION_SETTINGS,
  ALLOWED_NOTIFICATION_SETTING_KEYS,
  resolveNotificationSettings,
  isCriticalCategory,
  shouldCreateNotification,
  shouldSendEmailNotification,
  createUserNotification,
  dispatchEmailSafely,
  resolveRecipientUser,
};
