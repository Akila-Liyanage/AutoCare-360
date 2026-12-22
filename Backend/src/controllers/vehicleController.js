const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const Vehicle = require('../models/Vehicle');
const AuditLog = require('../models/AuditLog');
const {
  createUserNotification,
  shouldSendEmailNotification,
  dispatchEmailSafely,
  resolveRecipientUser,
} = require('../services/notificationService');
const { sendQuotationStatusEmail } = require('../services/emailService');
const {
  ALLOWED_IMAGE_EXTENSIONS,
  resolveSafeStoredFilePath,
  containsFilesystemPath,
  safeUnlink,
} = require('../utils/uploadSecurity');
const {
  normalizeRegistrationNumber,
  normalizeVinOrChassis,
  isValidVinOrChassis,
  buildSeparatorInsensitiveExactRegex,
  buildVehicleIdentifierQuery,
} = require('../utils/vehicleIdentifier');

const VEHICLE_UPLOAD_DIR = path.join(__dirname, '../../uploads/vehicles');
const currentYear = new Date().getFullYear();

const getVehicleOwnerTag = (ownerId) => String(ownerId || '').replace(/[^a-f0-9]/gi, '');

/**
 * Validates that a client-supplied vehicle imageUrl is either empty or an existing server-uploaded
 * vehicle image owned by the authenticated user (prevents forged/cross-user path injection).
 */
