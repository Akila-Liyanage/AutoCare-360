const mongoose = require('mongoose');
const GarageInvoice = require('../models/GarageInvoice');
const ServiceRecord = require('../models/ServiceRecord');
const ServiceImportToken = require('../models/ServiceImportToken');
const Vehicle = require('../models/Vehicle');
const User = require('../models/User');
const Expense = require('../models/Expense');
const AuditLog = require('../models/AuditLog');
const {
  createUserNotification,
  shouldSendEmailNotification,
  dispatchEmailSafely,
} = require('../services/notificationService');
const { sendServiceImportConfirmedEmail } = require('../services/emailService');
const {
  DEFAULT_IMPORT_TOKEN_TTL_MS,
  generateRawImportToken,
  isValidRawImportToken,
  hashImportToken,
} = require('../utils/serviceImportToken');

const notifyGarageOfConfirmedImport = async ({
  garage,
  owner,
  vehicle,
  invoice,
  serviceRecord,
  alreadyLinked,
}) => {
  if (!garage || !garage._id || !invoice || !vehicle) return;
  try {
    const ownerName = owner?.fullName || owner?.displayName || 'Vehicle Owner';
    const vehicleMakeModel = [vehicle.manufacturer, vehicle.model].filter(Boolean).join(' ');
    const vehicleLabel = `${vehicleMakeModel || 'Vehicle'} (${vehicle.registrationNumber || ''})`.trim();
    const serviceType = serviceRecord?.serviceType || invoice.serviceType || 'Vehicle Service';

    await createUserNotification({
      userId: garage._id,
      userDoc: garage,
      vehicleId: vehicle._id,
      title: 'Service Invoice Imported by Owner',
      message: `${ownerName} confirmed and ${alreadyLinked ? 'linked' : 'imported'} verified service invoice ${invoice.invoiceNumber} (${serviceType}) for ${vehicleLabel}.`,
      type: 'service_import',
      priority: 'medium',
      source: 'service',
      relatedServiceRecordId: serviceRecord?._id || null,
      relatedEntity: { kind: 'invoice', id: invoice._id },
      metadata: {
        invoiceNumber: invoice.invoiceNumber,
        alreadyLinked: Boolean(alreadyLinked),
      },
      preferenceCategory: 'serviceReminders',
    });

    if (garage.email) {
      const allowEmail = await shouldSendEmailNotification(garage._id, 'serviceEmails', garage);
      if (allowEmail) {
        await dispatchEmailSafely(
          () =>
            sendServiceImportConfirmedEmail({
              to: garage.email,
              garageName: garage.workshopName || garage.displayName || garage.fullName || '',
              ownerName,
              vehicleReg: vehicle.registrationNumber || '',
              vehicleMakeModel,
              invoiceNumber: invoice.invoiceNumber || '',
              serviceType,
              serviceDate: serviceRecord?.serviceDate || invoice.serviceDate || invoice.issueDate,
              alreadyLinked: Boolean(alreadyLinked),
            }),
          'ServiceImportConfirmed'
        );
      }
    }
  } catch (err) {
    console.warn('[QR Import Garage Notification]:', err.message);
  }
};

const validateStructuredInvoiceFields = (invoice) => {
  const missing = [];
  const rawDate = invoice.serviceDate || invoice.issueDate;
  const parsedDate = rawDate ? new Date(rawDate) : null;
  if (!parsedDate || Number.isNaN(parsedDate.getTime())) {
    missing.push('serviceDate');
  }

  const hasMileage =
    invoice.mileage !== null &&
    invoice.mileage !== undefined &&
    invoice.mileage !== '' &&
    Number.isFinite(Number(invoice.mileage)) &&
    Number(invoice.mileage) >= 0;
  if (!hasMileage) {
    missing.push('mileage');
  }

  const serviceType = typeof invoice.serviceType === 'string' ? invoice.serviceType.trim() : '';
  if (!serviceType) {
    missing.push('serviceType');
  }

  const workPerformed =
    typeof invoice.workPerformed === 'string' ? invoice.workPerformed.trim() : '';
  if (!workPerformed) {
    missing.push('workPerformed');
  }

  return {
    valid: missing.length === 0,
    missing,
    resolved: {
      serviceDate: parsedDate,
      mileage: hasMileage ? Number(invoice.mileage) : null,
      serviceType,
      workPerformed,
      technicianName:
        typeof invoice.technicianName === 'string' ? invoice.technicianName.trim() : '',
      partsReplaced: Array.isArray(invoice.partsReplaced)
        ? invoice.partsReplaced.map((p) => String(p).trim()).filter(Boolean)
        : [],
    },
  };
};

