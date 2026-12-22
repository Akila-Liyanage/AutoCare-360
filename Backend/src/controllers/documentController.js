const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const VehicleDocument = require('../models/VehicleDocument');
const Vehicle = require('../models/Vehicle');
const ServiceRecord = require('../models/ServiceRecord');
const AuditLog = require('../models/AuditLog');
const { documentUploadDir } = require('../middlewares/documentUpload');
const {
  ALLOWED_DOCUMENT_EXTENSIONS,
  resolveSafeStoredFilePath,
  containsFilesystemPath,
} = require('../utils/uploadSecurity');

// Helper to remove temporary uploaded file on validation/authorization failure
const cleanupUploadedFile = (file) => {
  if (file && file.path && fs.existsSync(file.path)) {
    try {
      fs.unlinkSync(file.path);
    } catch (e) {
      console.warn('[File Cleanup Warning]: Could not unlink file:', e.message);
    }
  }
};

// Shared authorization guard for reading/downloading private vehicle documents
const authorizeDocumentRead = (user, document, vehicle) => {
  if (!user || !user.role) {
    return {
      allowed: false,
      message: 'Access denied. Authentication required.',
    };
  }

  if (user.role === 'admin') {
    return { allowed: true };
  }

  if (user.role === 'owner') {
    if (!vehicle || !vehicle.ownerId || String(vehicle.ownerId) !== String(user._id)) {
      return {
        allowed: false,
        message: 'Access denied. You do not have permission to view this vehicle document.',
      };
    }
    return { allowed: true };
  }

  if (user.role === 'garage') {
    if (user.status !== 'active') {
      return {
        allowed: false,
        message: 'Access denied. Garage account is not active.',
      };
    }

    if (
      document.source !== 'verified_garage' ||
      !document.uploadedBy ||
      String(document.uploadedBy) !== String(user._id)
    ) {
      return {
        allowed: false,
        message: 'Access denied. Garages can only access verified documents they uploaded.',
      };
    }

    return { allowed: true };
  }

  return {
    allowed: false,
    message: 'Access denied. You do not have permission to access this document.',
  };
};

// Shared authorization guard for document update/delete mutations
const authorizeDocumentMutation = (user, document, vehicle, action = 'modify') => {
  if (!user || !user.role) {
    return {
      allowed: false,
      message: 'Access denied. Authentication required.',
    };
  }

  if (user.role === 'admin') {
    return { allowed: true };
  }

  if (user.role === 'owner') {
    if (!vehicle || !vehicle.ownerId || String(vehicle.ownerId) !== String(user._id)) {
      return {
        allowed: false,
        message: `Access denied. You do not have permission to ${action} documents for this vehicle.`,
      };
    }

    if (document.source !== 'owner_upload') {
      return {
        allowed: false,
        message: `Access denied. Vehicle owners cannot ${action} documents certified or uploaded by verified garages.`,
      };
    }

    return { allowed: true };
  }

  if (user.role === 'garage') {
    if (user.status !== 'active') {
      return {
        allowed: false,
        message: 'Garage account is not active.',
      };
    }

    if (
      document.source !== 'verified_garage' ||
      !document.uploadedBy ||
      String(document.uploadedBy) !== String(user._id)
    ) {
      return {
        allowed: false,
        message: `Access denied. Garages can only ${action} verified documents they uploaded.`,
      };
    }

    return { allowed: true };
  }

  return {
    allowed: false,
    message: `Access denied. You do not have permission to ${action} this document.`,
  };
};

