const mongoose = require('mongoose');
const TransferRequest = require('../models/TransferRequest');
const Vehicle = require('../models/Vehicle');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const ShareLink = require('../models/ShareLink');
const VehicleDocument = require('../models/VehicleDocument');
const Expense = require('../models/Expense');
const {
  createUserNotification,
  shouldSendEmailNotification,
  dispatchEmailSafely,
  resolveRecipientUser,
} = require('../services/notificationService');
const {
  sendTransferRequestEmail,
  sendTransferStatusEmail,
} = require('../services/emailService');

// Helper to verify if user is the intended recipient of a transfer request
const isRecipient = (transfer, user) => {
  if (transfer.toOwnerId) {
    const toId = transfer.toOwnerId._id ? transfer.toOwnerId._id.toString() : transfer.toOwnerId.toString();
    if (toId === user._id.toString()) {
      return true;
    }
  }
  if (transfer.recipientEmail && transfer.recipientEmail.toLowerCase() === user.email.toLowerCase()) {
    return true;
  }
  return false;
};

// Helper to verify if user is the original sender/initiator
const isSender = (transfer, user) => {
  if (!transfer.fromOwnerId) return false;
  const fromId = transfer.fromOwnerId._id ? transfer.fromOwnerId._id.toString() : transfer.fromOwnerId.toString();
  return fromId === user._id.toString();
};