const validateLinkedServiceRecord = async (invoice) => {
  if (!invoice.serviceRecordId) {
    return { linked: false, record: null, valid: true };
  }

  const record = await ServiceRecord.findById(invoice.serviceRecordId);
  if (!record) {
    return {
      linked: true,
      record: null,
      valid: false,
      message: 'Referenced service record on this invoice could not be found.',
    };
  }

  const vehicleMatches = String(record.vehicleId) === String(invoice.vehicleId);
  const garageMatches =
    record.garageId && String(record.garageId) === String(invoice.garageId);

  if (!vehicleMatches || !garageMatches) {
    return {
      linked: true,
      record: null,
      valid: false,
      message: 'Referenced service record does not match the invoice vehicle and garage.',
    };
  }

  return { linked: true, record, valid: true };
};

const evaluateTokenStatus = (tokenDoc) => {
  if (!tokenDoc) {
    return {
      ok: false,
      statusCode: 404,
      code: 'TOKEN_NOT_FOUND',
      message: 'Service bill QR token not found.',
    };
  }
  if (tokenDoc.status === 'imported') {
    return {
      ok: false,
      statusCode: 409,
      code: 'TOKEN_ALREADY_IMPORTED',
      message: 'This service bill QR has already been imported.',
    };
  }
  if (tokenDoc.status === 'revoked') {
    return {
      ok: false,
      statusCode: 410,
      code: 'TOKEN_REVOKED',
      message: 'This service bill QR has been revoked.',
    };
  }
  const now = new Date();
  if (tokenDoc.status === 'expired' || !tokenDoc.expiresAt || new Date(tokenDoc.expiresAt) <= now) {
    return {
      ok: false,
      statusCode: 410,
      code: 'TOKEN_EXPIRED',
      message: 'This service bill QR has expired.',
    };
  }
  if (tokenDoc.status !== 'active') {
    return {
      ok: false,
      statusCode: 400,
      code: 'TOKEN_INACTIVE',
      message: 'This service bill QR is no longer active.',
    };
  }
  return { ok: true };
};

// @desc    Generate a secure QR import token for a garage-issued invoice
// @route   POST /api/service-import/tokens
// @access  Private (Verified Active Garage Only)
const createServiceImportToken = async (req, res, next) => {
  try {
    const { invoiceId } = req.body || {};

    if (!invoiceId || typeof invoiceId !== 'string' || !mongoose.Types.ObjectId.isValid(invoiceId)) {
      return res.status(400).json({
        success: false,
        message: 'A valid invoiceId is required.',
      });
    }

    const invoice = await GarageInvoice.findById(invoiceId);
    if (!invoice) {
      return res.status(404).json({
        success: false,
        message: 'Invoice not found.',
      });
    }

    // Tenant isolation: Garage may only create tokens for its own invoices
    if (String(invoice.garageId) !== String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You can only generate QR import tokens for your own invoices.',
      });
    }

    const vehicle = await Vehicle.findById(invoice.vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle associated with this invoice was not found.',
      });
    }

    if (invoice.serviceRecordId) {
      const linkCheck = await validateLinkedServiceRecord(invoice);
      if (!linkCheck.valid) {
        return res.status(400).json({
          success: false,
          message: linkCheck.message,
        });
      }
    } else {
      const fieldCheck = validateStructuredInvoiceFields(invoice);
      if (!fieldCheck.valid) {
        return res.status(400).json({
          success: false,
          message: `Invoice is missing required structured service fields for QR import: ${fieldCheck.missing.join(', ')}.`,
        });
      }
    }

    const rawToken = generateRawImportToken();
    const tokenHash = hashImportToken(rawToken);
    const expiresAt = new Date(Date.now() + DEFAULT_IMPORT_TOKEN_TTL_MS);

    const tokenDoc = await ServiceImportToken.create({
      tokenHash,
      invoiceId: invoice._id,
      serviceRecordId: invoice.serviceRecordId || null,
      vehicleId: vehicle._id,
      garageId: req.user._id,
      status: 'active',
      expiresAt,
    });

    // Return raw token ONCE; never return tokenHash
    return res.status(201).json({
      success: true,
      data: {
        token: rawToken,
        expiresAt: tokenDoc.expiresAt,
        invoiceId: invoice._id,
      },
    });
  } catch (error) {
    return next(error);
  }
};