// @desc    Create / Upload a new vehicle document (metadata)
// @route   POST /api/documents or POST /api/vehicles/:vehicleId/documents
// @access  Private (Owner or Verified Garage)
const createVehicleDocument = async (req, res, next) => {
  try {
    const targetVehicleId = req.params.vehicleId || req.body.vehicleId;

    if (!targetVehicleId) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message: 'Vehicle ID is required.',
      });
    }

    if (!mongoose.Types.ObjectId.isValid(targetVehicleId)) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    const vehicle = await Vehicle.findById(targetVehicleId);
    if (!vehicle) {
      cleanupUploadedFile(req.file);
      return res.status(404).json({
        success: false,
        message: 'Vehicle not found.',
      });
    }

    const isOwner = req.user.role === 'owner';

    // Role and ownership authorization before processing upload payload
    if (isOwner) {
      if (!vehicle.ownerId || String(vehicle.ownerId) !== String(req.user._id)) {
        cleanupUploadedFile(req.file);
        return res.status(403).json({
          success: false,
          message: 'Access denied. You can only upload documents for vehicles you own.',
        });
      }
    } else if (req.user.role === 'garage') {
      if (req.user.status !== 'active') {
        cleanupUploadedFile(req.file);
        return res.status(403).json({
          success: false,
          message: 'Access denied. Only verified and active garage partners can upload vehicle documents.',
        });
      }
    } else if (req.user.role !== 'admin') {
      cleanupUploadedFile(req.file);
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to upload vehicle documents.',
      });
    }

    const {
      documentType,
      title,
      description,
      issueDate,
      expiryDate,
      notes,
    } = req.body;

    // Require a freshly uploaded server-owned file — never accept client-supplied fileName/fileUrl/disk paths
    if (!req.file) {
      if (
        req.body.fileName !== undefined ||
        req.body.fileUrl !== undefined ||
        req.body.filePath !== undefined ||
        req.body.storedPath !== undefined ||
        containsFilesystemPath(req.body.fileName) ||
        containsFilesystemPath(req.body.fileUrl)
      ) {
        return res.status(400).json({
          success: false,
          message: 'Client-supplied file references are not permitted. Upload a document file via multipart form-data.',
        });
      }

      return res.status(400).json({
        success: false,
        message: 'A document file upload is required.',
      });
    }

    const fileName = req.file.filename;
    const originalName = path.basename(req.file.originalname || req.file.filename);
    const fileUrl = `/api/documents/files/${req.file.filename}`;
    const mimeType = req.file.mimetype;
    const fileSize = req.file.size;

    // Validate required fields
    if (!documentType || !title || !fileName || !fileUrl) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields: documentType, title, and a document file.',
      });
    }

    if (String(title).trim().length < 2) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message: 'Document title must be at least 2 characters long.',
      });
    }

    const parsedFileSize = Number(fileSize) || 0;

    // Parse and validate dates
    let parsedIssueDate = null;
    if (issueDate) {
      parsedIssueDate = new Date(issueDate);
      if (isNaN(parsedIssueDate.getTime())) {
        cleanupUploadedFile(req.file);
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid issue date.',
        });
      }
    }

    let parsedExpiryDate = null;
    if (expiryDate) {
      parsedExpiryDate = new Date(expiryDate);
      if (isNaN(parsedExpiryDate.getTime())) {
        cleanupUploadedFile(req.file);
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid expiry date.',
        });
      }
    }

    if (parsedIssueDate && parsedExpiryDate && parsedExpiryDate < parsedIssueDate) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({
        success: false,
        message: 'Expiry date cannot be earlier than issue date.',
      });
    }

    // Determine provenance and verification status
    let source = 'owner_upload';
    let verificationStatus = 'self_reported';

    if (isOwner) {
      source = 'owner_upload';
      verificationStatus = 'self_reported';
    } else if (req.user.role === 'garage') {
      source = 'verified_garage';
      verificationStatus = 'verified';
    }

    const document = await VehicleDocument.create({
      vehicleId: vehicle._id,
      ownerId: vehicle.ownerId,
      documentType: String(documentType).trim(),
      title: String(title).trim(),
      description: description ? String(description).trim() : '',
      fileName: String(fileName).trim(),
      originalName: originalName ? String(originalName).trim() : String(fileName).trim(),
      fileUrl: String(fileUrl).trim(),
      mimeType: mimeType ? String(mimeType).trim() : '',
      fileSize: parsedFileSize,
      issueDate: parsedIssueDate,
      expiryDate: parsedExpiryDate,
      uploadedBy: req.user._id,
      source,
      verificationStatus,
      notes: notes ? String(notes).trim() : '',
    });

    // Bind newly uploaded private files to their canonical authorized document route
    if (req.file && document._id) {
      document.fileUrl = `/api/documents/${document._id}/file`;
      await document.save();
    }

    // Keep Vehicle regulatory expiry dates synchronized when compliance documents are uploaded
    if (parsedExpiryDate && typeof vehicle.save === 'function') {
      try {
        const docTypeLower = String(documentType).trim().toLowerCase();
        let vehicleComplianceUpdated = false;
        if (docTypeLower.includes('insurance')) {
          vehicle.insuranceExpiryDate = parsedExpiryDate;
          if (req.body.provider && typeof req.body.provider === 'string' && req.body.provider.trim()) {
            vehicle.insuranceCompany = req.body.provider.trim();
          }
          vehicleComplianceUpdated = true;
        } else if (docTypeLower.includes('revenue') && (docTypeLower.includes('license') || docTypeLower.includes('licence'))) {
          vehicle.revenueLicenseExpiryDate = parsedExpiryDate;
          vehicleComplianceUpdated = true;
        } else if (docTypeLower.includes('emission') || docTypeLower.includes('vet')) {
          vehicle.emissionTestExpiryDate = parsedExpiryDate;
          if (req.body.provider && typeof req.body.provider === 'string' && req.body.provider.trim()) {
            vehicle.emissionTestCompany = req.body.provider.trim();
          }
          vehicleComplianceUpdated = true;
        }
        if (vehicleComplianceUpdated) {
          await vehicle.save();
        }
      } catch (syncErr) {
        console.warn('[Document Compliance Sync Notice]:', syncErr.message);
      }
    }

    // Audit Trail logging (BRULE-04)
    await AuditLog.create({
      action: 'DOCUMENT_UPLOADED',
      vehicleId: vehicle._id,
      actorId: req.user._id,
      actorRole: req.user.role,
      actorName: req.user.fullName,
      status: 'success',
      details: {
        documentId: document._id,
        documentType: document.documentType,
        title: document.title,
      },
    });

    return res.status(201).json({
      success: true,
      message: 'Vehicle document created successfully.',
      data: {
        document,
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

// @desc    Get all documents for a vehicle (sorted by newest first)
// @route   GET /api/vehicles/:vehicleId/documents or GET /api/documents?vehicleId=...
// @access  Private (Owner tenant protected)
const getVehicleDocuments = async (req, res, next) => {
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

    // Role & tenant authorization
    let queryFilter = { vehicleId: targetVehicleId };
    if (req.user.role === 'owner') {
      if (!vehicle.ownerId || vehicle.ownerId.toString() !== req.user._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You do not have permission to view documents for this vehicle.',
        });
      }
    } else if (req.user.role === 'garage') {
      if (req.user.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Garage account is not active.',
        });
      }
      queryFilter = {
        vehicleId: targetVehicleId,
        source: 'verified_garage',
        uploadedBy: req.user._id,
      };
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view documents for this vehicle.',
      });
    }

    const documents = await VehicleDocument.find(queryFilter).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: documents.length,
      data: {
        documents,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get a single vehicle document by ID
// @route   GET /api/documents/:id
// @access  Private (Owner tenant protected)
const getVehicleDocumentById = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format.',
      });
    }

    const document = await VehicleDocument.findById(id);
    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle document not found.',
      });
    }

    // Fetch related vehicle to check ownership
    const vehicle = await Vehicle.findById(document.vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle record not found.',
      });
    }

    // Enforce role & tenant authorization (Owner owns vehicle, Active Garage uploaded doc, or Admin)
    const readAuth = authorizeDocumentRead(req.user, document, vehicle);
    if (!readAuth.allowed) {
      return res.status(403).json({
        success: false,
        message: readAuth.message,
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        document,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update vehicle document metadata
// @route   PATCH /api/documents/:id
// @access  Private (Owner tenant protected)
const updateVehicleDocument = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format.',
      });
    }

    if (req.params.vehicleId && !mongoose.Types.ObjectId.isValid(req.params.vehicleId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    const document = await VehicleDocument.findById(id);
    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle document not found.',
      });
    }

    if (req.params.vehicleId && String(document.vehicleId) !== String(req.params.vehicleId)) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle document not found.',
      });
    }

    if (!document.vehicleId || !mongoose.Types.ObjectId.isValid(document.vehicleId)) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle record not found.',
      });
    }

    const vehicle = await Vehicle.findById(document.vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle record not found.',
      });
    }

    const authResult = authorizeDocumentMutation(req.user, document, vehicle, 'modify');
    if (!authResult.allowed) {
      return res.status(403).json({
        success: false,
        message: authResult.message,
      });
    }

    const isOwner = req.user.role === 'owner';

    // Prevent modification of immutable fields
    if (req.body.vehicleId && String(req.body.vehicleId) !== String(document.vehicleId || '')) {
      return res.status(400).json({
        success: false,
        message: 'Vehicle association cannot be modified once a document is created.',
      });
    }

    if (req.body.ownerId && String(req.body.ownerId) !== String(document.ownerId || '')) {
      return res.status(400).json({
        success: false,
        message: 'Document ownership cannot be modified directly.',
      });
    }

    if (req.body.uploadedBy && String(req.body.uploadedBy) !== String(document.uploadedBy || '')) {
      return res.status(400).json({
        success: false,
        message: 'Uploader identity cannot be modified.',
      });
    }

    if (req.body.source && req.body.source !== document.source) {
      return res.status(400).json({
        success: false,
        message: 'Document source provenance cannot be modified.',
      });
    }

    if (req.body.verificationStatus && req.body.verificationStatus !== document.verificationStatus) {
      return res.status(400).json({
        success: false,
        message: 'Document verification status cannot be modified directly.',
      });
    }

    // Strictly block any mutation of server-owned file/storage references (prevents private file IDOR)
    if (
      req.body.fileName !== undefined ||
      req.body.fileUrl !== undefined ||
      req.body.filePath !== undefined ||
      req.body.storedPath !== undefined ||
      req.body.path !== undefined ||
      req.body.mimeType !== undefined ||
      req.body.fileSize !== undefined
    ) {
      return res.status(400).json({
        success: false,
        message: 'Document file references and storage attributes cannot be modified.',
      });
    }

    // Validate and update safe metadata fields ONLY (documentType, title, description, issueDate, expiryDate, notes)
    if (req.body.documentType !== undefined) {
      if (!String(req.body.documentType).trim()) {
        return res.status(400).json({ success: false, message: 'Document type cannot be empty.' });
      }
      document.documentType = String(req.body.documentType).trim();
    }

    if (req.body.title !== undefined) {
      const trimmedTitle = String(req.body.title).trim();
      if (trimmedTitle.length < 2) {
        return res.status(400).json({
          success: false,
          message: 'Document title must be at least 2 characters long.',
        });
      }
      document.title = trimmedTitle;
    }

    if (req.body.description !== undefined) {
      document.description = String(req.body.description).trim();
    }

    // Validate and update dates
    let targetIssueDate = document.issueDate;
    let targetExpiryDate = document.expiryDate;

    if (req.body.issueDate !== undefined) {
      if (req.body.issueDate === null || req.body.issueDate === '') {
        targetIssueDate = null;
      } else {
        const d = new Date(req.body.issueDate);
        if (isNaN(d.getTime())) {
          return res.status(400).json({ success: false, message: 'Please provide a valid issue date.' });
        }
        targetIssueDate = d;
      }
      document.issueDate = targetIssueDate;
    }

    if (req.body.expiryDate !== undefined) {
      if (req.body.expiryDate === null || req.body.expiryDate === '') {
        targetExpiryDate = null;
      } else {
        const d = new Date(req.body.expiryDate);
        if (isNaN(d.getTime())) {
          return res.status(400).json({ success: false, message: 'Please provide a valid expiry date.' });
        }
        targetExpiryDate = d;
      }
      document.expiryDate = targetExpiryDate;
    }

    if (targetIssueDate && targetExpiryDate && targetExpiryDate < targetIssueDate) {
      return res.status(400).json({
        success: false,
        message: 'Expiry date cannot be earlier than issue date.',
      });
    }

    if (req.body.notes !== undefined) {
      document.notes = String(req.body.notes).trim();
    }

    // Enforce owner constraints
    if (isOwner) {
      document.source = 'owner_upload';
      document.verificationStatus = 'self_reported';
    }

    await document.save();

    return res.status(200).json({
      success: true,
      message: 'Vehicle document updated successfully.',
      data: {
        document,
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

// @desc    Delete a vehicle document
// @route   DELETE /api/documents/:id
// @access  Private (Owner tenant protected)
const deleteVehicleDocument = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format.',
      });
    }

    if (req.params.vehicleId && !mongoose.Types.ObjectId.isValid(req.params.vehicleId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    const document = await VehicleDocument.findById(id);
    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle document not found.',
      });
    }

    if (req.params.vehicleId && String(document.vehicleId) !== String(req.params.vehicleId)) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle document not found.',
      });
    }

    if (!document.vehicleId || !mongoose.Types.ObjectId.isValid(document.vehicleId)) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle record not found.',
      });
    }

    const vehicle = await Vehicle.findById(document.vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle record not found.',
      });
    }

    // Verify authorization STRICTLY BEFORE deleting physical file or DB record
    const authResult = authorizeDocumentMutation(req.user, document, vehicle, 'delete');
    if (!authResult.allowed) {
      return res.status(403).json({
        success: false,
        message: authResult.message,
      });
    }

    // Clean up physical file strictly from authorized DB metadata inside documentUploadDir (never trust request body/query)
    const storedFilename = extractStoredDocumentFilename(document);
    if (storedFilename) {
      const resolvedDelete = resolveSafeStoredFilePath(
        documentUploadDir,
        storedFilename,
        ALLOWED_DOCUMENT_EXTENSIONS
      );
      if (resolvedDelete.valid && fs.existsSync(resolvedDelete.filePath)) {
        try {
          fs.unlinkSync(resolvedDelete.filePath);
        } catch (e) {
          console.warn('[Document Cleanup Warning]: Could not unlink file:', e.message);
        }
      }
    }

    await document.deleteOne();

    // Audit Trail logging (BRULE-04)
    await AuditLog.create({
      action: 'DOCUMENT_DELETED',
      vehicleId: document.vehicleId,
      actorId: req.user._id,
      actorRole: req.user.role,
      actorName: req.user.fullName,
      status: 'success',
      details: {
        documentId: document._id,
        title: document.title,
      },
    });

    return res.status(200).json({
      success: true,
      message: 'Vehicle document deleted successfully.',
    });
  } catch (error) {
    next(error);
  }
};