const validateClientVehicleImageUrl = (rawImageUrl, ownerId) => {
  if (rawImageUrl === undefined || rawImageUrl === null) {
    return { valid: true, normalizedUrl: '' };
  }
  if (typeof rawImageUrl !== 'string') {
    return { valid: false, message: 'Invalid vehicle image URL format.' };
  }
  const trimmed = rawImageUrl.trim();
  if (!trimmed) {
    return { valid: true, normalizedUrl: '' };
  }
  if (trimmed.startsWith('data:') || trimmed.length > 2048 || containsFilesystemPath(trimmed)) {
    return {
      valid: false,
      message: 'Direct base64/data URLs or filesystem paths are not supported. Please upload a vehicle image file.',
    };
  }

  const match = trimmed.match(/^\/(?:uploads\/vehicles|api\/vehicles\/images)\/([^/?#]+)$/);
  if (!match) {
    return {
      valid: false,
      message: 'Vehicle image must be uploaded through the authorized vehicle image upload endpoint.',
    };
  }

  const filename = match[1];
  const ownerTag = getVehicleOwnerTag(ownerId);
  if (!ownerTag || !filename.startsWith(`vehicle-${ownerTag}-`)) {
    return {
      valid: false,
      message: 'Access denied. Vehicle image path does not belong to the authenticated owner.',
    };
  }

  const resolved = resolveSafeStoredFilePath(
    VEHICLE_UPLOAD_DIR,
    filename,
    ALLOWED_IMAGE_EXTENSIONS
  );
  if (!resolved.valid) {
    return {
      valid: false,
      message: 'Referenced uploaded vehicle image could not be verified on server storage.',
    };
  }

  return { valid: true, normalizedUrl: `/uploads/vehicles/${resolved.safeFilename}` };
};

/**
 * Safely unlinks ONLY an existing local vehicle image stored on the authorized vehicle DB record
 * and strictly contained inside VEHICLE_UPLOAD_DIR without belonging to another owner.
 */
const safeUnlinkStoredVehicleImage = async (storedImageUrl, ownerId, vehicleId, skipFilePath = null) => {
  if (!storedImageUrl || typeof storedImageUrl !== 'string') return;
  const match = storedImageUrl.trim().match(/^\/(?:uploads\/vehicles|api\/vehicles\/images)\/([^/?#]+)$/);
  if (!match) return;

  const oldFilename = match[1];
  const ownerTag = getVehicleOwnerTag(ownerId);

  // If filename carries an owner tag (24-hex ObjectId), it MUST match this owner
  const taggedMatch = oldFilename.match(/^vehicle-([a-f0-9]{24})-/i);
  if (taggedMatch && taggedMatch[1].toLowerCase() !== ownerTag.toLowerCase()) {
    return;
  }

  const resolved = resolveSafeStoredFilePath(
    VEHICLE_UPLOAD_DIR,
    oldFilename,
    ALLOWED_IMAGE_EXTENSIONS
  );
  if (!resolved.valid || (skipFilePath && resolved.filePath === skipFilePath)) {
    return;
  }

  // Never delete a file if any other vehicle record still references it
  if (typeof Vehicle.exists === 'function') {
    const sharedByOther = await Vehicle.exists({
      _id: { $ne: vehicleId },
      imageUrl: storedImageUrl.trim(),
    });
    if (sharedByOther) return;
  }

  safeUnlink(resolved.filePath);
};

// Helper to remove temporary uploaded file on validation/operation failure
const cleanupUploadedFile = (file) => {
  if (file && file.path && fs.existsSync(file.path)) {
    try {
      fs.unlinkSync(file.path);
    } catch (e) {
      console.warn('[File Cleanup Warning]: Could not unlink file:', e.message);
    }
  }
};

// @desc    Register / Create a new Vehicle Digital Passport
// @route   POST /api/vehicles
// @access  Private (Owner Only)
const createVehicle = async (req, res, next) => {
  try {
    const {
      registrationNumber,
      vin,
      engineNumber,
      vehicleType,
      manufacturer,
      model,
      manufacturingYear,
      currentMileage,
      fuelType,
      transmission,
      color,
      registrationJurisdiction,
      status,
      imageUrl,
    } = req.body;

    // Validate required fields
    if (
      !registrationNumber ||
      !vin ||
      !manufacturer ||
      !model ||
      manufacturingYear === undefined ||
      manufacturingYear === null ||
      manufacturingYear === '' ||
      currentMileage === undefined ||
      currentMileage === null ||
      currentMileage === ''
    ) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message:
          'Please provide all required fields: registrationNumber, vin, manufacturer, model, manufacturingYear, currentMileage.',
      });
    }

    const normalizedVin = normalizeVinOrChassis(vin);
    const normalizedRegistration = normalizeRegistrationNumber(registrationNumber);

    if (!normalizedRegistration || normalizedRegistration.replace(/[^A-Z0-9]/g, '').length < 2) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid license plate / registration number.',
      });
    }

    // VIN / Chassis format validation (17-char ISO 3779 VIN or 9-20 char regional/JDM chassis number)
    if (!isValidVinOrChassis(normalizedVin)) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message:
          'VIN / Chassis number must be a valid 17-character ISO VIN (excluding letters I, O, and Q) or a 9–20 character chassis number (e.g. NZT260-3184920).',
      });
    }

    // Mileage non-negative validation
    const mileageNum = Number(currentMileage);
    if (isNaN(mileageNum) || mileageNum < 0) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message: 'Current mileage must be a non-negative number.',
      });
    }

    // Manufacturing year range validation
    const yearNum = Number(manufacturingYear);
    if (isNaN(yearNum) || yearNum < 1900 || yearNum > currentYear + 1) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message: `Manufacturing year must be between 1900 and ${currentYear + 1}.`,
      });
    }

    // Check for duplicate VIN / Chassis number (separator-insensitive) before database insert
    const duplicateVinRegex = buildSeparatorInsensitiveExactRegex(normalizedVin);
    const existingVehicle = await Vehicle.findOne(
      duplicateVinRegex
        ? { $or: [{ vin: normalizedVin }, { vin: duplicateVinRegex }] }
        : { vin: normalizedVin }
    );
    if (existingVehicle) {
      cleanupUploadedFile(req.file);
      return res.status(409).json({
        success: false,
        message: 'A vehicle with this VIN / Chassis number is already registered.',
      });
    }

    // Determine final image URL: verified upload middleware takes priority; never trust forged paths
    let finalImageUrl = '';
    if (req.file) {
      const safeUploadedName = path.basename(String(req.file.filename));
      finalImageUrl = `/uploads/vehicles/${safeUploadedName}`;
    } else if (imageUrl !== undefined && String(imageUrl).trim() !== '') {
      const check = validateClientVehicleImageUrl(imageUrl, req.user._id);
      if (!check.valid) {
        cleanupUploadedFile(req.file);
        return res.status(400).json({
          success: false,
          message: check.message,
        });
      }
      finalImageUrl = check.normalizedUrl;
    }

    // Persist vehicle tied strictly to the authenticated owner
    const vehicle = await Vehicle.create({
      ownerId: req.user._id,
      registrationNumber: normalizedRegistration,
      vin: normalizedVin,
      engineNumber: engineNumber ? String(engineNumber).trim().toUpperCase() : '',
      vehicleType: vehicleType || 'Sedan',
      manufacturer: String(manufacturer).trim(),
      model: String(model).trim(),
      manufacturingYear: yearNum,
      currentMileage: mileageNum,
      fuelType: fuelType || 'Petrol',
      transmission: transmission || 'Automatic',
      color: color ? String(color).trim() : '',
      registrationJurisdiction: registrationJurisdiction
        ? String(registrationJurisdiction).trim()
        : 'Western Province, Sri Lanka',
      insuranceExpiryDate: req.body.insuranceExpiryDate ? new Date(req.body.insuranceExpiryDate) : null,
      insuranceCompany: req.body.insuranceCompany ? String(req.body.insuranceCompany).trim() : 'Ceylinco General Insurance',
      revenueLicenseExpiryDate: req.body.revenueLicenseExpiryDate ? new Date(req.body.revenueLicenseExpiryDate) : null,
      emissionTestExpiryDate: req.body.emissionTestExpiryDate ? new Date(req.body.emissionTestExpiryDate) : null,
      emissionTestCompany: req.body.emissionTestCompany ? String(req.body.emissionTestCompany).trim() : 'DriveGreen (CleanCo)',
      status: status || 'Active',
      imageUrl: finalImageUrl,
    });

    return res.status(201).json({
      success: true,
      message: 'Vehicle digital passport created successfully.',
      data: {
        vehicle,
      },
    });
  } catch (error) {
    cleanupUploadedFile(req.file);
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'A vehicle with this VIN / Chassis number is already registered.',
      });
    }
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