// @desc    Initiate a new vehicle ownership transfer request
// @route   POST /api/transfers or POST /api/vehicles/:vehicleId/transfers
// @access  Private (Vehicle Owner only)
const createTransferRequest = async (req, res, next) => {
  try {
    // Authenticated owner authorization
    if (req.user.role !== 'owner') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only registered vehicle owners can initiate vehicle transfers.',
      });
    }

    const targetVehicleId = req.params.vehicleId || req.body.vehicleId;
    if (!targetVehicleId) {
      return res.status(400).json({
        success: false,
        message: 'Vehicle ID is required.',
      });
    }

    if (!mongoose.Types.ObjectId.isValid(targetVehicleId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    const vehicle = await Vehicle.findById(targetVehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle not found.',
      });
    }

    // Ownership check: must currently own the vehicle
    if (vehicle.ownerId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You can only initiate transfers for vehicles you currently own.',
      });
    }

    const {
      recipientEmail,
      recipientName,
      transferReason,
      message,
      notes,
    } = req.body;

    if (!recipientEmail || typeof recipientEmail !== 'string' || !recipientEmail.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Recipient email address is required.',
      });
    }

    const normalizedRecipientEmail = recipientEmail.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(normalizedRecipientEmail)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid recipient email address.',
      });
    }

    // Prevent transferring vehicle to current owner
    if (normalizedRecipientEmail === req.user.email.toLowerCase()) {
      return res.status(400).json({
        success: false,
        message: 'Cannot transfer vehicle ownership to yourself.',
      });
    }

    // Prevent duplicate active pending transfer for same vehicle
    const activePending = await TransferRequest.findOne({
      vehicleId: vehicle._id,
      status: 'pending',
    });

    if (activePending) {
      return res.status(409).json({
        success: false,
        message: 'An active pending transfer request already exists for this vehicle. Please cancel or resolve it before initiating a new one.',
      });
    }

    // Check if recipient user account already exists in AutoCare 360 and enforce owner-only active recipient policy
    const recipientUser = await User.findOne({ email: normalizedRecipientEmail });
    if (recipientUser) {
      if (recipientUser.role !== 'owner') {
        return res.status(400).json({
          success: false,
          message: 'Vehicle ownership can only be transferred to a vehicle owner account.',
        });
      }
      if (recipientUser.status !== 'active') {
        return res.status(400).json({
          success: false,
          message: 'Recipient account is not active and cannot receive a vehicle transfer.',
        });
      }
    }
    const toOwnerId = recipientUser ? recipientUser._id : null;

    // Do NOT leak DB recipientUser.fullName before transfer acceptance; keep only sender-provided label
    const transferRequest = await TransferRequest.create({
      vehicleId: vehicle._id,
      fromOwnerId: req.user._id,
      toOwnerId,
      recipientEmail: normalizedRecipientEmail,
      recipientName: recipientName ? recipientName.trim() : '',
      transferReason: transferReason ? transferReason.trim() : '',
      message: message ? message.trim() : '',
      notes: notes ? notes.trim() : '',
      status: 'pending',
      requestedAt: new Date(),
    });

    // Audit Trail logging (BRULE-04)
    await AuditLog.create({
      action: 'TRANSFER_INITIATED',
      vehicleId: vehicle._id,
      actorId: req.user._id,
      actorRole: req.user.role,
      actorName: req.user.fullName,
      recipientInfo: normalizedRecipientEmail,
      status: 'success',
      details: {
        transferId: transferRequest._id,
        recipientEmail: normalizedRecipientEmail,
        recipientName: transferRequest.recipientName,
      },
    });

    // Notify intended recipient (in-app if registered + email) without exposing excess PII
    try {
      const senderName = req.user.fullName || req.user.displayName || 'Vehicle Owner';
      const vehicleMakeModel = [vehicle.manufacturer, vehicle.model].filter(Boolean).join(' ');
      const vehicleLabel = `${vehicleMakeModel || 'Vehicle'} (${vehicle.registrationNumber || ''})`.trim();

      if (toOwnerId) {
        await createUserNotification({
          userId: toOwnerId,
          userDoc: recipientUser,
          vehicleId: vehicle._id,
          title: 'Incoming Vehicle Transfer Request',
          message: `${senderName} has initiated an ownership transfer for ${vehicleLabel}. Review and respond in Ownership Transfers.`,
          type: 'transfer',
          priority: 'high',
          source: 'system',
          relatedEntity: { kind: 'transfer', id: transferRequest._id },
          preferenceCategory: 'inAppNotifications',
        });
      }

      const allowTransferEmail = await shouldSendEmailNotification(
        toOwnerId,
        'transferEmails',
        recipientUser
      );
      if (allowTransferEmail) {
        await dispatchEmailSafely(
          () =>
            sendTransferRequestEmail({
              to: normalizedRecipientEmail,
              recipientName: transferRequest.recipientName || '',
              senderName,
              vehicleReg: vehicle.registrationNumber || '',
              vehicleMakeModel,
              transferReason: transferRequest.transferReason || '',
              message: transferRequest.message || '',
            }),
          'TransferRequested'
        );
      }
    } catch (notifErr) {
      console.warn('[Transfer Request Notification]:', notifErr.message);
    }

    return res.status(201).json({
      success: true,
      message: 'Vehicle transfer request initiated successfully.',
      data: {
        transferRequest,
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

const maskTransferEmail = (email) => {
  if (!email || typeof email !== 'string') return '';
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
};

const sanitizeTransferForPrivacy = (transferDoc, viewerUser) => {
  const obj = typeof transferDoc?.toObject === 'function' ? transferDoc.toObject() : { ...transferDoc };
  if (obj.status === 'accepted') {
    return obj;
  }

  // Before transfer acceptance: never expose recipient phone or full profile details
  if (obj.toOwnerId && typeof obj.toOwnerId === 'object') {
    const isViewerRecipient =
      viewerUser &&
      ((obj.toOwnerId._id && String(obj.toOwnerId._id) === String(viewerUser._id)) ||
        (obj.recipientEmail &&
          viewerUser.email &&
          obj.recipientEmail.toLowerCase() === viewerUser.email.toLowerCase()));

    obj.toOwnerId = {
      _id: obj.toOwnerId._id,
      ...(obj.toOwnerId.email
        ? { email: isViewerRecipient ? obj.toOwnerId.email : maskTransferEmail(obj.toOwnerId.email) }
        : {}),
      ...(isViewerRecipient && obj.toOwnerId.fullName ? { fullName: obj.toOwnerId.fullName } : {}),
    };
  }

  if (obj.fromOwnerId && typeof obj.fromOwnerId === 'object') {
    const { phone: _omitSenderPhone, ...safeSender } = obj.fromOwnerId;
    obj.fromOwnerId = safeSender;
  }

  return obj;
};

// @desc    Get all outgoing transfer requests initiated by current user
// @route   GET /api/transfers/outgoing
// @access  Private (Owner only)
const getOutgoingTransfers = async (req, res, next) => {
  try {
    const transfers = await TransferRequest.find({
      fromOwnerId: req.user._id,
    })
      .populate('vehicleId', 'registrationNumber manufacturer model manufacturingYear imageUrl status currentMileage')
      .populate('toOwnerId', 'fullName email phone')
      .sort({ createdAt: -1 });

    const sanitizedTransfers = transfers.map((t) => sanitizeTransferForPrivacy(t, req.user));

    return res.status(200).json({
      success: true,
      count: sanitizedTransfers.length,
      data: {
        transfers: sanitizedTransfers,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get all incoming transfer requests addressed to current user
// @route   GET /api/transfers/incoming
// @access  Private (Authenticated User)
const getIncomingTransfers = async (req, res, next) => {
  try {
    const userEmail = req.user.email.toLowerCase();

    const transfers = await TransferRequest.find({
      $or: [
        { toOwnerId: req.user._id },
        { recipientEmail: userEmail },
      ],
    })
      .populate('vehicleId', 'registrationNumber manufacturer model manufacturingYear imageUrl status currentMileage')
      .populate('fromOwnerId', 'fullName email phone')
      .sort({ createdAt: -1 });

    const sanitizedTransfers = transfers.map((t) => sanitizeTransferForPrivacy(t, req.user));

    return res.status(200).json({
      success: true,
      count: sanitizedTransfers.length,
      data: {
        transfers: sanitizedTransfers,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get single transfer request by ID
// @route   GET /api/transfers/:id
// @access  Private (Sender or Recipient only)
const getTransferById = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transfer request ID format.',
      });
    }

    const transfer = await TransferRequest.findById(id)
      .populate('vehicleId', 'registrationNumber manufacturer model manufacturingYear imageUrl status currentMileage')
      .populate('fromOwnerId', 'fullName email phone')
      .populate('toOwnerId', 'fullName email phone');

    if (!transfer) {
      return res.status(404).json({
        success: false,
        message: 'Transfer request not found.',
      });
    }

    // Authorization: only sender or intended recipient
    if (!isSender(transfer, req.user) && !isRecipient(transfer, req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view this transfer request.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        transferRequest: sanitizeTransferForPrivacy(transfer, req.user),
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Accept transfer request and finalize vehicle ownership transfer
// @route   PATCH /api/transfers/:id/accept
// @access  Private (Intended Recipient only)
const acceptTransferRequest = async (req, res, next) => {
  let session = null;
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transfer request ID format.',
      });
    }

    const transfer = await TransferRequest.findById(id);
    if (!transfer) {
      return res.status(404).json({
        success: false,
        message: 'Transfer request not found.',
      });
    }

    // Recipient must be an active vehicle owner account (cannot transfer to garage/admin/inactive accounts)
    if (req.user.role !== 'owner') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only registered vehicle owner accounts can accept vehicle ownership transfers.',
      });
    }

    if (req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Your account must be active to accept a vehicle transfer.',
      });
    }

    // Only intended recipient can accept
    if (!isRecipient(transfer, req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only the intended recipient can accept this transfer request.',
      });
    }

    // Must be pending
    if (transfer.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: `Cannot accept transfer request with status "${transfer.status}". Only pending requests can be accepted.`,
      });
    }

    const vehicle = await Vehicle.findById(transfer.vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle not found.',
      });
    }

    // Vehicle must still belong to fromOwnerId
    if (vehicle.ownerId.toString() !== transfer.fromOwnerId.toString()) {
      return res.status(400).json({
        success: false,
        message: 'Transfer cannot be completed. The vehicle is no longer owned by the transfer initiator.',
      });
    }

    const now = new Date();

    const applyTransferMutations = async (sessionOpt) => {
      vehicle.ownerId = req.user._id;
      await vehicle.save(sessionOpt);

      transfer.status = 'completed';
      transfer.toOwnerId = req.user._id;
      transfer.respondedAt = now;
      transfer.completedAt = now;
      await transfer.save(sessionOpt);

      // Revoke all active ShareLinks created by previous owner for the transferred vehicle
      await ShareLink.updateMany(
        { vehicleId: vehicle._id, status: 'active' },
        { $set: { status: 'revoked', revokedAt: now } },
        sessionOpt
      );

      // Sync denormalized ownerId on VehicleDocument and Expense records for this vehicle only
      // (Preserves all Garage ownership/garageId fields untouched)
      await VehicleDocument.updateMany(
        { vehicleId: vehicle._id },
        { $set: { ownerId: req.user._id } },
        sessionOpt
      );

      await Expense.updateMany(
        { vehicleId: vehicle._id },
        { $set: { ownerId: req.user._id } },
        sessionOpt
      );
    };

    // Attempt transactional consistency using Mongoose session if supported
    try {
      session = await mongoose.startSession();
      session.startTransaction();

      await applyTransferMutations({ session });

      await session.commitTransaction();
    } catch (txError) {
      if (session) {
        await session.abortTransaction();
      }
      // If transaction failed due to replica set requirement missing, fall back to safe sequential update
      if (txError.message && txError.message.includes('Transactions are not supported')) {
        await applyTransferMutations({});
      } else {
        throw txError;
      }
    } finally {
      if (session) {
        session.endSession();
      }
    }

    // Audit Trail logging (BRULE-04, BRULE-05)
    await AuditLog.create({
      action: 'TRANSFER_COMPLETED',
      vehicleId: vehicle._id,
      actorId: req.user._id,
      actorRole: req.user.role,
      actorName: req.user.fullName,
      status: 'success',
      details: {
        transferId: transfer._id,
        newOwnerId: req.user._id,
        newOwnerEmail: req.user.email,
        registrationNumber: vehicle.registrationNumber,
      },
    });

    // Notify original sender that transfer was accepted & completed
    try {
      const senderUser = await resolveRecipientUser(transfer.fromOwnerId);
      const actorName = req.user.fullName || req.user.displayName || 'New Owner';
      const vehicleMakeModel = [vehicle.manufacturer, vehicle.model].filter(Boolean).join(' ');
      const vehicleLabel = `${vehicleMakeModel || 'Vehicle'} (${vehicle.registrationNumber || ''})`.trim();

      await createUserNotification({
        userId: transfer.fromOwnerId,
        userDoc: senderUser,
        vehicleId: vehicle._id,
        title: 'Vehicle Transfer Accepted',
        message: `${actorName} accepted your ownership transfer request for ${vehicleLabel}. Ownership has been transferred and active share links were revoked.`,
        type: 'transfer',
        priority: 'high',
        source: 'system',
        relatedEntity: { kind: 'transfer', id: transfer._id },
        preferenceCategory: 'inAppNotifications',
      });

      if (senderUser?.email) {
        const allowTransferEmail = await shouldSendEmailNotification(
          transfer.fromOwnerId,
          'transferEmails',
          senderUser
        );
        if (allowTransferEmail) {
          await dispatchEmailSafely(
            () =>
              sendTransferStatusEmail({
                to: senderUser.email,
                recipientName: senderUser.fullName || senderUser.displayName || '',
                actorName,
                vehicleReg: vehicle.registrationNumber || '',
                vehicleMakeModel,
                status: 'completed',
              }),
            'TransferAccepted'
          );
        }
      }
    } catch (notifErr) {
      console.warn('[Transfer Accepted Notification]:', notifErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Vehicle transfer accepted and ownership transferred successfully.',
      data: {
        transferRequest: transfer,
        vehicle,
      },
    });
  } catch (error) {
    if (session) {
      try {
        session.endSession();
      } catch {
        // Ignore session cleanup error
      }
    }
    next(error);
  }
};

