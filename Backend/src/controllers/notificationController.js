const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const Vehicle = require('../models/Vehicle');
const User = require('../models/User');
const {
  DEFAULT_NOTIFICATION_SETTINGS,
  ALLOWED_NOTIFICATION_SETTING_KEYS,
  resolveNotificationSettings,
  shouldCreateNotification,
  shouldSendEmailNotification,
  dispatchEmailSafely,
  resolveRecipientUser,
} = require('../services/notificationService');
const { sendDocumentExpiryEmail } = require('../services/emailService');

// Secondary in-memory guard for email-only expiry deduplication when in-app alerts are disabled
const recentEmailOnlyExpiryKeys = new Set();

const resolveExpiryReminderWindow = (daysLeft) => {
  if (daysLeft < 0) return 'expired';
  if (daysLeft === 0) return 'due_today';
  if (daysLeft <= 7) return '7d';
  return '30d';
};

const buildExpiryDedupKey = (vehicleId, type, expiryDate, windowTag) => {
  const dateKey = new Date(expiryDate).toISOString().slice(0, 10);
  return `expiry:${String(vehicleId)}:${type}:${dateKey}:${windowTag}`;
};

// @desc    Create a new manual notification/reminder
// @route   POST /api/notifications
// @access  Private (Owner Only)
const createNotification = async (req, res, next) => {
  try {
    // Authenticated owner authorization
    if (req.user.role !== 'owner') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only vehicle owners can create manual notifications.',
      });
    }

    const {
      vehicleId,
      title,
      message,
      type,
      priority,
      reminderDate,
      dueDate,
      relatedServiceRecordId,
      relatedDocumentId,
    } = req.body;

    // Validate required fields
    if (!title || !message || !type) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields: title, message, and type.',
      });
    }

    // Vehicle ownership validation if vehicleId is provided
    let associatedVehicleId = null;
    if (vehicleId) {
      if (!mongoose.Types.ObjectId.isValid(vehicleId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid vehicle ID format.',
        });
      }

      const vehicle = await Vehicle.findById(vehicleId);
      if (!vehicle) {
        return res.status(404).json({
          success: false,
          message: 'Associated vehicle not found.',
        });
      }

      if (vehicle.ownerId.toString() !== req.user._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You can only create notifications for vehicles you own.',
        });
      }

      associatedVehicleId = vehicle._id;
    }

    // Optional related service record ID validation
    if (relatedServiceRecordId && !mongoose.Types.ObjectId.isValid(relatedServiceRecordId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid related service record ID format.',
      });
    }

    // Optional related document ID validation
    if (relatedDocumentId && !mongoose.Types.ObjectId.isValid(relatedDocumentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid related document ID format.',
      });
    }

    // Create notification document enforcing owner provenance defaults
    const notification = await Notification.create({
      userId: req.user._id,
      createdBy: req.user._id,
      deliveryStatus: 'sent',
      vehicleId: associatedVehicleId,
      title: title.trim(),
      message: message.trim(),
      type: type.trim(),
      priority: priority || 'medium',
      status: 'unread',
      source: 'manual',
      reminderDate: reminderDate ? new Date(reminderDate) : null,
      dueDate: dueDate ? new Date(dueDate) : null,
      relatedServiceRecordId: relatedServiceRecordId || null,
      relatedDocumentId: relatedDocumentId || null,
      isDismissed: false,
      readAt: null,
    });

    return res.status(201).json({
      success: true,
      message: 'Notification created successfully.',
      data: {
        notification,
      },
    });
  } catch (error) {
    if (error.name === 'ValidationError') {
      const messages = Object.values(error.errors).map((val) => val.message);
      return res.status(400).json({
        success: false,
        message: messages.join(', '),
      });
    }
    next(error);
  }
};