// @desc    Get all vehicles owned by current authenticated user
// @route   GET /api/vehicles
// @access  Private (Owner Only)
const getMyVehicles = async (req, res, next) => {
  try {
    const vehicles = await Vehicle.find({ ownerId: req.user._id }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: vehicles.length,
      data: {
        vehicles,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get a single vehicle passport by ID (owner tenant protected)
// @route   GET /api/vehicles/:id
// @access  Private (Owner Only)
const getVehicleById = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Garage account is not active.',
      });
    }

    // Minimize Owner PII returned to Garages (omit email/phone); Owners and Admins retain full contact fields
    const ownerSelect =
      req.user.role === 'garage' ? 'fullName displayName' : 'fullName displayName email phone';

    const vehicle = await Vehicle.findById(id).populate('ownerId', ownerSelect);

    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle passport not found.',
      });
    }

    // Tenant isolation: Owner can only access their own vehicle; active garages and admins can inspect
    const isOwner = req.user.role === 'owner';
    const ownerIdStr = vehicle.ownerId?._id ? vehicle.ownerId._id.toString() : vehicle.ownerId?.toString();
    if (isOwner && ownerIdStr !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view this vehicle passport.',
      });
    }

    if (!['owner', 'garage', 'admin'].includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view this vehicle passport.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        vehicle,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update vehicle passport details (owner tenant protected)
// @route   PATCH /api/vehicles/:id
// @access  Private (Owner Only)
const updateVehicle = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    const vehicle = await Vehicle.findById(id);

    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle passport not found.',
      });
    }

    // Tenant isolation: Owner can only update their own vehicle
    if (vehicle.ownerId.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to modify this vehicle passport.',
      });
    }

    // Protect immutable fields
    if (req.body.ownerId && req.body.ownerId.toString() !== vehicle.ownerId.toString()) {
      return res.status(400).json({
        success: false,
        message: 'Vehicle ownership cannot be modified directly.',
      });
    }

    if (req.body.vin && String(req.body.vin).trim().toUpperCase() !== vehicle.vin) {
      return res.status(400).json({
        success: false,
        message: 'VIN / Chassis number is immutable once registered.',
      });
    }

    // Validate mileage if provided
    if (req.body.currentMileage !== undefined && req.body.currentMileage !== null) {
      const newMileage = Number(req.body.currentMileage);
      if (isNaN(newMileage) || newMileage < 0) {
        return res.status(400).json({
          success: false,
          message: 'Current mileage must be a non-negative number.',
        });
      }
      vehicle.currentMileage = newMileage;
    }

    // Validate manufacturing year if provided
    if (req.body.manufacturingYear !== undefined && req.body.manufacturingYear !== null) {
      const newYear = Number(req.body.manufacturingYear);
      if (isNaN(newYear) || newYear < 1900 || newYear > currentYear + 1) {
        return res.status(400).json({
          success: false,
          message: `Manufacturing year must be between 1900 and ${currentYear + 1}.`,
        });
      }
      vehicle.manufacturingYear = newYear;
    }

    // Updatable fields
    if (req.body.registrationNumber !== undefined && String(req.body.registrationNumber).trim() !== '') {
      const normalizedReg = normalizeRegistrationNumber(req.body.registrationNumber);
      if (normalizedReg.replace(/[^A-Z0-9]/g, '').length < 2) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid license plate / registration number.',
        });
      }
      vehicle.registrationNumber = normalizedReg;
    }
    if (req.body.engineNumber !== undefined) {
      vehicle.engineNumber = String(req.body.engineNumber).trim().toUpperCase();
    }
    if (req.body.vehicleType) {
      vehicle.vehicleType = req.body.vehicleType;
    }
    if (req.body.manufacturer) {
      vehicle.manufacturer = String(req.body.manufacturer).trim();
    }
    if (req.body.model) {
      vehicle.model = String(req.body.model).trim();
    }
    if (req.body.fuelType) {
      vehicle.fuelType = req.body.fuelType;
    }
    if (req.body.transmission) {
      vehicle.transmission = req.body.transmission;
    }
    if (req.body.color !== undefined) {
      vehicle.color = String(req.body.color).trim();
    }
    if (req.body.registrationJurisdiction !== undefined) {
      vehicle.registrationJurisdiction = String(req.body.registrationJurisdiction).trim();
    }
    if (req.body.insuranceExpiryDate !== undefined) {
      if (req.body.insuranceExpiryDate) {
        const d = new Date(req.body.insuranceExpiryDate);
        if (Number.isNaN(d.getTime())) {
          return res.status(400).json({
            success: false,
            message: 'Invalid insuranceExpiryDate format.',
          });
        }
        vehicle.insuranceExpiryDate = d;
      } else {
        vehicle.insuranceExpiryDate = null;
      }
    }
    if (req.body.insuranceCompany !== undefined) {
      vehicle.insuranceCompany = String(req.body.insuranceCompany).trim();
    }
    if (req.body.revenueLicenseExpiryDate !== undefined) {
      if (req.body.revenueLicenseExpiryDate) {
        const d = new Date(req.body.revenueLicenseExpiryDate);
        if (Number.isNaN(d.getTime())) {
          return res.status(400).json({
            success: false,
            message: 'Invalid revenueLicenseExpiryDate format.',
          });
        }
        vehicle.revenueLicenseExpiryDate = d;
      } else {
        vehicle.revenueLicenseExpiryDate = null;
      }
    }
    if (req.body.emissionTestExpiryDate !== undefined) {
      if (req.body.emissionTestExpiryDate) {
        const d = new Date(req.body.emissionTestExpiryDate);
        if (Number.isNaN(d.getTime())) {
          return res.status(400).json({
            success: false,
            message: 'Invalid emissionTestExpiryDate format.',
          });
        }
        vehicle.emissionTestExpiryDate = d;
      } else {
        vehicle.emissionTestExpiryDate = null;
      }
    }
    if (req.body.emissionTestCompany !== undefined) {
      vehicle.emissionTestCompany = String(req.body.emissionTestCompany).trim();
    }
    if (req.body.status) {
      vehicle.status = req.body.status;
    }
    if (req.file) {
      const newFilename = path.basename(String(req.file.filename));
      const newResolved = resolveSafeStoredFilePath(
        VEHICLE_UPLOAD_DIR,
        newFilename,
        ALLOWED_IMAGE_EXTENSIONS
      );
      if (!newResolved.valid) {
        cleanupUploadedFile(req.file);
        return res.status(400).json({
          success: false,
          message: 'Uploaded vehicle image failed path verification.',
        });
      }
      // Clean up ONLY the previous image stored on this authorized vehicle DB record
      await safeUnlinkStoredVehicleImage(
        vehicle.imageUrl,
        req.user._id,
        vehicle._id,
        newResolved.filePath
      );
      vehicle.imageUrl = `/uploads/vehicles/${newFilename}`;
    } else if (req.body.imageUrl !== undefined) {
      const trimmedReqImg = req.body.imageUrl === null ? '' : String(req.body.imageUrl).trim();
      const currentDbImg = (vehicle.imageUrl || '').trim();
      if (trimmedReqImg === '') {
        await safeUnlinkStoredVehicleImage(currentDbImg, req.user._id, vehicle._id);
        vehicle.imageUrl = '';
      } else if (trimmedReqImg !== currentDbImg) {
        const check = validateClientVehicleImageUrl(trimmedReqImg, req.user._id);
        if (!check.valid) {
          return res.status(400).json({
            success: false,
            message: check.message,
          });
        }
        await safeUnlinkStoredVehicleImage(currentDbImg, req.user._id, vehicle._id);
        vehicle.imageUrl = check.normalizedUrl;
      }
    }
    if (req.body.lastServiceDate !== undefined) {
      vehicle.lastServiceDate = req.body.lastServiceDate;
    }
    if (req.body.nextServiceMileage !== undefined) {
      vehicle.nextServiceMileage = req.body.nextServiceMileage;
    }

    await vehicle.save();
    const populated = await Vehicle.findById(vehicle._id).populate('ownerId', 'fullName email phone');

    return res.status(200).json({
      success: true,
      message: 'Vehicle digital passport updated successfully.',
      data: {
        vehicle: populated,
      },
    });
  } catch (error) {
    cleanupUploadedFile(req.file);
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

// Escape user input before constructing a safe exact-match RegExp
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Minimal owner-safe vehicle projection (no User PII or ownerId object)
const formatOwnerLookupVehicle = (vehicle) => ({
  _id: vehicle._id,
  registrationNumber: vehicle.registrationNumber,
  vin: vehicle.vin,
  manufacturer: vehicle.manufacturer,
  model: vehicle.model,
  manufacturingYear: vehicle.manufacturingYear,
  vehicleType: vehicle.vehicleType,
  currentMileage: vehicle.currentMileage,
  fuelType: vehicle.fuelType,
  transmission: vehicle.transmission,
  color: vehicle.color,
  status: vehicle.status,
  imageUrl: vehicle.imageUrl,
});

// Minimal garage-safe vehicle projection (only fields required by Garage service/invoice workflows; no email/phone/owner _id)
const formatGarageLookupVehicle = (vehicle) => {
  const ownerName =
    vehicle.ownerId && typeof vehicle.ownerId === 'object'
      ? vehicle.ownerId.fullName || vehicle.ownerId.displayName || null
      : null;

  return {
    _id: vehicle._id,
    registrationNumber: vehicle.registrationNumber,
    vin: vehicle.vin,
    manufacturer: vehicle.manufacturer,
    model: vehicle.model,
    manufacturingYear: vehicle.manufacturingYear,
    currentMileage: vehicle.currentMileage,
    status: vehicle.status || 'Active',
    ...(ownerName ? { ownerId: { fullName: ownerName } } : {}),
  };
};

// Minimal public-safe vehicle projection for anonymous Home VIN/registration verification
// Strictly excludes ownerId, owner fullName/email/phone/address, engineNumber, VIN, insurance, documents, and service costs
const formatPublicSearchVehicle = (vehicle) => ({
  registrationNumber: vehicle.registrationNumber,
  manufacturer: vehicle.manufacturer,
  model: vehicle.model,
  manufacturingYear: vehicle.manufacturingYear,
  vehicleType: vehicle.vehicleType,
  fuelType: vehicle.fuelType,
  transmission: vehicle.transmission,
  color: vehicle.color,
  status: vehicle.status,
  imageUrl: vehicle.imageUrl || '',
  verificationStatus: 'Registered on AutoCare 360',
});

// @desc    Public-safe vehicle verification search by exact VIN or registration plate (Home search)
// @route   GET /api/vehicles/public-search?query=...
// @access  Public (Minimal non-PII registry check only; never returns Owner PII or private records)
const publicSearchVehicle = async (req, res, next) => {
  try {
    const { query, search, vin, regNumber, registrationNumber } = req.query || {};
    const rawTerm = query ?? search ?? vin ?? regNumber ?? registrationNumber ?? '';

    const idQuery = buildVehicleIdentifierQuery(rawTerm, { includeVin: true });
    if (!idQuery.valid) {
      return res.status(400).json({
        success: false,
        message: idQuery.message,
      });
    }

    const vehicle = await Vehicle.findOne(idQuery.filter).select(
      'registrationNumber manufacturer model manufacturingYear vehicleType fuelType transmission color status imageUrl'
    );

    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Vehicle verified on AutoCare 360 registry.',
      data: {
        matched: true,
        vehicle: formatPublicSearchVehicle(vehicle),
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Lookup vehicle by registration number or VIN (Role-aware, PII-minimized)
// @route   GET /api/vehicles/lookup
// @access  Private (Owner [own vehicles only], Active Garage [minimal fields], Admin)
const lookupVehicle = async (req, res, next) => {
  try {
    const role = req.user?.role;

    if (!['owner', 'garage', 'admin'].includes(role)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You are not authorized to look up vehicles.',
      });
    }

    if (role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Garage account is not active.',
      });
    }

    const { regNumber, registrationNumber, vin, chassisNumber, query } = req.query || {};
    const rawTerm = regNumber ?? registrationNumber ?? vin ?? chassisNumber ?? query ?? '';

    const idQuery = buildVehicleIdentifierQuery(rawTerm, { includeVin: true });
    if (!idQuery.valid) {
      return res.status(400).json({
        success: false,
        message: idQuery.message,
      });
    }

    const identifierFilter = idQuery.filter;

    const queryFilter =
      role === 'owner'
        ? { ...identifierFilter, ownerId: req.user._id }
        : identifierFilter;

    let vehicle;
    if (role === 'owner') {
      // Never populate User document for Owner lookups
      vehicle = await Vehicle.findOne(queryFilter);
    } else if (role === 'garage') {
      // Only select minimal display name fields needed by Garage UI; never email/phone/password
      vehicle = await Vehicle.findOne(queryFilter).populate('ownerId', 'fullName displayName');
    } else {
      // Admin: preserve intentional admin lookup visibility with explicit safe field selection
      vehicle = await Vehicle.findOne(queryFilter).populate('ownerId', 'fullName displayName email phone');
    }

    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle not found.',
      });
    }

    // Defense-in-depth owner isolation check: never reveal another owner's vehicle or PII
    if (role === 'owner') {
      const vehicleOwnerId =
        vehicle.ownerId && typeof vehicle.ownerId === 'object' && vehicle.ownerId._id
          ? vehicle.ownerId._id
          : vehicle.ownerId;

      if (!vehicleOwnerId || String(vehicleOwnerId) !== String(req.user._id)) {
        return res.status(404).json({
          success: false,
          message: 'Vehicle not found.',
        });
      }
    }

    const responseVehicle =
      role === 'owner'
        ? formatOwnerLookupVehicle(vehicle)
        : role === 'garage'
          ? formatGarageLookupVehicle(vehicle)
          : vehicle;

    return res.status(200).json({
      success: true,
      message: 'Vehicle passport retrieved successfully.',
      data: {
        vehicle: responseVehicle,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get audit trail logs for a specific vehicle (BR-08)
// @route   GET /api/vehicles/:id/audit-logs
// @access  Private (Owner, Admin)
const getVehicleAuditLogs = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    const vehicle = await Vehicle.findById(id);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle not found.',
      });
    }

    // Owner authorization: owners can only inspect their own vehicle logs
    const ownerIdStr = vehicle.ownerId?._id ? vehicle.ownerId._id.toString() : vehicle.ownerId?.toString();
    if (req.user.role === 'owner' && ownerIdStr !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view audit logs for this vehicle.',
      });
    }

    const logs = await AuditLog.find({ vehicleId: vehicle._id }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: logs.length,
      data: {
        logs,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Upload vehicle image / photo
// @route   POST /api/vehicles/upload-image
// @access  Private (Owner Only)
const uploadVehiclePhoto = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid vehicle image file (JPG, PNG, WEBP).',
      });
    }

    const imageUrl = `/uploads/vehicles/${req.file.filename}`;

    return res.status(200).json({
      success: true,
      message: 'Vehicle photo uploaded successfully.',
      data: {
        imageUrl,
        filename: req.file.filename,
      },
    });
  } catch (error) {
    cleanupUploadedFile(req.file);
    next(error);
  }
};