// @desc    Preview verified service bill details before Owner confirms import
// @route   GET /api/service-import/preview/:token
// @access  Private (Vehicle Owner Only)
const previewServiceImport = async (req, res, next) => {
  try {
    const rawToken = req.params?.token;
    if (!isValidRawImportToken(rawToken)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid service import token format.',
      });
    }

    const tokenHash = hashImportToken(rawToken);
    const tokenDoc = await ServiceImportToken.findOne({ tokenHash });

    const statusCheck = evaluateTokenStatus(tokenDoc);
    if (!statusCheck.ok) {
      return res.status(statusCheck.statusCode).json({
        success: false,
        code: statusCheck.code,
        message: statusCheck.message,
      });
    }

    const vehicle = await Vehicle.findById(tokenDoc.vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle not found.',
      });
    }

    // Strict Owner ownership verification BEFORE exposing any invoice/service data
    if (!vehicle.ownerId || String(vehicle.ownerId) !== String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not own the vehicle for this service bill.',
      });
    }

    const [invoice, garage] = await Promise.all([
      GarageInvoice.findById(tokenDoc.invoiceId),
      User.findById(tokenDoc.garageId),
    ]);

    if (!invoice) {
      return res.status(404).json({
        success: false,
        message: 'Associated invoice not found.',
      });
    }

    if (
      String(invoice.vehicleId) !== String(vehicle._id) ||
      String(invoice.garageId) !== String(tokenDoc.garageId)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Invoice metadata does not match token scope.',
      });
    }

    if (!garage || garage.role !== 'garage' || garage.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Issuing garage is not currently verified and active.',
      });
    }

    let linkedRecord = null;
    if (invoice.serviceRecordId) {
      const linkCheck = await validateLinkedServiceRecord(invoice);
      if (!linkCheck.valid) {
        return res.status(400).json({
          success: false,
          message: linkCheck.message,
        });
      }
      linkedRecord = linkCheck.record;
    } else {
      linkedRecord = await ServiceRecord.findOne({ invoiceId: invoice._id });
    }

    if (!linkedRecord) {
      const fieldCheck = validateStructuredInvoiceFields(invoice);
      if (!fieldCheck.valid) {
        return res.status(400).json({
          success: false,
          message: 'Invoice does not contain complete service details for import.',
        });
      }
    }

    // Minimal safe preview DTO (zero tokenHash, zero emails/phones, zero raw internals/paths)
    return res.status(200).json({
      success: true,
      data: {
        vehicle: {
          _id: vehicle._id,
          registrationNumber: vehicle.registrationNumber,
          manufacturer: vehicle.manufacturer,
          model: vehicle.model,
        },
        garage: {
          name: garage.displayName || garage.fullName || 'Verified Garage',
          verified: garage.status === 'active',
        },
        invoice: {
          invoiceNumber: invoice.invoiceNumber,
          serviceDate: linkedRecord ? linkedRecord.serviceDate : invoice.serviceDate || invoice.issueDate,
          mileage: linkedRecord ? linkedRecord.mileage : invoice.mileage,
          serviceType: linkedRecord ? linkedRecord.serviceType : invoice.serviceType,
          technicianName: linkedRecord
            ? linkedRecord.technicianName || ''
            : invoice.technicianName || '',
          workPerformed: linkedRecord ? linkedRecord.workPerformed : invoice.workPerformed,
          partsReplaced: linkedRecord
            ? Array.isArray(linkedRecord.partsReplaced)
              ? linkedRecord.partsReplaced
              : []
            : Array.isArray(invoice.partsReplaced)
              ? invoice.partsReplaced
              : [],
          labourCost: linkedRecord ? linkedRecord.labourCost : invoice.labourCost || 0,
          partsCost: linkedRecord ? linkedRecord.partsCost : invoice.partsCost || 0,
          taxAmount: invoice.taxAmount || 0,
          discountAmount: invoice.discountAmount || 0,
          totalAmount: invoice.totalAmount,
          existingServiceRecord: Boolean(linkedRecord),
        },
      },
    });
  } catch (error) {
    return next(error);
  }
};

