const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const ServiceRecord = require('../models/ServiceRecord');
const Vehicle = require('../models/Vehicle');
const VehicleDocument = require('../models/VehicleDocument');
const AuditLog = require('../models/AuditLog');
const Expense = require('../models/Expense');
const Notification = require('../models/Notification');
const GarageInvoice = require('../models/GarageInvoice');
const {
  createUserNotification,
  shouldSendEmailNotification,
  dispatchEmailSafely,
  resolveRecipientUser,
} = require('../services/notificationService');
const { sendServiceNotificationEmail } = require('../services/emailService');
const { documentUploadDir } = require('../middlewares/documentUpload');
const {
  ALLOWED_DOCUMENT_EXTENSIONS,
  resolveSafeStoredFilePath,
} = require('../utils/uploadSecurity');
const { buildVehicleIdentifierQuery } = require('../utils/vehicleIdentifier');

const SERVICE_FILE_URL_PREFIX = '/api/documents/files/';

/**
 * Validates that a client-supplied service attachment URL (invoiceUrl / serviceImages item)
 * points strictly to a verified server-generated file inside uploads/documents uploaded by
 * the current authenticated user (or already bound to the same record on PATCH).
 * Prevents linking arbitrary private filenames belonging to other users/vehicles.
 */
const validateServiceAttachmentUrl = async (rawUrl, user, existingAllowedUrls = []) => {
  if (rawUrl === undefined || rawUrl === null) {
    return { valid: true, url: '', filename: '', filePath: '', existing: false };
  }

  const trimmed = String(rawUrl).trim();
  if (!trimmed) {
    return { valid: true, url: '', filename: '', filePath: '', existing: false };
  }

  // Allow keeping an existing attachment URL unchanged during PATCH metadata updates
  if (Array.isArray(existingAllowedUrls) && existingAllowedUrls.includes(trimmed)) {
    return { valid: true, url: trimmed, filename: path.basename(trimmed), filePath: '', existing: true };
  }

  // Reject absolute external URLs, raw filesystem paths, query strings, or non-service routes
  if (!trimmed.startsWith(SERVICE_FILE_URL_PREFIX) || trimmed.includes('?') || trimmed.includes('#')) {
    return {
      valid: false,
      status: 400,
      message: 'Invalid service attachment reference. Files must be uploaded via the authorized service upload endpoint.',
    };
  }

  const candidateFilename = trimmed.slice(SERVICE_FILE_URL_PREFIX.length);
  const resolved = resolveSafeStoredFilePath(
    documentUploadDir,
    candidateFilename,
    ALLOWED_DOCUMENT_EXTENSIONS
  );

  if (!resolved.valid) {
    return {
      valid: false,
      status: 400,
      message: 'Invalid or unavailable service attachment file reference.',
    };
  }

  // Enforce uploader binding: filename must have been issued for this authenticated user via /api/services/upload
  if (user.role !== 'admin') {
    const uploaderTag = String(user._id || '').replace(/[^a-f0-9]/gi, '');
    const expectedPrefix = `srv-${uploaderTag}-`;
    if (!uploaderTag || !resolved.safeFilename.startsWith(expectedPrefix)) {
      return {
        valid: false,
        status: 403,
        message: 'Access denied. You cannot link private files that were not uploaded by your account.',
      };
    }

    // Defense in depth: ensure no existing VehicleDocument from another uploader owns this file
    const existingDoc = await VehicleDocument.findOne({ fileName: resolved.safeFilename });
    if (
      existingDoc &&
      existingDoc.uploadedBy &&
      String(existingDoc.uploadedBy) !== String(user._id)
    ) {
      return {
        valid: false,
        status: 403,
        message: 'Access denied. Referenced file belongs to another record.',
      };
    }
  }

  return {
    valid: true,
    url: `${SERVICE_FILE_URL_PREFIX}${resolved.safeFilename}`,
    filename: resolved.safeFilename,
    filePath: resolved.filePath,
    existing: false,
  };
};