// @desc    Upload / update photo for an existing vehicle
// @route   POST /api/vehicles/:id/image
// @access  Private (Owner Only)
const updateVehiclePhoto = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid vehicle image file (JPG, PNG, WEBP).',
      });
    }

    const vehicle = await Vehicle.findById(id);
    if (!vehicle) {
      cleanupUploadedFile(req.file);
      return res.status(404).json({
        success: false,
        message: 'Vehicle passport not found.',
      });
    }

    const ownerIdStr = vehicle.ownerId?._id ? vehicle.ownerId._id.toString() : vehicle.ownerId?.toString();
    if (ownerIdStr !== req.user._id.toString()) {
      cleanupUploadedFile(req.file);
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to modify this vehicle photo.',
      });
    }

    const newFilename = path.basename(String(req.file.filename));
    const newResolved = resolveSafeStoredFilePath(
      VEHICLE_UPLOAD_DIR,
      newFilename,
      ALLOWED_IMAGE_EXTENSIONS
    );
    if (!newResolved.valid) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message: 'Uploaded vehicle image failed path verification.',
      });
    }

    // Clean up ONLY the previous image stored on this authorized vehicle DB record
    await safeUnlinkStoredVehicleImage(
      vehicle.imageUrl,
      req.user._id,
      vehicle._id,
      newResolved.filePath
    );

    const imageUrl = `/uploads/vehicles/${newFilename}`;
    vehicle.imageUrl = imageUrl;
    await vehicle.save();

    const populated = await Vehicle.findById(vehicle._id).populate('ownerId', 'fullName email phone');

    return res.status(200).json({
      success: true,
      message: 'Vehicle photo updated successfully.',
      data: {
        vehicle: populated || vehicle,
        imageUrl,
      },
    });
  } catch (error) {
    cleanupUploadedFile(req.file);
    next(error);
  }
};