// @desc    Confirm service bill QR import and create/link verified ServiceRecord
// @route   POST /api/service-import/confirm
// @access  Private (Vehicle Owner Only)
const confirmServiceImport = async (req, res, next) => {
  try {
    const rawToken = req.body?.token;
    if (!isValidRawImportToken(rawToken)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid service import token format.',
      });
    }

    const tokenHash = hashImportToken(rawToken);
    const tokenDoc = await ServiceImportToken.findOne({ tokenHash });

    const statusCheck = evaluateTokenStatus(tokenDoc);
    if (!statusCheck.ok) {
      return res.status(statusCheck.statusCode).json({
        success: false,
        code: statusCheck.code,
        message: statusCheck.message,
      });
    }

    const vehicle = await Vehicle.findById(tokenDoc.vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle not found.',
      });
    }

    // Strict Owner ownership verification
    if (!vehicle.ownerId || String(vehicle.ownerId) !== String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not own the vehicle for this service bill.',
      });
    }

    const [invoice, garage] = await Promise.all([
      GarageInvoice.findById(tokenDoc.invoiceId),
      User.findById(tokenDoc.garageId),
    ]);

    if (!invoice) {
      return res.status(404).json({
        success: false,
        message: 'Associated invoice not found.',
      });
    }

    if (
      String(invoice.vehicleId) !== String(vehicle._id) ||
      String(invoice.garageId) !== String(tokenDoc.garageId)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Invoice metadata does not match token scope.',
      });
    }

    if (!garage || garage.role !== 'garage' || garage.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Issuing garage is not currently verified and active.',
      });
    }

    // Pre-validate Case 1 or Case 2 before consuming token atomically
    let case1Record = null;
    if (invoice.serviceRecordId) {
      const linkCheck = await validateLinkedServiceRecord(invoice);
      if (!linkCheck.valid) {
        return res.status(400).json({
          success: false,
          message: linkCheck.message,
        });
      }
      case1Record = linkCheck.record;
    }

    let existingByInvoice = null;
    let structuredFields = null;
    if (!case1Record) {
      existingByInvoice = await ServiceRecord.findOne({ invoiceId: invoice._id });
      if (!existingByInvoice) {
        const fieldCheck = validateStructuredInvoiceFields(invoice);
        if (!fieldCheck.valid) {
          return res.status(400).json({
            success: false,
            message: `Invoice is missing required structured service fields: ${fieldCheck.missing.join(', ')}.`,
          });
        }
        structuredFields = fieldCheck.resolved;
      }
    }

    // Atomic active -> imported transition to prevent concurrent double-import
    const now = new Date();
    const claimedToken = await ServiceImportToken.findOneAndUpdate(
      {
        _id: tokenDoc._id,
        tokenHash,
        status: 'active',
        expiresAt: { $gt: now },
      },
      {
        $set: {
          status: 'imported',
          usedAt: now,
          usedBy: req.user._id,
        },
      },
      { new: true }
    );

    if (!claimedToken) {
      return res.status(409).json({
        success: false,
        code: 'TOKEN_ALREADY_IMPORTED',
        message: 'This service bill QR has already been imported or is no longer active.',
      });
    }

    // CASE 1: Invoice already linked to an existing verified ServiceRecord
    if (case1Record) {
      await ServiceImportToken.updateOne(
        { _id: claimedToken._id },
        { $set: { serviceRecordId: case1Record._id } }
      );

      // Backfill bidirectional invoice reference on the ServiceRecord if absent
      if (!case1Record.invoiceId) {
        try {
          await ServiceRecord.updateOne(
            { _id: case1Record._id, invoiceId: null },
            { $set: { invoiceId: invoice._id, invoiceNumber: invoice.invoiceNumber } }
          );
        } catch {
          // Non-fatal if already linked
        }
      }

      await notifyGarageOfConfirmedImport({
        garage,
        owner: req.user,
        vehicle,
        invoice,
        serviceRecord: case1Record,
        alreadyLinked: true,
      });

      return res.status(200).json({
        success: true,
        alreadyLinked: true,
        serviceRecord: case1Record,
      });
    }

    // CASE 2A: A ServiceRecord already exists for this invoiceId (dedup / prior link)
    if (existingByInvoice) {
      try {
        await GarageInvoice.updateOne(
          { _id: invoice._id, serviceRecordId: null },
          { $set: { serviceRecordId: existingByInvoice._id } }
        );
      } catch {
        // Non-fatal if already linked
      }

      await ServiceImportToken.updateOne(
        { _id: claimedToken._id },
        { $set: { serviceRecordId: existingByInvoice._id } }
      );

      await notifyGarageOfConfirmedImport({
        garage,
        owner: req.user,
        vehicle,
        invoice,
        serviceRecord: existingByInvoice,
        alreadyLinked: true,
      });

      return res.status(200).json({
        success: true,
        alreadyLinked: true,
        serviceRecord: existingByInvoice,
      });
    }

    // CASE 2B: Create verified ServiceRecord from structured invoice fields
    const garageName = garage.displayName || garage.fullName || 'Verified Workshop';
    let createdRecord = null;
    let recoveredFromDuplicateRace = false;

    try {
      createdRecord = await ServiceRecord.create({
        vehicleId: vehicle._id,
        garageId: garage._id,
        garageName,
        technicianName: structuredFields.technicianName,
        serviceDate: structuredFields.serviceDate,
        mileage: structuredFields.mileage,
        serviceType: structuredFields.serviceType,
        workPerformed: structuredFields.workPerformed,
        partsReplaced: structuredFields.partsReplaced,
        labourCost: invoice.labourCost || 0,
        partsCost: invoice.partsCost || 0,
        totalCost: invoice.totalAmount,
        invoiceId: invoice._id,
        invoiceNumber: invoice.invoiceNumber,
        recordSource: 'verified_garage',
        verificationStatus: 'verified',
        notes: invoice.notes || '',
      });
    } catch (createErr) {
      // Handle Mongo duplicate-key race (E11000 on unique partial invoiceId index) deterministically
      if (createErr && createErr.code === 11000) {
        createdRecord = await ServiceRecord.findOne({ invoiceId: invoice._id });
        if (createdRecord) {
          recoveredFromDuplicateRace = true;
        } else {
          throw createErr;
        }
      } else {
        throw createErr;
      }
    }

    try {
      await GarageInvoice.updateOne(
        { _id: invoice._id, serviceRecordId: null },
        { $set: { serviceRecordId: createdRecord._id } }
      );
    } catch (linkErr) {
      if (!linkErr || linkErr.code !== 11000) {
        throw linkErr;
      }
    }

    await ServiceImportToken.updateOne(
      { _id: claimedToken._id },
      { $set: { serviceRecordId: createdRecord._id } }
    );

    if (recoveredFromDuplicateRace) {
      return res.status(200).json({
        success: true,
        alreadyLinked: true,
        serviceRecord: createdRecord,
      });
    }

    // Update Vehicle monotonically (NEVER decrease currentMileage or lastServiceDate)
    let vehicleNeedsSave = false;
    const currentMileage = Number(vehicle.currentMileage || 0);
    if (createdRecord.mileage > currentMileage) {
      vehicle.currentMileage = createdRecord.mileage;
      vehicleNeedsSave = true;
    }

    const importedDate = new Date(createdRecord.serviceDate);
    const existingLastDate = vehicle.lastServiceDate ? new Date(vehicle.lastServiceDate) : null;
    if (!existingLastDate || importedDate > existingLastDate) {
      vehicle.lastServiceDate = importedDate;
      vehicleNeedsSave = true;
    }

    if (vehicleNeedsSave && typeof vehicle.save === 'function') {
      await vehicle.save();
    }

    // Duplicate-safe Expense sync using Expense.serviceRecordId
    if (createdRecord.totalCost > 0) {
      try {
        const existingExpense = await Expense.findOne({ serviceRecordId: createdRecord._id });
        if (!existingExpense) {
          await Expense.create({
            vehicleId: vehicle._id,
            ownerId: vehicle.ownerId,
            serviceRecordId: createdRecord._id,
            category: 'Maintenance',
            title: createdRecord.serviceType || 'Vehicle Maintenance',
            description: createdRecord.workPerformed || '',
            amount: createdRecord.totalCost,
            expenseDate: createdRecord.serviceDate,
            vendor: garageName,
            paymentMethod: 'Bank Transfer / Card',
            source: 'service_record',
            notes: `Auto-generated from verified QR invoice ${invoice.invoiceNumber}`,
          });
        }
      } catch (expErr) {
        console.warn('[QR Import Expense Sync Notice]:', expErr.message);
      }
    }

    try {
      await AuditLog.create({
        action: 'SERVICE_RECORD_IMPORTED_VIA_QR',
        vehicleId: vehicle._id,
        actorId: req.user._id,
        actorRole: req.user.role,
        actorName: req.user.fullName || req.user.displayName || 'Vehicle Owner',
        status: 'success',
        details: {
          recordId: createdRecord._id,
          invoiceId: invoice._id,
          invoiceNumber: invoice.invoiceNumber,
          garageId: garage._id,
          mileage: createdRecord.mileage,
          totalCost: createdRecord.totalCost,
        },
      });
    } catch (auditErr) {
      console.warn('[QR Import Audit Notice]:', auditErr.message);
    }

    await notifyGarageOfConfirmedImport({
      garage,
      owner: req.user,
      vehicle,
      invoice,
      serviceRecord: createdRecord,
      alreadyLinked: false,
    });

    return res.status(201).json({
      success: true,
      alreadyLinked: false,
      serviceRecord: createdRecord,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  createServiceImportToken,
  previewServiceImport,
  confirmServiceImport,
};