// @desc    Reject transfer request
// @route   PATCH /api/transfers/:id/reject
// @access  Private (Intended Recipient only)
const rejectTransferRequest = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transfer request ID format.',
      });
    }

    const transfer = await TransferRequest.findById(id);
    if (!transfer) {
      return res.status(404).json({
        success: false,
        message: 'Transfer request not found.',
      });
    }

    // Only intended recipient can reject
    if (!isRecipient(transfer, req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only the intended recipient can reject this transfer request.',
      });
    }

    // Must be pending
    if (transfer.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: `Cannot reject transfer request with status "${transfer.status}". Only pending requests can be rejected.`,
      });
    }

    transfer.status = 'rejected';
    transfer.respondedAt = new Date();
    if (!transfer.toOwnerId) {
      transfer.toOwnerId = req.user._id;
    }
    if (req.body.notes) {
      transfer.notes = req.body.notes.trim();
    }

    await transfer.save();

    // Notify original sender that transfer was rejected
    try {
      const [senderUser, vehicle] = await Promise.all([
        resolveRecipientUser(transfer.fromOwnerId),
        transfer.vehicleId && typeof Vehicle.findById === 'function'
          ? Vehicle.findById(transfer.vehicleId).catch(() => null)
          : Promise.resolve(null),
      ]);
      const actorName = req.user.fullName || req.user.displayName || 'Recipient';
      const vehicleMakeModel = [vehicle?.manufacturer, vehicle?.model].filter(Boolean).join(' ');
      const vehicleLabel = vehicle
        ? `${vehicleMakeModel || 'Vehicle'} (${vehicle.registrationNumber || ''})`.trim()
        : 'your vehicle';

      await createUserNotification({
        userId: transfer.fromOwnerId,
        userDoc: senderUser,
        vehicleId: transfer.vehicleId || null,
        title: 'Vehicle Transfer Declined',
        message: `${actorName} declined the ownership transfer request for ${vehicleLabel}. You remain the registered owner.`,
        type: 'transfer',
        priority: 'medium',
        source: 'system',
        relatedEntity: { kind: 'transfer', id: transfer._id },
        preferenceCategory: 'inAppNotifications',
      });

      if (senderUser?.email) {
        const allowTransferEmail = await shouldSendEmailNotification(
          transfer.fromOwnerId,
          'transferEmails',
          senderUser
        );
        if (allowTransferEmail) {
          await dispatchEmailSafely(
            () =>
              sendTransferStatusEmail({
                to: senderUser.email,
                recipientName: senderUser.fullName || senderUser.displayName || '',
                actorName,
                vehicleReg: vehicle?.registrationNumber || '',
                vehicleMakeModel,
                status: 'rejected',
                notes: transfer.notes || '',
              }),
            'TransferRejected'
          );
        }
      }
    } catch (notifErr) {
      console.warn('[Transfer Rejected Notification]:', notifErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Vehicle transfer request rejected.',
      data: {
        transferRequest: transfer,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Cancel transfer request
// @route   PATCH /api/transfers/:id/cancel
// @access  Private (Original Sender only)
const cancelTransferRequest = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transfer request ID format.',
      });
    }

    const transfer = await TransferRequest.findById(id);
    if (!transfer) {
      return res.status(404).json({
        success: false,
        message: 'Transfer request not found.',
      });
    }

    // Only original sender can cancel
    if (!isSender(transfer, req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only the transfer initiator can cancel this request.',
      });
    }

    // Must be pending
    if (transfer.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: `Cannot cancel transfer request with status "${transfer.status}". Only pending requests can be cancelled.`,
      });
    }

    transfer.status = 'cancelled';
    transfer.respondedAt = new Date();
    await transfer.save();

    // Notify intended recipient that transfer was cancelled
    try {
      const [recipientUser, vehicle] = await Promise.all([
        transfer.toOwnerId ? resolveRecipientUser(transfer.toOwnerId) : Promise.resolve(null),
        transfer.vehicleId && typeof Vehicle.findById === 'function'
          ? Vehicle.findById(transfer.vehicleId).catch(() => null)
          : Promise.resolve(null),
      ]);
      const actorName = req.user.fullName || req.user.displayName || 'Vehicle Owner';
      const vehicleMakeModel = [vehicle?.manufacturer, vehicle?.model].filter(Boolean).join(' ');
      const vehicleLabel = vehicle
        ? `${vehicleMakeModel || 'Vehicle'} (${vehicle.registrationNumber || ''})`.trim()
        : 'a vehicle';

      if (transfer.toOwnerId) {
        await createUserNotification({
          userId: transfer.toOwnerId,
          userDoc: recipientUser,
          vehicleId: transfer.vehicleId || null,
          title: 'Vehicle Transfer Cancelled',
          message: `${actorName} cancelled the pending ownership transfer request for ${vehicleLabel}.`,
          type: 'transfer',
          priority: 'medium',
          source: 'system',
          relatedEntity: { kind: 'transfer', id: transfer._id },
          preferenceCategory: 'inAppNotifications',
        });
      }

      const targetEmail = recipientUser?.email || transfer.recipientEmail;
      if (targetEmail) {
        const allowTransferEmail = await shouldSendEmailNotification(
          transfer.toOwnerId,
          'transferEmails',
          recipientUser
        );
        if (allowTransferEmail) {
          await dispatchEmailSafely(
            () =>
              sendTransferStatusEmail({
                to: targetEmail,
                recipientName: transfer.recipientName || '',
                actorName,
                vehicleReg: vehicle?.registrationNumber || '',
                vehicleMakeModel,
                status: 'cancelled',
              }),
            'TransferCancelled'
          );
        }
      }
    } catch (notifErr) {
      console.warn('[Transfer Cancelled Notification]:', notifErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Vehicle transfer request cancelled.',
      data: {
        transferRequest: transfer,
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createTransferRequest,
  getOutgoingTransfers,
  getIncomingTransfers,
  getTransferById,
  acceptTransferRequest,
  rejectTransferRequest,
  cancelTransferRequest,
};