// Extract backward-compatible stored filename from document.fileName or legacy fileUrl
const extractStoredDocumentFilename = (document) => {
  if (document?.fileName && typeof document.fileName === 'string' && document.fileName.trim()) {
    const raw = document.fileName.trim();
    if (!raw.includes('..') && !raw.includes('/') && !raw.includes('\\')) {
      return raw;
    }
  }
  if (document?.fileUrl && typeof document.fileUrl === 'string') {
    const cleaned = document.fileUrl.split('?')[0].trim();
    const base = path.basename(cleaned);
    if (base && base !== 'file' && !base.includes('..')) {
      return base;
    }
  }
  return '';
};

const sendPrivateDocumentFile = (res, filePath, displayName, forceDownload = false) => {
  const safeDisplay = path
    .basename(String(displayName || path.basename(filePath)))
    .replace(/[^a-zA-Z0-9._ -]/g, '_');
  const disposition = forceDownload ? 'attachment' : 'inline';
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `${disposition}; filename="${safeDisplay}"`);
  return res.sendFile(filePath, (err) => {
    if (err && !res.headersSent) {
      res.status(404).json({
        success: false,
        message: 'Document file not found.',
      });
    }
  });
};

// @desc    Download/view a private vehicle document by ID (strictly authorized before disk access)
// @route   GET /api/documents/:id/file
// @access  Private (Owner of vehicle, Uploading Active Garage, or Admin)
const downloadVehicleDocumentFile = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format.',
      });
    }

    const document = await VehicleDocument.findById(id);
    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle document not found.',
      });
    }

    const vehicle = await Vehicle.findById(document.vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Associated vehicle record not found.',
      });
    }

    const readAuth = authorizeDocumentRead(req.user, document, vehicle);
    if (!readAuth.allowed) {
      return res.status(403).json({
        success: false,
        message: readAuth.message,
      });
    }

    const candidateFilename = extractStoredDocumentFilename(document);
    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Garage account is not active.',
      });
    }

    const resolved = resolveSafeStoredFilePath(
      documentUploadDir,
      candidateFilename,
      ALLOWED_DOCUMENT_EXTENSIONS
    );

    if (!resolved.valid) {
      return res.status(resolved.status).json({
        success: false,
        message: resolved.status === 404 ? 'Document file not found.' : 'Invalid document file reference.',
      });
    }

    const forceDownload = req.query?.download === 'true';
    return sendPrivateDocumentFile(
      res,
      resolved.filePath,
      document.originalName || resolved.safeFilename,
      forceDownload
    );
  } catch (error) {
    next(error);
  }
};