// Helper to automatically check and generate regulatory expiry notifications + deduplicated emails
// (Insurance, Revenue License, Emission Test)
const checkAndGenerateExpiryNotifications = async (userId) => {
  try {
    const ownerUser = await resolveRecipientUser(userId);
    const [allowDocExpiryAlerts, allowDocExpiryEmails] = await Promise.all([
      shouldCreateNotification(userId, 'documentExpiryAlerts', ownerUser),
      shouldSendEmailNotification(userId, 'documentExpiryEmails', ownerUser),
    ]);

    if (!allowDocExpiryAlerts && !allowDocExpiryEmails) {
      return;
    }

    const vehicles = await Vehicle.find({ ownerId: userId, status: { $ne: 'Archived' } });
    const now = new Date();
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);

    const processExpiryItem = async ({
      vehicle,
      expiryDateRaw,
      type,
      documentLabel,
      titleBuilder,
      messageBuilder,
    }) => {
      if (!expiryDateRaw) return;
      const expiry = new Date(expiryDateRaw);
      if (Number.isNaN(expiry.getTime())) return;

      const diffMs = expiry - now;
      const daysLeft = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
      if (daysLeft > 30) return;

      const priority = daysLeft <= 7 ? 'high' : 'medium';
      const urgency =
        daysLeft < 0
          ? 'has expired'
          : daysLeft === 0
          ? 'expires today'
          : `expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`;
      const formattedDate = expiry.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });

      const windowTag = resolveExpiryReminderWindow(daysLeft);
      const dedupKey = buildExpiryDedupKey(vehicle._id, type, expiry, windowTag);

      // Deduplicate by exact reminder window first, then fallback to recent 3-day check
      const existingByKey = await Notification.findOne({ userId, dedupKey });
      if (existingByKey) return;

      const existingRecent = await Notification.findOne({
        userId,
        vehicleId: vehicle._id,
        type,
        createdAt: { $gte: threeDaysAgo },
      });
      if (existingRecent) return;

      const title = titleBuilder({ urgency, formattedDate, daysLeft });
      const message = messageBuilder({ urgency, formattedDate, daysLeft });

      let createdNotification = null;
      if (allowDocExpiryAlerts) {
        createdNotification = await Notification.create({
          userId,
          vehicleId: vehicle._id,
          title,
          message,
          type,
          priority,
          status: 'unread',
          source: 'system',
          dueDate: expiry,
          dedupKey,
          relatedEntity: { kind: 'vehicle', id: vehicle._id },
          metadata: {
            documentType: documentLabel,
            reminderWindow: windowTag,
            daysRemaining: daysLeft,
          },
        });
      }

      if (allowDocExpiryEmails && ownerUser?.email) {
        const memKey = `${String(userId)}:${dedupKey}`;
        if (!allowDocExpiryAlerts && recentEmailOnlyExpiryKeys.has(memKey)) {
          return;
        }
        const emailResult = await dispatchEmailSafely(
          () =>
            sendDocumentExpiryEmail({
              to: ownerUser.email,
              ownerName: ownerUser.fullName || ownerUser.displayName || '',
              documentType: documentLabel,
              vehicleId: vehicle._id,
              vehicleReg: vehicle.registrationNumber || '',
              vehicleMakeModel: [vehicle.manufacturer, vehicle.model].filter(Boolean).join(' '),
              expiryDate: expiry,
              daysRemaining: daysLeft,
            }),
          `DocumentExpiry:${type}`
        );

        if (emailResult?.delivered || emailResult?.success) {
          if (!allowDocExpiryAlerts) {
            recentEmailOnlyExpiryKeys.add(memKey);
          }
          if (createdNotification?._id && typeof Notification.updateOne === 'function') {
            try {
              await Notification.updateOne(
                { _id: createdNotification._id },
                { $set: { emailSentAt: new Date() } }
              );
            } catch {
              // Non-fatal metadata stamp
            }
          }
        }
      }
    };

    for (const vehicle of vehicles) {
      const vehicleLabel = [vehicle.manufacturer, vehicle.model].filter(Boolean).join(' ') || 'Vehicle';

      // 1. Insurance Expiry Check
      await processExpiryItem({
        vehicle,
        expiryDateRaw: vehicle.insuranceExpiryDate,
        type: 'insurance_expiry',
        documentLabel: 'Vehicle Insurance',
        titleBuilder: ({ urgency }) => `Insurance Renewal: ${vehicle.registrationNumber} ${urgency}`,
        messageBuilder: ({ urgency, formattedDate }) => {
          const insurerPart = vehicle.insuranceCompany ? ` (${vehicle.insuranceCompany})` : '';
          return `Insurance policy${insurerPart} for ${vehicleLabel} (${vehicle.registrationNumber}) ${urgency} on ${formattedDate}. Renew with your insurer to ensure continuous road coverage.`;
        },
      });

      // 2. Revenue License Expiry Check
      await processExpiryItem({
        vehicle,
        expiryDateRaw: vehicle.revenueLicenseExpiryDate,
        type: 'revenue_license_expiry',
        documentLabel: 'Revenue License',
        titleBuilder: ({ urgency }) => `Revenue License: ${vehicle.registrationNumber} ${urgency}`,
        messageBuilder: ({ urgency, formattedDate }) =>
          `Annual Motor Revenue License for ${vehicleLabel} (${vehicle.registrationNumber}) ${urgency} on ${formattedDate}. Please verify valid emission test and insurance certificates are ready for renewal.`,
      });

      // 3. Emission Test Expiry Check
      await processExpiryItem({
        vehicle,
        expiryDateRaw: vehicle.emissionTestExpiryDate,
        type: 'emission_test_expiry',
        documentLabel: 'Emission Test Certificate',
        titleBuilder: ({ urgency }) => `Emission Test (VET): ${vehicle.registrationNumber} ${urgency}`,
        messageBuilder: ({ urgency, formattedDate }) => {
          const centerPart = vehicle.emissionTestCompany ? ` (${vehicle.emissionTestCompany})` : '';
          return `Vehicle Emission Test certificate${centerPart} for ${vehicle.registrationNumber} ${urgency} on ${formattedDate}. A valid emission test certificate is required before revenue license renewal.`;
        },
      });
    }
  } catch (err) {
    console.error('Error auto-generating vehicle expiry notifications:', err.message);
  }
};