const QUOTATION_STATUS_ENUM = ['draft', 'sent', 'accepted', 'declined', 'expired', 'cancelled'];
const GARAGE_QUOTATION_STATUS_ENUM = ['draft', 'sent', 'cancelled', 'expired'];
const OWNER_QUOTATION_STATUS_ENUM = ['accepted', 'declined'];

// @desc    Get quotations for a specific vehicle passport (BR-03, Role-scoped: Owner, Active Garage, Admin)
// @route   GET /api/vehicles/:id/quotations
// @access  Private (Owner [own vehicle], Active Garage [own quotations only], Admin)
const getVehicleQuotations = async (req, res, next) => {
  try {
    const { id } = req.params;
    const role = req.user?.role;

    if (!['owner', 'garage', 'admin'].includes(role)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view vehicle quotations.',
      });
    }

    if (role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Garage account is not active.',
      });
    }

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    const vehicle = await Vehicle.findById(id);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle not found.',
      });
    }

    // Owner tenant isolation using authoritative Vehicle ownership
    if (role === 'owner') {
      const vehicleOwnerId = vehicle.ownerId?._id ? vehicle.ownerId._id : vehicle.ownerId;
      if (!vehicleOwnerId || String(vehicleOwnerId) !== String(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You do not have permission to view quotations for this vehicle.',
        });
      }
    }

    // Garage tenant isolation: active garages only see their own quotations for this vehicle
    const quotationFilter =
      role === 'garage'
        ? { vehicleId: vehicle._id, garageId: req.user._id }
        : { vehicleId: vehicle._id };

    const Quotation = require('../models/Quotation');
    const garageSelect = role === 'admin' ? 'fullName displayName email phone city' : 'fullName displayName city';
    const quotations = await Quotation.find(quotationFilter)
      .populate('garageId', garageSelect)
      .sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: quotations.length,
      data: {
        quotations,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update quotation status (Garage: own quotations; Owner: accept/decline for own vehicle; Admin: override)
// @route   PATCH/PUT /api/vehicles/quotations/:id/status and PATCH/PUT /api/garage/quotations/:id/status
// @access  Private (Owner, Active Garage, Admin)
const updateQuotationStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status } = req.body || {};
    const role = req.user?.role;

    if (!['owner', 'garage', 'admin'].includes(role)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to update quotations.',
      });
    }

    if (role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Garage account is not active.',
      });
    }

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid quotation ID format.',
      });
    }

    if (typeof status !== 'string' || !QUOTATION_STATUS_ENUM.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid quotation status. Must be one of: ${QUOTATION_STATUS_ENUM.join(', ')}.`,
      });
    }

    const Quotation = require('../models/Quotation');
    const Notification = require('../models/Notification');

    const quotation = await Quotation.findById(id);
    if (!quotation) {
      return res.status(404).json({
        success: false,
        message: 'Quotation not found.',
      });
    }

    // Load associated vehicle safely for Owner ownership verification & notification details
    const vehicle =
      quotation.vehicleId && mongoose.Types.ObjectId.isValid(quotation.vehicleId)
        ? await Vehicle.findById(quotation.vehicleId)
        : null;

    // Role-based authorization strictly BEFORE mutating quotation state
    if (role === 'garage') {
      if (!quotation.garageId || String(quotation.garageId) !== String(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Garages can only update status for their own quotations.',
        });
      }

      if (!GARAGE_QUOTATION_STATUS_ENUM.includes(status)) {
        return res.status(403).json({
          success: false,
          message:
            'Access denied. Garages cannot mark quotations as accepted or declined on behalf of the vehicle owner.',
        });
      }
    } else if (role === 'owner') {
      const vehicleOwnerId = vehicle?.ownerId?._id ? vehicle.ownerId._id : vehicle?.ownerId;
      if (!vehicle || !vehicleOwnerId || String(vehicleOwnerId) !== String(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You can only update quotations for vehicles you own.',
        });
      }

      if (!OWNER_QUOTATION_STATUS_ENUM.includes(status)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Vehicle owners can only accept or decline quotations.',
        });
      }
    }

    // Block attempts to tamper with immutable ownership/association fields
    if (
      req.body.garageId !== undefined &&
      String(req.body.garageId || '') !== String(quotation.garageId || '')
    ) {
      return res.status(400).json({
        success: false,
        message: 'Quotation garage ownership cannot be modified.',
      });
    }

    if (
      req.body.vehicleId !== undefined &&
      String(req.body.vehicleId || '') !== String(quotation.vehicleId || '')
    ) {
      return res.status(400).json({
        success: false,
        message: 'Quotation vehicle association cannot be modified.',
      });
    }

    if (req.body.ownerId !== undefined || req.body.createdBy !== undefined) {
      return res.status(400).json({
        success: false,
        message: 'Quotation ownership or creator identity cannot be modified.',
      });
    }

    // Only mutate status
    quotation.status = status;
    await quotation.save();

    // When owner accepts or declines a quotation, notify garage via in-app notification + email
    const targetGarageId = quotation.garageId?._id ? quotation.garageId._id : quotation.garageId;
    if ((status === 'accepted' || status === 'declined') && targetGarageId) {
      try {
        const vehicleMakeModel = [vehicle?.manufacturer, vehicle?.model].filter(Boolean).join(' ');
        const vehicleInfo = vehicle
          ? `${vehicleMakeModel || 'Vehicle'} (${vehicle.registrationNumber || ''})`.trim()
          : 'Vehicle';
        const ownerName = req.user.fullName || req.user.displayName || 'Vehicle Owner';
        const isAccepted = status === 'accepted';
        const garageUser = await resolveRecipientUser(targetGarageId);

        await createUserNotification({
          userId: targetGarageId,
          userDoc: garageUser,
          vehicleId: vehicle?._id || quotation.vehicleId || null,
          title: isAccepted ? 'Quotation Accepted by Customer' : 'Quotation Declined by Customer',
          message: isAccepted
            ? `Customer ${ownerName} accepted quotation ${quotation.quotationNumber} (LKR ${(quotation.totalAmount || 0).toLocaleString()}) for ${vehicleInfo}. Service authorized.`
            : `Customer ${ownerName} declined quotation ${quotation.quotationNumber} (LKR ${(quotation.totalAmount || 0).toLocaleString()}) for ${vehicleInfo}.`,
          type: 'quotation',
          priority: isAccepted ? 'high' : 'medium',
          source: 'service',
          relatedEntity: { kind: 'quotation', id: quotation._id },
          preferenceCategory: 'serviceReminders',
          notificationModel: Notification,
        });

        if (garageUser?.email) {
          const allowQuotationEmail = await shouldSendEmailNotification(
            targetGarageId,
            'quotationEmails',
            garageUser
          );
          if (allowQuotationEmail) {
            await dispatchEmailSafely(
              () =>
                sendQuotationStatusEmail({
                  to: garageUser.email,
                  garageName:
                    garageUser.workshopName || garageUser.displayName || garageUser.fullName || '',
                  ownerName,
                  vehicleReg: vehicle?.registrationNumber || '',
                  vehicleMakeModel,
                  quotationNumber: quotation.quotationNumber,
                  status,
                  totalAmount: quotation.totalAmount,
                }),
              'QuotationStatusUpdated'
            );
          }
        }

        await AuditLog.create({
          action: isAccepted ? 'QUOTATION_ACCEPTED_BY_OWNER' : 'QUOTATION_DECLINED_BY_OWNER',
          vehicleId: vehicle?._id || quotation.vehicleId,
          actorId: req.user._id,
          actorRole: req.user.role,
          actorName: ownerName,
          notes: `Quotation ${quotation.quotationNumber} ${status} with amount LKR ${quotation.totalAmount}`,
        });
      } catch (err) {
        console.warn('[Quotation Status Notification]:', err.message);
      }
    }

    return res.status(200).json({
      success: true,
      message: `Quotation marked as ${status} successfully.`,
      data: {
        quotation,
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createVehicle,
  getMyVehicles,
  getVehicleById,
  updateVehicle,
  lookupVehicle,
  publicSearchVehicle,
  getVehicleAuditLogs,
  getVehicleQuotations,
  updateQuotationStatus,
  uploadVehiclePhoto,
  updateVehiclePhoto,
  uploadVehicleImage: updateVehiclePhoto,
};