// @desc    Backward-compatible authorized access for /api/documents/files/:filename
// @route   GET /api/documents/files/:filename
// @access  Private (Authorized Owner, Uploading Active Garage, or Admin)
const downloadDocumentByFilename = async (req, res, next) => {
  try {
    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Garage account is not active.',
      });
    }

    const resolved = resolveSafeStoredFilePath(
      documentUploadDir,
      req.params.filename,
      ALLOWED_DOCUMENT_EXTENSIONS
    );

    if (!resolved.valid) {
      return res.status(resolved.status).json({
        success: false,
        message: resolved.status === 404 ? 'Document file not found.' : 'Invalid document filename.',
      });
    }

    if (req.user.role !== 'admin') {
      const escapedName = resolved.safeFilename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const suffixRegex = new RegExp(`/${escapedName}$`);

      const document = await VehicleDocument.findOne({
        $or: [{ fileName: resolved.safeFilename }, { fileUrl: suffixRegex }],
      });

      let authorized = false;

      if (document) {
        const vehicle = await Vehicle.findById(document.vehicleId);
        const readAuth = authorizeDocumentRead(req.user, document, vehicle);
        authorized = readAuth.allowed;
      } else {
        // Fallback check for service-record invoice/media attachments uploaded via /api/services/upload
        const serviceRec = await ServiceRecord.findOne({
          $or: [{ invoiceUrl: suffixRegex }, { serviceImages: suffixRegex }],
        });

        if (serviceRec) {
          if (req.user.role === 'owner') {
            const vehicle = await Vehicle.findById(serviceRec.vehicleId);
            authorized = Boolean(
              vehicle && vehicle.ownerId && String(vehicle.ownerId) === String(req.user._id)
            );
          } else if (req.user.role === 'garage' && req.user.status === 'active') {
            authorized = Boolean(
              serviceRec.garageId && String(serviceRec.garageId) === String(req.user._id)
            );
          }
        }
      }

      if (!authorized) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You do not have permission to access this file.',
        });
      }
    }

    const forceDownload = req.query?.download === 'true';
    return sendPrivateDocumentFile(res, resolved.filePath, resolved.safeFilename, forceDownload);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createVehicleDocument,
  getVehicleDocuments,
  getVehicleDocumentById,
  updateVehicleDocument,
  deleteVehicleDocument,
  downloadVehicleDocumentFile,
  downloadDocumentByFilename,
  authorizeDocumentRead,
};