const ALLOWED_NOTIFICATION_FILTER_STATUSES = ['unread', 'read'];
const ALLOWED_NOTIFICATION_FILTER_PRIORITIES = ['low', 'medium', 'high'];
const ALLOWED_NOTIFICATION_FILTER_TYPES = [
  'service',
  'quotation',
  'invoice',
  'service_import',
  'transfer',
  'garage_verification',
  'account_status',
  'insurance_expiry',
  'revenue_license_expiry',
  'emission_test_expiry',
  'Service reminder',
  'Other message',
  'System notice',
];

// @desc    Get all notifications for current user with optional filtering
// @route   GET /api/notifications
// @access  Private (Owner/User tenant protected)
const getNotifications = async (req, res, next) => {
  try {
    // Automatically evaluate vehicle expiry dates and generate timely notifications
    if (req.user && req.user._id) {
      await checkAndGenerateExpiryNotifications(req.user._id);
    }

    const { status, priority, type, vehicleId, includeDismissed } = req.query || {};

    // Scope query strictly to authenticated user and exclude creator drafts from received inbox
    const query = {
      userId: req.user._id,
      deliveryStatus: { $ne: 'draft' },
    };

    // Validate optional includeDismissed flag
    if (includeDismissed !== undefined && includeDismissed !== '') {
      if (includeDismissed !== 'true' && includeDismissed !== 'false') {
        return res.status(400).json({
          success: false,
          message: 'Invalid includeDismissed filter. Must be "true" or "false".',
        });
      }
    }
    if (includeDismissed !== 'true') {
      query.isDismissed = false;
    }

    // Validate optional status filter strictly against schema enum
    if (status !== undefined && status !== '') {
      if (typeof status !== 'string' || !ALLOWED_NOTIFICATION_FILTER_STATUSES.includes(status)) {
        return res.status(400).json({
          success: false,
          message: `Invalid status filter. Must be one of: ${ALLOWED_NOTIFICATION_FILTER_STATUSES.join(', ')}.`,
        });
      }
      query.status = status;
    }

    // Validate optional priority filter strictly against schema enum
    if (priority !== undefined && priority !== '') {
      if (typeof priority !== 'string' || !ALLOWED_NOTIFICATION_FILTER_PRIORITIES.includes(priority)) {
        return res.status(400).json({
          success: false,
          message: `Invalid priority filter. Must be one of: ${ALLOWED_NOTIFICATION_FILTER_PRIORITIES.join(', ')}.`,
        });
      }
      query.priority = priority;
    }

    // Validate optional type filter strictly against supported notification types (no regex/object injection)
    if (type !== undefined && type !== '') {
      if (typeof type !== 'string' || !ALLOWED_NOTIFICATION_FILTER_TYPES.includes(type)) {
        return res.status(400).json({
          success: false,
          message: `Invalid type filter. Must be one of: ${ALLOWED_NOTIFICATION_FILTER_TYPES.join(', ')}.`,
        });
      }
      query.type = type;
    }

    // Optional vehicleId filter
    if (vehicleId !== undefined && vehicleId !== '') {
      if (typeof vehicleId !== 'string' || !mongoose.Types.ObjectId.isValid(vehicleId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid vehicle ID format.',
        });
      }
      query.vehicleId = vehicleId;
    }

    const notifications = await Notification.find(query).sort({
      createdAt: -1,
    });

    // Global unread count across ALL non-dismissed, non-draft notifications for current user
    const unreadCount = await Notification.countDocuments({
      userId: req.user._id,
      deliveryStatus: { $ne: 'draft' },
      status: 'unread',
      isDismissed: false,
    });

    return res.status(200).json({
      success: true,
      count: notifications.length,
      unreadCount,
      data: {
        notifications,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get single notification by ID
// @route   GET /api/notifications/:id
// @access  Private (Owner/User tenant protected)
const getNotificationById = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID format.',
      });
    }

    const notification = await Notification.findById(id);
    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found.',
      });
    }

    // Enforce ownership
    if (notification.userId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view this notification.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        notification,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Mark notification as read
// @route   PATCH /api/notifications/:id/read
// @access  Private (Owner/User tenant protected)
const markNotificationRead = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID format.',
      });
    }

    const notification = await Notification.findById(id);
    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found.',
      });
    }

    // Enforce ownership
    if (notification.userId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to modify this notification.',
      });
    }

    // Prevent draft records from being mutated through inbox read/unread/dismiss handlers
    if (notification.deliveryStatus === 'draft') {
      return res.status(400).json({
        success: false,
        message: 'Draft notifications cannot be marked as read.',
      });
    }

    notification.status = 'read';
    notification.readAt = new Date();
    await notification.save();

    return res.status(200).json({
      success: true,
      message: 'Notification marked as read.',
      data: {
        notification,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Mark all unread notifications as read for current user
// @route   PATCH /api/notifications/mark-all-read
// @access  Private (Tenant-scoped strictly to req.user._id)
const markAllNotificationsRead = async (req, res, next) => {
  try {
    const readAt = new Date();
    const result = await Notification.updateMany(
      {
        userId: req.user._id,
        deliveryStatus: { $ne: 'draft' },
        status: 'unread',
        isDismissed: false,
      },
      {
        $set: {
          status: 'read',
          readAt,
        },
      }
    );

    const modifiedCount =
      typeof result?.modifiedCount === 'number'
        ? result.modifiedCount
        : typeof result?.nModified === 'number'
          ? result.nModified
          : 0;

    return res.status(200).json({
      success: true,
      message:
        modifiedCount > 0
          ? `Marked ${modifiedCount} notification${modifiedCount === 1 ? '' : 's'} as read.`
          : 'All notifications are already read.',
      data: {
        modifiedCount,
        unreadCount: 0,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Mark notification as unread
// @route   PATCH /api/notifications/:id/unread
// @access  Private (Owner/User tenant protected)
const markNotificationUnread = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID format.',
      });
    }

    const notification = await Notification.findById(id);
    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found.',
      });
    }

    // Enforce ownership
    if (notification.userId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to modify this notification.',
      });
    }

    notification.status = 'unread';
    notification.readAt = null;
    await notification.save();

    return res.status(200).json({
      success: true,
      message: 'Notification marked as unread.',
      data: {
        notification,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Dismiss notification
// @route   PATCH /api/notifications/:id/dismiss
// @access  Private (Owner/User tenant protected)
const dismissNotification = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID format.',
      });
    }

    const notification = await Notification.findById(id);
    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found.',
      });
    }

    // Enforce ownership
    if (notification.userId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to modify this notification.',
      });
    }

    notification.isDismissed = true;
    await notification.save();

    return res.status(200).json({
      success: true,
      message: 'Notification dismissed.',
      data: {
        notification,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete manual notification (manual notifications only)
// @route   DELETE /api/notifications/:id
// @access  Private (Owner/User tenant protected)
const deleteNotification = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID format.',
      });
    }

    const notification = await Notification.findById(id);
    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found.',
      });
    }

    // Enforce ownership
    if (notification.userId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to delete this notification.',
      });
    }

    // Prevent direct deletion of system, service, or document generated notifications
    if (notification.source !== 'manual') {
      return res.status(403).json({
        success: false,
        message: 'Cannot delete automated system, service, or document notifications directly. You can dismiss them instead.',
      });
    }

    await Notification.findByIdAndDelete(id);

    return res.status(200).json({
      success: true,
      message: 'Notification deleted successfully.',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get count of unread, non-dismissed notifications for current user
// @route   GET /api/notifications/unread-count
// @access  Private (Owner/User tenant protected)
const getUnreadCount = async (req, res, next) => {
  try {
    const unreadCount = await Notification.countDocuments({
      userId: req.user._id,
      deliveryStatus: { $ne: 'draft' },
      status: 'unread',
      isDismissed: false,
    });

    return res.status(200).json({
      success: true,
      data: {
        unreadCount,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get current user's notification preferences (applies safe defaults for legacy users)
// @route   GET /api/notifications/settings
// @access  Private (Tenant-scoped strictly to req.user._id)
const getNotificationSettings = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id).select('notificationPreferences');
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        settings: resolveNotificationSettings(user.notificationPreferences),
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update current user's notification preferences
// @route   PATCH /api/notifications/settings
// @access  Private (Tenant-scoped strictly to req.user._id)
const updateNotificationSettings = async (req, res, next) => {
  try {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid settings payload.',
      });
    }

    const keys = Object.keys(body);
    if (keys.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Please provide at least one notification setting to update.',
      });
    }

    // Reject unknown fields (including userId, role, unsupported channels) and non-boolean values
    for (const key of keys) {
      if (!ALLOWED_NOTIFICATION_SETTING_KEYS.includes(key)) {
        return res.status(400).json({
          success: false,
          message: `Unsupported notification setting: "${key}".`,
        });
      }
      if (typeof body[key] !== 'boolean') {
        return res.status(400).json({
          success: false,
          message: `Notification setting "${key}" must be a boolean value.`,
        });
      }
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    const currentSettings = resolveNotificationSettings(user.notificationPreferences);
    const nextSettings = { ...currentSettings };
    for (const key of keys) {
      nextSettings[key] = body[key];
    }

    user.notificationPreferences = nextSettings;
    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Notification settings saved successfully.',
      data: {
        settings: resolveNotificationSettings(user.notificationPreferences),
      },
    });
  } catch (error) {
    next(error);
  }
};