// @desc    Create a new service record
// @route   POST /api/services or POST /api/vehicles/:vehicleId/services
// @access  Private (Owner or Garage)
const createServiceRecord = async (req, res, next) => {
  try {
    let targetVehicleId = req.params.vehicleId || req.body.vehicleId;

    if (!targetVehicleId && (req.body.registrationNumber || req.body.regNumber)) {
      const reg = String(req.body.registrationNumber || req.body.regNumber).trim();
      const idQuery = buildVehicleIdentifierQuery(reg, { includeVin: true });
      if (idQuery.valid && idQuery.filter) {
        const foundVeh = await Vehicle.findOne(idQuery.filter);
        if (foundVeh) {
          targetVehicleId = foundVeh._id;
        }
      }
    }

    if (!targetVehicleId) {
      return res.status(400).json({
        success: false,
        message: 'Vehicle ID or registered Registration Number is required.',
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

    const isOwner = req.user.role === 'owner';
    const isGarage = req.user.role === 'garage';

    // Owner authorization: owners can only log records for their own vehicles
    if (isOwner && vehicle.ownerId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You can only log service records for vehicles you own.',
      });
    }

    const {
      serviceDate,
      mileage,
      serviceType,
      workPerformed,
      description,
      category,
      partsReplaced,
      labourCost,
      partsCost,
      totalCost,
      invoiceUrl,
      serviceImages,
      garageName,
      technicianName,
      notes,
    } = req.body;

    const effectiveWork = String(workPerformed || description || '').trim();
    const effectiveType = String(serviceType || category || '').trim();
    const effectiveMileage = mileage !== undefined && mileage !== null ? mileage : req.body.mileageAtService;

    // Required fields validation
    if (!serviceDate || effectiveMileage === undefined || effectiveMileage === null || !effectiveType || !effectiveWork) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields: serviceDate, mileage, serviceType, and description/workPerformed.',
      });
    }

    const parsedMileage = Number(effectiveMileage);
    if (isNaN(parsedMileage) || parsedMileage < 0) {
      return res.status(400).json({
        success: false,
        message: 'Mileage must be a non-negative number.',
      });
    }

    const parsedDate = new Date(serviceDate);
    if (isNaN(parsedDate.getTime())) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid service date.',
      });
    }

    // Future date validation
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    if (parsedDate > endOfToday) {
      return res.status(400).json({
        success: false,
        message: 'Service date cannot be in the future.',
      });
    }

    // Cost calculations & non-negative bounds validation
    const parsedLabour = labourCost !== undefined && labourCost !== '' ? Number(labourCost) : 0;
    const parsedParts = partsCost !== undefined && partsCost !== '' ? Number(partsCost) : 0;
    let parsedTotal = totalCost !== undefined && totalCost !== '' ? Number(totalCost) : 0;

    if (isNaN(parsedLabour) || parsedLabour < 0 || isNaN(parsedParts) || parsedParts < 0 || isNaN(parsedTotal) || parsedTotal < 0) {
      return res.status(400).json({
        success: false,
        message: 'Cost amounts (labourCost, partsCost, totalCost) cannot be negative.',
      });
    }

    // Auto-compute totalCost if not explicitly provided
    if (parsedTotal === 0 && (parsedLabour > 0 || parsedParts > 0)) {
      parsedTotal = parsedLabour + parsedParts;
    }

    // Determine security classification by user role
    let recordSource;
    let verificationStatus;
    let assignedGarageId = null;
    let resolvedGarageName = '';
    let resolvedTechnician = '';

    if (isOwner) {
      // Owners can ONLY create self-reported records per platform rules
      recordSource = 'self_reported';
      verificationStatus = 'self_reported';
      resolvedGarageName = garageName ? String(garageName).trim() : 'Self-Reported by Owner';
      resolvedTechnician = technicianName ? String(technicianName).trim() : req.user.fullName;
    } else if (isGarage) {
      // BRULE-01: Only verified garages can update and certify service records
      if (req.user.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only verified and active garage partners can create certified service records (BRULE-01). Your account is currently pending admin verification.',
        });
      }
      recordSource = 'verified_garage';
      verificationStatus = 'verified';
      assignedGarageId = req.user._id;
      resolvedGarageName = req.user.displayName || req.user.fullName || (garageName ? String(garageName).trim() : 'Verified Workshop');
      resolvedTechnician = technicianName ? String(technicianName).trim() : req.user.fullName;
    } else {
      recordSource = 'self_reported';
      verificationStatus = 'self_reported';
    }

    // Validate invoiceUrl and serviceImages strictly against authorized server-uploaded files
    const validatedInvoice = await validateServiceAttachmentUrl(invoiceUrl, req.user);
    if (!validatedInvoice.valid) {
      return res.status(validatedInvoice.status || 400).json({
        success: false,
        message: validatedInvoice.message,
      });
    }

    const validatedServiceImages = [];
    if (Array.isArray(serviceImages)) {
      for (const rawImg of serviceImages) {
        if (!rawImg || !String(rawImg).trim()) continue;
        const imgCheck = await validateServiceAttachmentUrl(rawImg, req.user);
        if (!imgCheck.valid) {
          return res.status(imgCheck.status || 400).json({
            success: false,
            message: imgCheck.message,
          });
        }
        if (imgCheck.url) {
          validatedServiceImages.push(imgCheck.url);
        }
      }
    }

    const serviceRecord = await ServiceRecord.create({
      vehicleId: vehicle._id,
      garageId: assignedGarageId,
      garageName: resolvedGarageName,
      technicianName: resolvedTechnician,
      serviceDate: parsedDate,
      mileage: parsedMileage,
      serviceType: effectiveType,
      workPerformed: effectiveWork,
      partsReplaced: Array.isArray(partsReplaced) ? partsReplaced.map((p) => String(p).trim()).filter(Boolean) : [],
      labourCost: parsedLabour,
      partsCost: parsedParts,
      totalCost: parsedTotal,
      invoiceUrl: validatedInvoice.url,
      serviceImages: validatedServiceImages,
      recordSource,
      verificationStatus,
      notes: notes ? String(notes).trim() : '',
    });

    // Audit Trail logging (BRULE-04: Every record update must be logged)
    await AuditLog.create({
      action: 'SERVICE_RECORD_CREATED',
      vehicleId: vehicle._id,
      actorId: req.user._id,
      actorRole: req.user.role,
      actorName: req.user.fullName || req.user.displayName,
      status: 'success',
      details: {
        recordId: serviceRecord._id,
        recordSource,
        serviceType: serviceRecord.serviceType,
        mileage: serviceRecord.mileage,
        totalCost: serviceRecord.totalCost,
      },
    });

    // Optionally update vehicle's currentMileage and lastServiceDate if this entry is newer
    if (parsedMileage > (vehicle.currentMileage || 0)) {
      vehicle.currentMileage = parsedMileage;
    }
    if (!vehicle.lastServiceDate || parsedDate > new Date(vehicle.lastServiceDate)) {
      vehicle.lastServiceDate = parsedDate;
    }
    await vehicle.save();

    // Auto-sync Expense for Vehicle Owner (BR-04, FR-03: Cost tracking)
    if (serviceRecord.totalCost > 0) {
      try {
        await Expense.create({
          vehicleId: vehicle._id,
          ownerId: vehicle.ownerId,
          serviceRecordId: serviceRecord._id,
          category: 'Maintenance',
          title: serviceRecord.serviceType || 'Vehicle Maintenance',
          description: serviceRecord.workPerformed || '',
          amount: serviceRecord.totalCost,
          expenseDate: serviceRecord.serviceDate,
          vendor: resolvedGarageName,
          paymentMethod: 'Bank Transfer / Card',
          source: 'service_record',
          notes: `Auto-generated from certified service record #${serviceRecord._id}`,
        });
      } catch (expErr) {
        console.warn('[Expense Sync Notice]:', expErr.message);
      }
    }

    // Auto-sync Notification + optional Email for Vehicle Owner (BR-04, FR-06: Notifications & Reminders)
    try {
      const ownerUser = await resolveRecipientUser(vehicle.ownerId);

      await createUserNotification({
        userId: vehicle.ownerId,
        userDoc: ownerUser,
        vehicleId: vehicle._id,
        title: isGarage ? 'New Certified Service Record' : 'Service Record Logged',
        message: `${resolvedGarageName} recorded a maintenance milestone (${serviceRecord.serviceType}) for your ${vehicle.manufacturer} ${vehicle.model} (${vehicle.registrationNumber}).`,
        type: 'service',
        priority: 'medium',
        source: 'service',
        relatedServiceRecordId: serviceRecord._id,
        relatedEntity: { kind: 'service_record', id: serviceRecord._id },
        preferenceCategory: 'serviceReminders',
        notificationModel: Notification,
      });

      if (isGarage && ownerUser?.email) {
        const allowServiceEmail = await shouldSendEmailNotification(
          vehicle.ownerId,
          'serviceEmails',
          ownerUser
        );
        if (allowServiceEmail) {
          await dispatchEmailSafely(
            () =>
              sendServiceNotificationEmail({
                to: ownerUser.email,
                ownerName: ownerUser.fullName || ownerUser.displayName || '',
                vehicleReg: vehicle.registrationNumber,
                vehicleMakeModel: [vehicle.manufacturer, vehicle.model].filter(Boolean).join(' '),
                garageName: resolvedGarageName,
                serviceDate: serviceRecord.serviceDate,
                serviceType: serviceRecord.serviceType,
                totalCost: serviceRecord.totalCost,
                verificationStatus: serviceRecord.verificationStatus,
              }),
            'VerifiedServiceRecord'
          );
        }
      }
    } catch (notifErr) {
      console.warn('[Notification Sync Notice]:', notifErr.message);
    }

    // Auto-sync Invoice for Verified Garage (BR-03: Invoices)
    if (isGarage) {
      try {
        const count = await GarageInvoice.countDocuments();
        const invoiceNum = `INV-PAW-${Date.now().toString().slice(-4)}-${count + 1}`;
        await GarageInvoice.create({
          garageId: req.user._id,
          vehicleId: vehicle._id,
          serviceRecordId: serviceRecord._id,
          invoiceNumber: invoiceNum,
          items: [
            {
              description: serviceRecord.workPerformed || serviceRecord.serviceType,
              quantity: 1,
              unitPrice: serviceRecord.totalCost,
              total: serviceRecord.totalCost,
            },
          ],
          labourCost: parsedLabour,
          partsCost: parsedParts,
          totalAmount: serviceRecord.totalCost,
          paymentStatus: 'paid',
          issueDate: serviceRecord.serviceDate,
          notes: `Certified ledger invoice for ${vehicle.registrationNumber}`,
        });
      } catch (invErr) {
        console.warn('[GarageInvoice Sync Notice]:', invErr.message);
      }
    }

    // Auto-sync VehicleDocument if a validated invoice file was uploaded (BR-03, FR-02)
    if (validatedInvoice.url && validatedInvoice.filename) {
      try {
        const fileName = validatedInvoice.filename;
        let realSize = 0;
        if (validatedInvoice.filePath && fs.existsSync(validatedInvoice.filePath)) {
          realSize = fs.statSync(validatedInvoice.filePath).size;
        }
        const syncedDoc = await VehicleDocument.create({
          vehicleId: vehicle._id,
          ownerId: vehicle.ownerId,
          uploadedBy: req.user._id,
          source: isGarage ? 'verified_garage' : 'owner_upload',
          documentType: 'Invoice',
          title: `Certified Invoice — ${serviceRecord.serviceType}`,
          description: `Service invoice issued by ${resolvedGarageName} for ${vehicle.registrationNumber}`,
          fileName,
          originalName: fileName,
          fileUrl: validatedInvoice.url,
          mimeType: fileName.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg',
          fileSize: realSize,
          issueDate: serviceRecord.serviceDate,
          verificationStatus: isGarage ? 'verified' : 'self_reported',
          notes: `Certified maintenance milestone #${serviceRecord._id}`,
        });
        if (syncedDoc && syncedDoc._id && typeof syncedDoc.save === 'function') {
          syncedDoc.fileUrl = `/api/documents/${syncedDoc._id}/file`;
          await syncedDoc.save();
        }
      } catch (docErr) {
        console.warn('[VehicleDocument Sync Notice]:', docErr.message);
      }
    }

    return res.status(201).json({
      success: true,
      message: 'Service record created successfully.',
      data: {
        serviceRecord,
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

// @desc    Get all service records for a vehicle (sorted by serviceDate descending)
// @route   GET /api/vehicles/:vehicleId/services or GET /api/services?vehicleId=...
// @access  Private (Owner tenant protected)
const getVehicleServiceRecords = async (req, res, next) => {
  try {
    const targetVehicleId = req.params.vehicleId || req.query.vehicleId;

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

    // Owner authorization: owners can view records only for their own vehicle
    if (req.user.role === 'owner' && vehicle.ownerId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view service records for this vehicle.',
      });
    }

    // Garage authorization: only active/verified garages can view customer vehicle service history (BRULE-01)
    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only verified and active garage partners can view vehicle service history (BRULE-01).',
      });
    }

    const serviceQuery = { vehicleId: targetVehicleId };

    if (req.user.role === 'garage') {
      // Strict tenant isolation: active garages only see records they themselves created
      serviceQuery.garageId = req.user._id;
    } else if (req.user.role !== 'owner' && req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view service records for this vehicle.',
      });
    }

    const records = await ServiceRecord.find(serviceQuery).sort({ serviceDate: -1, createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: records.length,
      data: {
        records,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get a single service record by ID
// @route   GET /api/services/:id
// @access  Private (Owner tenant protected)
const getServiceRecordById = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid service record ID format.',
      });
    }

    const serviceRecord = await ServiceRecord.findById(id);
    if (!serviceRecord) {
      return res.status(404).json({
        success: false,
        message: 'Service record not found.',
      });
    }

    // Fetch related vehicle to enforce ownership authorization
    const vehicle = await Vehicle.findById(serviceRecord.vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle record not found.',
      });
    }

    // Owner authorization: owners can inspect only their own vehicle's records
    if (req.user.role === 'owner') {
      if (!vehicle.ownerId || vehicle.ownerId.toString() !== req.user._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You do not have permission to view this service record.',
        });
      }
    } else if (req.user.role === 'garage') {
      // Garage authorization: must be active AND can only GET single service records created by this workshop
      if (req.user.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only verified and active garage partners can view service records (BRULE-01).',
        });
      }
      if (!serviceRecord.garageId || String(serviceRecord.garageId) !== String(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Garages can only view individual service records belonging to their own workshop.',
        });
      }
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view this service record.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        serviceRecord,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update a service record (owner can update only their own self-reported records)
// @route   PATCH /api/services/:id
// @access  Private (Owner tenant protected)
const updateServiceRecord = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid service record ID format.',
      });
    }

    const serviceRecord = await ServiceRecord.findById(id);
    if (!serviceRecord) {
      return res.status(404).json({
        success: false,
        message: 'Service record not found.',
      });
    }

    const vehicle = await Vehicle.findById(serviceRecord.vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle record not found.',
      });
    }

    // Authorization check by role
    if (req.user.role === 'garage') {
      // BRULE-01: Only verified active garages can update service records
      if (req.user.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only verified and active garage partners can update service records (BRULE-01).',
        });
      }
      // Strict garage isolation: garageId MUST exist, match req.user._id, and be a verified_garage record
      // (Never allow a Garage to modify Owner self_reported records where garageId === null)
      if (
        !serviceRecord.garageId ||
        serviceRecord.garageId.toString() !== req.user._id.toString() ||
        serviceRecord.recordSource !== 'verified_garage'
      ) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You can only modify verified service records created by your own workshop.',
        });
      }
    } else if (req.user.role === 'owner') {
      // Owner authorization: must own the vehicle
      if (!vehicle.ownerId || vehicle.ownerId.toString() !== req.user._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You do not have permission to modify records for this vehicle.',
        });
      }
      // Strict provenance protection: owners can ONLY update self-reported records
      if (serviceRecord.recordSource !== 'self_reported') {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Vehicle owners cannot modify records published and certified by verified garages.',
        });
      }
      // Reject any owner attempt to escalate provenance/verification status
      if (
        (req.body.recordSource !== undefined && req.body.recordSource !== 'self_reported') ||
        (req.body.verificationStatus !== undefined && req.body.verificationStatus !== 'self_reported')
      ) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Vehicle owners cannot alter record provenance or verification status.',
        });
      }
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to modify this service record.',
      });
    }

    // Prevent changing vehicleId or garageId
    if (req.body.vehicleId && req.body.vehicleId.toString() !== serviceRecord.vehicleId.toString()) {
      return res.status(400).json({
        success: false,
        message: 'Vehicle association cannot be modified once a record is created.',
      });
    }

    if (
      req.body.garageId !== undefined &&
      String(req.body.garageId || '') !== String(serviceRecord.garageId || '')
    ) {
      return res.status(400).json({
        success: false,
        message: 'Garage ownership cannot be modified once a record is created.',
      });
    }

    // Validate mileage if provided
    if (req.body.mileage !== undefined && req.body.mileage !== null) {
      const newMileage = Number(req.body.mileage);
      if (isNaN(newMileage) || newMileage < 0) {
        return res.status(400).json({
          success: false,
          message: 'Mileage must be a non-negative number.',
        });
      }
      serviceRecord.mileage = newMileage;
    }

    // Validate serviceDate if provided (reject invalid or future dates)
    if (req.body.serviceDate) {
      const newDate = new Date(req.body.serviceDate);
      if (isNaN(newDate.getTime())) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid service date.',
        });
      }
      const endOfToday = new Date();
      endOfToday.setHours(23, 59, 59, 999);
      if (newDate > endOfToday) {
        return res.status(400).json({
          success: false,
          message: 'Service date cannot be in the future.',
        });
      }
      serviceRecord.serviceDate = newDate;
    }

    // Validate costs if provided
    if (req.body.labourCost !== undefined) {
      const labour = Number(req.body.labourCost);
      if (isNaN(labour) || labour < 0) {
        return res.status(400).json({ success: false, message: 'Labour cost cannot be negative.' });
      }
      serviceRecord.labourCost = labour;
    }

    if (req.body.partsCost !== undefined) {
      const parts = Number(req.body.partsCost);
      if (isNaN(parts) || parts < 0) {
        return res.status(400).json({ success: false, message: 'Parts cost cannot be negative.' });
      }
      serviceRecord.partsCost = parts;
    }

    if (req.body.totalCost !== undefined) {
      const total = Number(req.body.totalCost);
      if (isNaN(total) || total < 0) {
        return res.status(400).json({ success: false, message: 'Total cost cannot be negative.' });
      }
      serviceRecord.totalCost = total;
    }

    // Updatable descriptive fields
    if (req.body.serviceType) {
      serviceRecord.serviceType = String(req.body.serviceType).trim();
    }
    if (req.body.workPerformed) {
      serviceRecord.workPerformed = String(req.body.workPerformed).trim();
    }
    if (req.body.partsReplaced !== undefined) {
      serviceRecord.partsReplaced = Array.isArray(req.body.partsReplaced)
        ? req.body.partsReplaced.map((p) => String(p).trim()).filter(Boolean)
        : [];
    }
    if (req.body.invoiceUrl !== undefined) {
      const invoiceCheck = await validateServiceAttachmentUrl(
        req.body.invoiceUrl,
        req.user,
        serviceRecord.invoiceUrl ? [serviceRecord.invoiceUrl] : []
      );
      if (!invoiceCheck.valid) {
        return res.status(invoiceCheck.status || 400).json({
          success: false,
          message: invoiceCheck.message,
        });
      }
      serviceRecord.invoiceUrl = invoiceCheck.url;
    }
    if (req.body.serviceImages !== undefined) {
      if (!Array.isArray(req.body.serviceImages)) {
        return res.status(400).json({
          success: false,
          message: 'serviceImages must be an array of authorized attachment references.',
        });
      }
      const existingImgs = Array.isArray(serviceRecord.serviceImages)
        ? serviceRecord.serviceImages
        : [];
      const validatedImgs = [];
      for (const rawImg of req.body.serviceImages) {
        if (!rawImg || !String(rawImg).trim()) continue;
        const imgCheck = await validateServiceAttachmentUrl(rawImg, req.user, existingImgs);
        if (!imgCheck.valid) {
          return res.status(imgCheck.status || 400).json({
            success: false,
            message: imgCheck.message,
          });
        }
        if (imgCheck.url) {
          validatedImgs.push(imgCheck.url);
        }
      }
      serviceRecord.serviceImages = validatedImgs;
    }
    if (req.body.notes !== undefined) {
      serviceRecord.notes = String(req.body.notes).trim();
    }
    if (req.body.garageName && serviceRecord.recordSource === 'self_reported') {
      serviceRecord.garageName = String(req.body.garageName).trim();
    }
    if (req.body.technicianName && serviceRecord.recordSource === 'self_reported') {
      serviceRecord.technicianName = String(req.body.technicianName).trim();
    }

    // Ensure security fields are preserved (prevent elevation by owner)
    if (req.user.role === 'owner') {
      serviceRecord.recordSource = 'self_reported';
      serviceRecord.verificationStatus = 'self_reported';
    }

    await serviceRecord.save();

    // Audit Trail logging (BRULE-04: Every record update must be logged)
    await AuditLog.create({
      action: 'SERVICE_RECORD_UPDATED',
      vehicleId: vehicle._id,
      actorId: req.user._id,
      actorRole: req.user.role,
      actorName: req.user.fullName,
      status: 'success',
      details: {
        recordId: serviceRecord._id,
        updatedFields: Object.keys(req.body),
      },
    });

    return res.status(200).json({
      success: true,
      message: 'Service record updated successfully.',
      data: {
        serviceRecord,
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

module.exports = {
  createServiceRecord,
  getVehicleServiceRecords,
  getServiceRecordById,
  updateServiceRecord,
};