// Whitelisted fields accepted for creating/updating a notification draft
const ALLOWED_DRAFT_FIELDS = [
  'vehicleId',
  'title',
  'message',
  'type',
  'priority',
  'reminderDate',
  'dueDate',
  'recipient',
  'channels',
  'scheduledTime',
  'recurrence',
];

const VALID_PRIORITIES = ['low', 'medium', 'high'];

const sanitizeDraftPayload = async (body, user) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errorStatus: 400, errorMessage: 'Please provide a valid draft payload.' };
  }

  for (const key of Object.keys(body)) {
    if (!ALLOWED_DRAFT_FIELDS.includes(key)) {
      return {
        errorStatus: 400,
        errorMessage: `Unsupported draft field: "${key}".`,
      };
    }
  }

  const parsed = {};

  if (body.title !== undefined) {
    if (typeof body.title !== 'string') {
      return { errorStatus: 400, errorMessage: 'Draft title must be a string.' };
    }
    parsed.title = body.title.trim().slice(0, 200);
  }

  if (body.message !== undefined) {
    if (typeof body.message !== 'string') {
      return { errorStatus: 400, errorMessage: 'Draft message must be a string.' };
    }
    parsed.message = body.message.trim().slice(0, 2000);
  }

  if (body.type !== undefined) {
    if (typeof body.type !== 'string') {
      return { errorStatus: 400, errorMessage: 'Draft type must be a string.' };
    }
    parsed.type = body.type.trim().slice(0, 100);
  }

  if (body.priority !== undefined) {
    if (typeof body.priority !== 'string' || !VALID_PRIORITIES.includes(body.priority)) {
      return {
        errorStatus: 400,
        errorMessage: `Draft priority must be one of: ${VALID_PRIORITIES.join(', ')}.`,
      };
    }
    parsed.priority = body.priority;
  }

  if (body.vehicleId !== undefined) {
    if (body.vehicleId === null || body.vehicleId === '') {
      parsed.vehicleId = null;
    } else {
      if (!mongoose.Types.ObjectId.isValid(body.vehicleId)) {
        return { errorStatus: 400, errorMessage: 'Invalid vehicle ID format.' };
      }
      const vehicle = await Vehicle.findById(body.vehicleId);
      if (!vehicle) {
        return { errorStatus: 404, errorMessage: 'Associated vehicle not found.' };
      }
      if (user.role === 'owner' && String(vehicle.ownerId) !== String(user._id)) {
        return {
          errorStatus: 403,
          errorMessage: 'Access denied. You can only associate drafts with vehicles you own.',
        };
      }
      parsed.vehicleId = vehicle._id;
    }
  }

  for (const dateField of ['reminderDate', 'dueDate']) {
    if (body[dateField] !== undefined) {
      if (body[dateField] === null || body[dateField] === '') {
        parsed[dateField] = null;
      } else {
        const d = new Date(body[dateField]);
        if (isNaN(d.getTime())) {
          return { errorStatus: 400, errorMessage: `Invalid ${dateField} date format.` };
        }
        parsed[dateField] = d;
      }
    }
  }

  const draftMetadata = {};
  let hasMetadata = false;
  for (const metaField of ['recipient', 'channels', 'scheduledTime', 'recurrence']) {
    if (body[metaField] !== undefined) {
      if (typeof body[metaField] !== 'string') {
        return { errorStatus: 400, errorMessage: `Draft ${metaField} must be a string.` };
      }
      draftMetadata[metaField] = body[metaField].trim().slice(0, 120);
      hasMetadata = true;
    }
  }
  if (hasMetadata) {
    parsed.draftMetadata = draftMetadata;
  }

  return { parsed };
};

// @desc    Save a new notification draft (creator-scoped, never dispatched)
// @route   POST /api/notifications/drafts
// @access  Private
const createNotificationDraft = async (req, res, next) => {
  try {
    const { parsed, errorStatus, errorMessage } = await sanitizeDraftPayload(req.body, req.user);
    if (errorStatus) {
      return res.status(errorStatus).json({ success: false, message: errorMessage });
    }

    const hasContent = Boolean(parsed.title || parsed.message || parsed.type);
    if (!hasContent) {
      return res.status(400).json({
        success: false,
        message: 'Please provide at least a title, message, or type to save a draft.',
      });
    }

    const draft = await Notification.create({
      userId: req.user._id,
      createdBy: req.user._id,
      deliveryStatus: 'draft',
      vehicleId: parsed.vehicleId ?? null,
      title: parsed.title ?? '',
      message: parsed.message ?? '',
      type: parsed.type || 'Service reminder',
      priority: parsed.priority || 'medium',
      status: 'read',
      source: 'manual',
      reminderDate: parsed.reminderDate ?? null,
      dueDate: parsed.dueDate ?? null,
      draftMetadata: parsed.draftMetadata || {},
      isDismissed: false,
      readAt: null,
    });

    return res.status(201).json({
      success: true,
      message: 'Notification draft saved successfully.',
      data: {
        draft,
      },
    });
  } catch (error) {
    if (error.name === 'ValidationError') {
      const messages = Object.values(error.errors).map((val) => val.message);
      return res.status(400).json({ success: false, message: messages.join(', ') });
    }
    next(error);
  }
};

// @desc    List notification drafts created by current authenticated user
// @route   GET /api/notifications/drafts
// @access  Private (Creator-scoped strictly to req.user._id)
const getNotificationDrafts = async (req, res, next) => {
  try {
    const drafts = await Notification.find({
      createdBy: req.user._id,
      deliveryStatus: 'draft',
    }).sort({ updatedAt: -1, createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: drafts.length,
      data: {
        drafts,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get a single notification draft by ID (creator-only)
// @route   GET /api/notifications/drafts/:id
// @access  Private
const getNotificationDraftById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid draft ID format.',
      });
    }

    const draft = await Notification.findById(id);
    if (!draft || draft.deliveryStatus !== 'draft') {
      return res.status(404).json({
        success: false,
        message: 'Notification draft not found.',
      });
    }

    if (!draft.createdBy || String(draft.createdBy) !== String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view this draft.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        draft,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update an existing notification draft (creator-only, drafts only)
// @route   PATCH /api/notifications/drafts/:id
// @access  Private
const updateNotificationDraft = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid draft ID format.',
      });
    }

    const draft = await Notification.findById(id);
    if (!draft || draft.deliveryStatus !== 'draft') {
      return res.status(404).json({
        success: false,
        message: 'Notification draft not found.',
      });
    }

    if (!draft.createdBy || String(draft.createdBy) !== String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to edit this draft.',
      });
    }

    const { parsed, errorStatus, errorMessage } = await sanitizeDraftPayload(req.body, req.user);
    if (errorStatus) {
      return res.status(errorStatus).json({ success: false, message: errorMessage });
    }

    if (Object.keys(parsed).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Please provide at least one draft field to update.',
      });
    }

    for (const [key, value] of Object.entries(parsed)) {
      if (key === 'draftMetadata') {
        draft.draftMetadata = {
          ...(draft.draftMetadata && typeof draft.draftMetadata === 'object'
            ? draft.draftMetadata
            : {}),
          ...value,
        };
      } else {
        draft[key] = value;
      }
    }

    await draft.save();

    return res.status(200).json({
      success: true,
      message: 'Notification draft updated successfully.',
      data: {
        draft,
      },
    });
  } catch (error) {
    if (error.name === 'ValidationError') {
      const messages = Object.values(error.errors).map((val) => val.message);
      return res.status(400).json({ success: false, message: messages.join(', ') });
    }
    next(error);
  }
};

// @desc    Delete a notification draft (creator-only, drafts only)
// @route   DELETE /api/notifications/drafts/:id
// @access  Private
const deleteNotificationDraft = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid draft ID format.',
      });
    }

    const draft = await Notification.findById(id);
    if (!draft || draft.deliveryStatus !== 'draft') {
      return res.status(404).json({
        success: false,
        message: 'Notification draft not found.',
      });
    }

    if (!draft.createdBy || String(draft.createdBy) !== String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to delete this draft.',
      });
    }

    await Notification.findByIdAndDelete(id);

    return res.status(200).json({
      success: true,
      message: 'Notification draft deleted successfully.',
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  DEFAULT_NOTIFICATION_SETTINGS,
  ALLOWED_NOTIFICATION_SETTING_KEYS,
  ALLOWED_DRAFT_FIELDS,
  ALLOWED_NOTIFICATION_FILTER_STATUSES,
  ALLOWED_NOTIFICATION_FILTER_PRIORITIES,
  ALLOWED_NOTIFICATION_FILTER_TYPES,
  resolveNotificationSettings,
  shouldCreateNotification,
  checkAndGenerateExpiryNotifications,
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
};
