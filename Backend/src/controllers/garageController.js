const mongoose = require('mongoose');
const ServiceRecord = require('../models/ServiceRecord');
const Vehicle = require('../models/Vehicle');
const User = require('../models/User');
const Quotation = require('../models/Quotation');
const GarageInvoice = require('../models/GarageInvoice');
const AuditLog = require('../models/AuditLog');
const Expense = require('../models/Expense');
const Notification = require('../models/Notification');
const VehicleDocument = require('../models/VehicleDocument');
const ShareLink = require('../models/ShareLink');
const {
  createUserNotification,
  shouldSendEmailNotification,
  dispatchEmailSafely,
  resolveRecipientUser,
} = require('../services/notificationService');
const {
  sendQuotationEmail,
  sendInvoiceEmail,
} = require('../services/emailService');
const { buildVehicleIdentifierQuery } = require('../utils/vehicleIdentifier');

// @desc    Get dashboard KPIs and operational summary for verified garage
// @route   GET /api/garage/dashboard-stats
// @access  Private (Garage Only)
const getGarageDashboardStats = async (req, res, next) => {
  try {
    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Garage account is not active.',
      });
    }

    const garageId = req.user._id;
    const workshopLabel =
      (req.user.workshopName || req.user.displayName || req.user.fullName || '').trim() ||
      'Verified Workshop Partner';

    // Strict tenant isolation: ONLY query records owned by req.user._id (never by garageName or email)
    const records = await ServiceRecord.find({ garageId })
      .populate({
        path: 'vehicleId',
        select: 'registrationNumber manufacturer model currentMileage vin ownerId fuelType transmission manufacturingYear color',
        populate: {
          path: 'ownerId',
          select: 'fullName displayName',
        },
      })
      .sort({ serviceDate: -1, createdAt: -1 });

    const totalRecordsCount = records.length;

    // Calculate unique vehicles and revenue
    const vehicleIdSet = new Set();
    const ownerIdSet = new Set();
    let totalRevenue = 0;
    let pendingCount = 0;

    records.forEach((rec) => {
      if (rec.vehicleId?._id) {
        vehicleIdSet.add(rec.vehicleId._id.toString());
        if (rec.vehicleId.ownerId?._id) {
          ownerIdSet.add(rec.vehicleId.ownerId._id.toString());
        }
      }
      totalRevenue += rec.totalCost || 0;
      if (rec.verificationStatus === 'pending') {
        pendingCount += 1;
      }
    });

    const uniqueVehiclesCount = vehicleIdSet.size;
    const uniqueOwnersCount = ownerIdSet.size;

    // Recent 5 entries formatted for dashboard display
    const recentEntries = records.slice(0, 5).map((r) => {
      const v = r.vehicleId;
      const owner = v?.ownerId;
      return {
        id: r._id,
        _id: r._id,
        vehicleTitle: v ? `${v.manufacturer} ${v.model}` : 'Vehicle Record',
        regNumber: v ? v.registrationNumber : 'WP-Unknown',
        mileage: `${(r.mileage || v?.currentMileage || 0).toLocaleString()} km`,
        rawMileage: r.mileage || v?.currentMileage || 0,
        serviceDescription: r.serviceType || r.workPerformed || 'Periodic Service',
        serviceType: r.serviceType || 'Periodic Service',
        workPerformed: r.workPerformed || 'Periodic service and safety inspection completed.',
        partsReplaced: r.partsReplaced || [],
        technicianName: r.technicianName || 'Certified Technician',
        garageName: r.garageName || workshopLabel,
        serviceDate: r.serviceDate,
        totalCost: r.totalCost || 0,
        labourCost: r.labourCost || 0,
        partsCost: r.partsCost || 0,
        status: r.verificationStatus === 'verified' ? 'COMMITTED' : 'PENDING APPROVAL',
        verificationStatus: r.verificationStatus,
        vehicleId: v?._id,
        customerName: owner ? (owner.displayName || owner.fullName) : 'Vehicle Owner',
        serviceImages: r.serviceImages || [],
        invoiceUrl: r.invoiceUrl || '',
      };
    });

    // Format all records for the Records Table on Dashboard
    const tableRecords = records.map((r) => {
      const v = r.vehicleId;
      const owner = v?.ownerId;
      const dateFormatted = r.serviceDate
        ? new Date(r.serviceDate).toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          })
        : 'Recent';

      return {
        id: r._id,
        _id: r._id,
        vehicleRef: v ? `${v.registrationNumber} (${v.manufacturer} ${v.model})` : 'Registered Vehicle',
        regNumber: v ? v.registrationNumber : 'Unknown Reg',
        vehicleModel: v ? `${v.manufacturer} ${v.model}` : 'Unknown Model',
        manufacturingYear: v?.manufacturingYear,
        customerName: owner
          ? owner.displayName || owner.fullName
          : 'Vehicle Owner',
        date: dateFormatted,
        serviceDate: r.serviceDate,
        status: r.verificationStatus === 'verified' ? 'Verified' : 'Pending',
        verificationStatus: r.verificationStatus,
        totalCost: r.totalCost || 0,
        labourCost: r.labourCost || 0,
        partsCost: r.partsCost || 0,
        mileage: r.mileage || v?.currentMileage || 0,
        serviceType: r.serviceType || r.workPerformed || 'Routine Service',
        workPerformed: r.workPerformed || 'Certified periodic maintenance and inspection completed.',
        partsReplaced: r.partsReplaced || [],
        technicianName: r.technicianName || 'Certified Technician',
        garageName: r.garageName || workshopLabel,
        vehicleId: v?._id,
        serviceImages: r.serviceImages || [],
        invoiceUrl: r.invoiceUrl || '',
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        kpis: [
          {
            id: 'kpi-customers',
            label: 'TOTAL CUSTOMERS',
            value: String(uniqueOwnersCount),
            subtext: `${totalRecordsCount} Lifetime Service Logs`,
            subtextType: 'positive',
          },
          {
            id: 'kpi-serviced',
            label: 'VEHICLES SERVICED',
            value: String(uniqueVehiclesCount),
            subtext: `LKR ${totalRevenue.toLocaleString()} Ledger Value`,
            subtextType: 'info',
          },
          {
            id: 'kpi-pending',
            label: 'PENDING ENTRIES',
            value: String(pendingCount),
            subtext: pendingCount === 0 ? 'All entries certified' : 'Awaiting confirmation',
            subtextType: pendingCount === 0 ? 'positive' : 'warning',
          },
          {
            id: 'kpi-revenue',
            label: 'TOTAL REVENUE',
            value: `Rs. ${totalRevenue.toLocaleString()}`,
            subtext: 'Certified Maintenance Ledger',
            subtextType: 'positive',
          },
        ],
        recentEntries,
        records: tableRecords,
        tableRecords,
        garageProfile: {
          id: req.user._id,
          name: workshopLabel,
          workshopName: req.user.workshopName || req.user.displayName || req.user.fullName || '',
          email: req.user.email,
          status: req.user.status,
          city: req.user.city || '',
          businessRegNumber: req.user.businessRegNumber || '',
          accreditationNumber: req.user.accreditationNumber || '',
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get all service records logged by this garage partner
// @route   GET /api/garage/my-records
// @access  Private (Active Garage Only)
const getGarageRecords = async (req, res, next) => {
  try {
    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Garage account is not active.',
      });
    }

    const garageId = req.user._id;

    // Strict tenant isolation: ONLY query records where garageId === req.user._id
    const records = await ServiceRecord.find({ garageId })
      .populate({
        path: 'vehicleId',
        select: 'registrationNumber manufacturer model currentMileage vin ownerId fuelType transmission manufacturingYear color',
        populate: {
          path: 'ownerId',
          select: 'fullName displayName',
        },
      })
      .sort({ serviceDate: -1, createdAt: -1 });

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

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildGarageQuotationFilter = (user) => {
  if (user?.role === 'admin') {
    return {};
  }
  return {
    garageId: user?._id,
  };
};

// @desc    Generate a service quotation for a customer vehicle (BR-03)
// @route   POST /api/garage/quotations
// @access  Private (Active Verified Garage & Admin)
const createQuotation = async (req, res, next) => {
  try {
    // BRULE-01: Only verified active garages (or admin) can generate official quotations
    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Garage account is not active.',
      });
    }

    if (!['garage', 'admin'].includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only verified garage partners or administrators can generate quotations.',
      });
    }

    const {
      vehicleId,
      registrationNumber,
      vehicleReg,
      items,
      lineItems,
      estimatedLabour = 0,
      estimatedParts = 0,
      totalAmount,
      validUntil,
      notes,
      status: reqStatus,
    } = req.body;

    if (reqStatus !== undefined && !['draft', 'sent'].includes(reqStatus)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid quotation status. Initial status must be draft or sent.',
      });
    }

    let vehicle = null;
    if (vehicleId !== undefined && vehicleId !== null && String(vehicleId).trim() !== '') {
      if (!mongoose.Types.ObjectId.isValid(vehicleId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid vehicle ID format.',
        });
      }
      vehicle = await Vehicle.findById(vehicleId);
    }

    const targetReg = (registrationNumber || vehicleReg || '').toString().trim();
    if (!vehicle && targetReg) {
      const idQuery = buildVehicleIdentifierQuery(targetReg, { includeVin: true });
      if (idQuery.valid && idQuery.filter) {
        vehicle = await Vehicle.findOne(idQuery.filter);
      }
    }

    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: targetReg
          ? `Vehicle with registration '${targetReg}' was not found. Please register or verify the vehicle first.`
          : 'Valid vehicle ID or registration number is required.',
      });
    }

    const validityDate = validUntil ? new Date(validUntil) : new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    if (isNaN(validityDate.getTime())) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid quotation validity date.',
      });
    }

    // Normalize items
    let resolvedItems = [];
    const sourceItems = Array.isArray(items) && items.length > 0 ? items : (Array.isArray(lineItems) ? lineItems : []);
    resolvedItems = sourceItems.map((it) => {
      const q = Number(it.quantity || it.qty || 1);
      const p = Number(it.unitPrice || 0);
      return {
        description: it.description || 'Service / Part item',
        quantity: q > 0 ? q : 1,
        unitPrice: p >= 0 ? p : 0,
        total: Number(it.total || (q * p)),
      };
    });

    const parsedLabour = Number(estimatedLabour) || 0;
    const parsedParts = Number(estimatedParts) || 0;
    const itemsTotal = resolvedItems.reduce((acc, curr) => acc + curr.total, 0);
    let finalTotal = totalAmount !== undefined ? Number(totalAmount) : (itemsTotal || (parsedLabour + parsedParts));

    if (isNaN(finalTotal) || finalTotal < 0) {
      return res.status(400).json({
        success: false,
        message: 'Total amount must be a non-negative number.',
      });
    }

    const quotationNumber = `QT-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

    // Always bind garageId authoritatively from req.user._id (never trust req.body.garageId)
    const quotation = await Quotation.create({
      garageId: req.user._id,
      vehicleId: vehicle._id,
      quotationNumber,
      items: resolvedItems,
      estimatedLabour: parsedLabour,
      estimatedParts: parsedParts,
      totalAmount: finalTotal,
      validUntil: validityDate,
      status: reqStatus === 'draft' ? 'draft' : 'sent',
      notes: notes ? String(notes).trim() : '',
    });

    await AuditLog.create({
      action: 'GARAGE_QUOTATION_GENERATED',
      vehicleId: vehicle._id,
      actorId: req.user._id,
      actorRole: req.user.role,
      actorName: req.user.displayName || req.user.fullName,
      status: 'success',
      details: {
        quotationId: quotation._id,
        quotationNumber: quotation.quotationNumber,
        totalAmount: quotation.totalAmount,
      },
    });

    // Auto-notify vehicle owner of the newly sent service quotation (BR-03, BR-04, FR-06)
    if (vehicle.ownerId && quotation.status !== 'draft') {
      try {
        const garageName =
          req.user.workshopName || req.user.displayName || req.user.fullName || 'Verified Workshop';
        const ownerUser = await resolveRecipientUser(vehicle.ownerId);

        await createUserNotification({
          userId: vehicle.ownerId,
          userDoc: ownerUser,
          vehicleId: vehicle._id,
          title: 'New Service Quotation Received',
          message: `${garageName} has issued service quotation (${quotation.quotationNumber}) for your ${vehicle.manufacturer} ${vehicle.model} (${vehicle.registrationNumber}). Quoted Amount: LKR ${finalTotal.toLocaleString()}. Valid until ${new Date(quotation.validUntil).toLocaleDateString('en-GB')}.`,
          type: 'quotation',
          priority: 'high',
          source: 'service',
          dueDate: quotation.validUntil,
          relatedEntity: { kind: 'quotation', id: quotation._id },
          preferenceCategory: 'serviceReminders',
          notificationModel: Notification,
        });

        if (ownerUser?.email) {
          const allowQuotationEmail = await shouldSendEmailNotification(
            vehicle.ownerId,
            'quotationEmails',
            ownerUser
          );
          if (allowQuotationEmail) {
            await dispatchEmailSafely(
              () =>
                sendQuotationEmail({
                  to: ownerUser.email,
                  ownerName: ownerUser.fullName || ownerUser.displayName || '',
                  vehicleReg: vehicle.registrationNumber,
                  vehicleMakeModel: [vehicle.manufacturer, vehicle.model].filter(Boolean).join(' '),
                  garageName,
                  quotationNumber: quotation.quotationNumber,
                  totalAmount: quotation.totalAmount,
                  validUntil: quotation.validUntil,
                }),
              'QuotationIssued'
            );
          }
        }
      } catch (notifErr) {
        console.warn('[Quotation Owner Notification]:', notifErr.message);
      }
    }

    return res.status(201).json({
      success: true,
      message: 'Quotation generated successfully.',
      data: {
        quotation,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get all quotations generated by this garage (Admin sees all; Garage sees own only)
// @route   GET /api/garage/quotations
// @access  Private (Active Verified Garage & Admin)
const getQuotations = async (req, res, next) => {
  try {
    const filter = buildGarageQuotationFilter(req.user);
    const ownerSelect = req.user.role === 'admin' ? 'fullName displayName email phone' : 'fullName displayName';
    const vehicleSelect =
      req.user.role === 'admin'
        ? 'registrationNumber manufacturer model currentMileage vin ownerId'
        : 'registrationNumber manufacturer model currentMileage ownerId';

    const quotations = await Quotation.find(filter)
      .populate({
        path: 'vehicleId',
        select: vehicleSelect,
        populate: { path: 'ownerId', select: ownerSelect },
      })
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

// @desc    Create a garage service invoice for a customer vehicle (BR-03)
// @route   POST /api/garage/invoices
// @access  Private (Verified Garage Only)
const createInvoice = async (req, res, next) => {
  try {
    // BRULE-01: Only verified active garages can issue official invoices
    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only verified and active garage partners can create invoices (BR-03, BRULE-01).',
      });
    }

    const {
      vehicleId,
      serviceRecordId,
      items,
      labourCost = 0,
      partsCost = 0,
      taxAmount = 0,
      discountAmount = 0,
      totalAmount,
      dueDate,
      notes,
      serviceDate,
      mileage,
      serviceType,
      technicianName,
      workPerformed,
      partsReplaced,
    } = req.body;

    if (!vehicleId || typeof vehicleId !== 'string' || !mongoose.Types.ObjectId.isValid(vehicleId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid vehicle ID is required.',
      });
    }

    const vehicle = await Vehicle.findById(vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        message: 'Vehicle not found.',
      });
    }

    // Strictly validate optional serviceRecordId when supplied (never guess or allow cross-garage/cross-vehicle links)
    let validatedServiceRecordId = null;
    let linkedServiceRecord = null;
    if (serviceRecordId !== undefined && serviceRecordId !== null && String(serviceRecordId).trim() !== '') {
      const rawRecordId = String(serviceRecordId).trim();
      if (!mongoose.Types.ObjectId.isValid(rawRecordId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid serviceRecordId format.',
        });
      }

      linkedServiceRecord = await ServiceRecord.findById(rawRecordId);
      if (!linkedServiceRecord) {
        return res.status(404).json({
          success: false,
          message: 'Referenced service record not found.',
        });
      }

      if (String(linkedServiceRecord.vehicleId) !== String(vehicle._id)) {
        return res.status(400).json({
          success: false,
          message: 'Referenced service record does not belong to the selected vehicle.',
        });
      }

      if (!linkedServiceRecord.garageId || String(linkedServiceRecord.garageId) !== String(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Referenced service record does not belong to your garage.',
        });
      }

      if (linkedServiceRecord.recordSource !== 'verified_garage') {
        return res.status(400).json({
          success: false,
          message: 'Only verified garage service records can be linked to an official invoice.',
        });
      }

      validatedServiceRecordId = linkedServiceRecord._id;
    }

    // Validate required structured service fields for QR-importable invoices
    const effectiveServiceDateRaw =
      serviceDate !== undefined && serviceDate !== null && String(serviceDate).trim() !== ''
        ? serviceDate
        : linkedServiceRecord?.serviceDate;
    const parsedServiceDate = effectiveServiceDateRaw ? new Date(effectiveServiceDateRaw) : null;
    if (!parsedServiceDate || Number.isNaN(parsedServiceDate.getTime())) {
      return res.status(400).json({
        success: false,
        message: 'Valid serviceDate is required for verified service invoices.',
      });
    }

    const effectiveMileageRaw =
      mileage !== undefined && mileage !== null && mileage !== ''
        ? mileage
        : linkedServiceRecord?.mileage;
    const parsedMileage =
      effectiveMileageRaw !== undefined && effectiveMileageRaw !== null && effectiveMileageRaw !== ''
        ? Number(effectiveMileageRaw)
        : NaN;
    if (!Number.isFinite(parsedMileage) || parsedMileage < 0) {
      return res.status(400).json({
        success: false,
        message: 'Valid non-negative mileage is required.',
      });
    }

    const normalizedServiceType = String(
      serviceType !== undefined && serviceType !== null && String(serviceType).trim() !== ''
        ? serviceType
        : linkedServiceRecord?.serviceType || ''
    ).trim();
    if (!normalizedServiceType) {
      return res.status(400).json({
        success: false,
        message: 'Service type is required.',
      });
    }

    const normalizedWorkPerformed = String(
      workPerformed !== undefined && workPerformed !== null && String(workPerformed).trim() !== ''
        ? workPerformed
        : linkedServiceRecord?.workPerformed || ''
    ).trim();
    if (!normalizedWorkPerformed) {
      return res.status(400).json({
        success: false,
        message: 'Work performed summary is required.',
      });
    }

    const normalizedTechnicianName = String(
      technicianName !== undefined && technicianName !== null
        ? technicianName
        : linkedServiceRecord?.technicianName || ''
    ).trim();

    let sanitizedPartsReplaced = [];
    if (Array.isArray(partsReplaced)) {
      sanitizedPartsReplaced = partsReplaced
        .map((entry) => (typeof entry === 'string' ? entry.trim() : String(entry ?? '').trim()))
        .filter(Boolean);
    } else if (typeof partsReplaced === 'string' && partsReplaced.trim()) {
      sanitizedPartsReplaced = partsReplaced
        .split(/[\n,]+/)
        .map((entry) => entry.trim())
        .filter(Boolean);
    } else if (linkedServiceRecord && Array.isArray(linkedServiceRecord.partsReplaced)) {
      sanitizedPartsReplaced = linkedServiceRecord.partsReplaced
        .map((entry) => String(entry).trim())
        .filter(Boolean);
    }

    const parsedLabour = Number(labourCost);
    const parsedParts = Number(partsCost);
    const parsedTax = Number(taxAmount);
    const parsedDiscount = Number(discountAmount);

    if (
      !Number.isFinite(parsedLabour) || parsedLabour < 0 ||
      !Number.isFinite(parsedParts) || parsedParts < 0 ||
      !Number.isFinite(parsedTax) || parsedTax < 0 ||
      !Number.isFinite(parsedDiscount) || parsedDiscount < 0
    ) {
      return res.status(400).json({
        success: false,
        message: 'Invoice cost fields must be valid non-negative numbers.',
      });
    }

    const finalTotal =
      totalAmount !== undefined && totalAmount !== null && totalAmount !== ''
        ? Number(totalAmount)
        : parsedLabour + parsedParts + parsedTax - parsedDiscount;

    if (!Number.isFinite(finalTotal) || finalTotal < 0) {
      return res.status(400).json({
        success: false,
        message: 'Total amount must be a non-negative number.',
      });
    }

    let parsedDueDate = null;
    if (dueDate) {
      const candidateDate = new Date(dueDate);
      if (Number.isNaN(candidateDate.getTime())) {
        return res.status(400).json({
          success: false,
          message: 'Invalid due date format.',
        });
      }
      parsedDueDate = candidateDate;
    }

    const sanitizedItems = Array.isArray(items)
      ? items
          .filter((item) => item && typeof item.description === 'string' && item.description.trim())
          .map((item) => {
            const quantity = Math.max(1, Number(item.quantity) || 1);
            const unitPrice = Math.max(0, Number(item.unitPrice) || 0);
            const itemTotal =
              item.total !== undefined && Number.isFinite(Number(item.total)) && Number(item.total) >= 0
                ? Number(item.total)
                : quantity * unitPrice;
            return {
              description: item.description.trim(),
              quantity,
              unitPrice,
              total: itemTotal,
            };
          })
      : [];

    const invoiceNumber = `INV-${new Date().getFullYear()}-${Date.now().toString().slice(-5)}${Math.floor(10 + Math.random() * 90)}`;

    const invoice = await GarageInvoice.create({
      garageId: req.user._id,
      vehicleId: vehicle._id,
      serviceRecordId: validatedServiceRecordId,
      serviceDate: parsedServiceDate,
      mileage: parsedMileage,
      serviceType: normalizedServiceType,
      technicianName: normalizedTechnicianName,
      workPerformed: normalizedWorkPerformed,
      partsReplaced: sanitizedPartsReplaced,
      invoiceNumber,
      items: sanitizedItems,
      labourCost: parsedLabour,
      partsCost: parsedParts,
      taxAmount: parsedTax,
      discountAmount: parsedDiscount,
      totalAmount: finalTotal,
      dueDate: parsedDueDate,
      notes: notes ? String(notes).trim() : '',
    });

    await AuditLog.create({
      action: 'GARAGE_INVOICE_CREATED',
      vehicleId: vehicle._id,
      actorId: req.user._id,
      actorRole: req.user.role,
      actorName: req.user.displayName || req.user.fullName,
      status: 'success',
      details: {
        invoiceId: invoice._id,
        invoiceNumber: invoice.invoiceNumber,
        totalAmount: invoice.totalAmount,
      },
    });

    // Auto-notify vehicle owner of the newly issued service invoice (BR-03, BR-04, FR-06)
    if (vehicle.ownerId) {
      try {
        const garageName =
          req.user.workshopName || req.user.displayName || req.user.fullName || 'Verified Workshop';
        const ownerUser = await resolveRecipientUser(vehicle.ownerId);

        await createUserNotification({
          userId: vehicle.ownerId,
          userDoc: ownerUser,
          vehicleId: vehicle._id,
          title: 'Service Invoice Issued',
          message: `${garageName} has issued service invoice (${invoice.invoiceNumber}) for your ${vehicle.manufacturer} ${vehicle.model} (${vehicle.registrationNumber}). Total Amount: LKR ${finalTotal.toLocaleString()}.`,
          type: 'invoice',
          priority: 'high',
          source: 'service',
          dueDate: invoice.dueDate,
          relatedServiceRecordId: invoice.serviceRecordId || null,
          relatedEntity: { kind: 'invoice', id: invoice._id },
          preferenceCategory: 'serviceReminders',
          notificationModel: Notification,
        });

        if (ownerUser?.email) {
          const allowInvoiceEmail = await shouldSendEmailNotification(
            vehicle.ownerId,
            'serviceEmails',
            ownerUser
          );
          if (allowInvoiceEmail) {
            await dispatchEmailSafely(
              () =>
                sendInvoiceEmail({
                  to: ownerUser.email,
                  ownerName: ownerUser.fullName || ownerUser.displayName || '',
                  vehicleReg: vehicle.registrationNumber,
                  vehicleMakeModel: [vehicle.manufacturer, vehicle.model].filter(Boolean).join(' '),
                  garageName,
                  invoiceNumber: invoice.invoiceNumber,
                  invoiceDate: invoice.serviceDate || invoice.issueDate || invoice.createdAt,
                  dueDate: invoice.dueDate,
                  totalAmount: invoice.totalAmount,
                  serviceType: invoice.serviceType || '',
                }),
              'InvoiceIssued'
            );
          }
        }
      } catch (notifErr) {
        console.warn('[Invoice Owner Notification]:', notifErr.message);
      }
    }

    return res.status(201).json({
      success: true,
      message: 'Service invoice created successfully.',
      data: {
        invoice,
      },
    });
  } catch (error) {
    if (error && error.code === 11000 && error.keyPattern?.serviceRecordId) {
      return res.status(409).json({
        success: false,
        message: 'This service record is already linked to another invoice.',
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

// @desc    Get all invoices created by this garage (BR-03)
// @route   GET /api/garage/invoices
// @access  Private (Verified Garage Only)
const getInvoices = async (req, res, next) => {
  try {
    const invoices = await GarageInvoice.find({ garageId: req.user._id })
      .populate('vehicleId', 'registrationNumber manufacturer model currentMileage vin')
      .populate('serviceRecordId', 'serviceType mileage serviceDate')
      .sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: invoices.length,
      data: {
        invoices,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get customer vehicles associated with this verified garage (BR-03, tenant-scoped, zero N+1)
// @route   GET /api/garage/customer-vehicles
// @access  Private (Active Garage Only)
const getGarageCustomerVehicles = async (req, res, next) => {
  try {
    if (!req.user || req.user.role !== 'garage' || req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only active, verified garage partners can access garage customer vehicles.',
      });
    }

    const garageId = req.user._id;

    // Fetch ONLY relations owned by THIS garage in 3 batched queries (eliminates platform-wide scan & N+1)
    const [garageServices, invoiceVehicleIds, quotationVehicleIds] = await Promise.all([
      ServiceRecord.find({ garageId })
        .select('vehicleId serviceType serviceDate totalCost verificationStatus mileage garageName createdAt')
        .sort({ serviceDate: -1, createdAt: -1 }),
      GarageInvoice.distinct('vehicleId', { garageId }),
      Quotation.distinct('vehicleId', { garageId }),
    ]);

    const relatedVehicleIdSet = new Set();
    const latestServiceByVehicleId = new Map();
    const serviceCountByVehicleId = new Map();

    for (const sr of garageServices) {
      if (!sr || !sr.vehicleId) continue;
      const vid = String(sr.vehicleId);
      relatedVehicleIdSet.add(vid);
      serviceCountByVehicleId.set(vid, (serviceCountByVehicleId.get(vid) || 0) + 1);
      if (!latestServiceByVehicleId.has(vid)) {
        latestServiceByVehicleId.set(vid, {
          serviceType: sr.serviceType,
          serviceDate: sr.serviceDate,
          totalCost: sr.totalCost,
          verificationStatus: sr.verificationStatus,
          mileage: sr.mileage,
          garageName: sr.garageName,
        });
      }
    }

    for (const vid of invoiceVehicleIds || []) {
      if (vid) relatedVehicleIdSet.add(String(vid));
    }
    for (const vid of quotationVehicleIds || []) {
      if (vid) relatedVehicleIdSet.add(String(vid));
    }

    const relatedVehicleIds = Array.from(relatedVehicleIdSet);
    if (relatedVehicleIds.length === 0) {
      return res.status(200).json({
        success: true,
        count: 0,
        data: [],
        vehicles: [],
        stats: {
          vehiclesServiced: 0,
          verifiedVehicles: 0,
          pendingOwnerLink: 0,
          serviceDue: 0,
        },
      });
    }

    const vehicles = await Vehicle.find({ _id: { $in: relatedVehicleIds } })
      .populate('ownerId', 'fullName displayName')
      .sort({ updatedAt: -1 });

    const vehicleList = vehicles.map((v) => {
      const vid = String(v._id);
      const ownerObj = v.ownerId && typeof v.ownerId === 'object'
        ? {
            _id: v.ownerId._id,
            fullName: v.ownerId.fullName,
            displayName: v.ownerId.displayName || v.ownerId.fullName,
          }
        : null;

      return {
        _id: v._id,
        id: v._id,
        registrationNumber: v.registrationNumber,
        manufacturer: v.manufacturer,
        model: v.model,
        manufacturingYear: v.manufacturingYear,
        vehicleType: v.vehicleType || '',
        fuelType: v.fuelType || '',
        transmission: v.transmission || '',
        color: v.color || '',
        currentMileage: v.currentMileage,
        ownerId: ownerObj,
        status: v.status || 'Active',
        serviceCount: serviceCountByVehicleId.get(vid) || 0,
        latestService: latestServiceByVehicleId.get(vid) || null,
      };
    });

    const verifiedCount = vehicleList.filter((v) => Boolean(v.ownerId)).length;
    const pendingOwnerCount = vehicleList.filter((v) => !v.ownerId).length;
    const serviceDueCount = vehicleList.filter((v) => (v.currentMileage || 0) > 40000).length;

    return res.status(200).json({
      success: true,
      count: vehicleList.length,
      data: vehicleList,
      vehicles: vehicleList,
      stats: {
        vehiclesServiced: vehicleList.length,
        verifiedVehicles: verifiedCount,
        pendingOwnerLink: pendingOwnerCount,
        serviceDue: serviceDueCount,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Create an operating or vehicle-linked expense (BR-03, Figma Add Expense)
// @route   POST /api/garage/expenses
// @access  Private (Garage Only)
const createGarageExpense = async (req, res, next) => {
  try {
    const {
      expenseDate,
      category,
      title,
      description,
      vendor,
      reference,
      amount,
      paymentMethod = 'Debit card',
      paymentStatus = 'Paid',
      vehicleId,
      serviceRecordId,
      notes,
      receiptUrl = '',
    } = req.body;

    if (!category || !title || amount === undefined || amount === null || !expenseDate) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields: category, title, amount, and expenseDate.',
      });
    }

    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      return res.status(400).json({
        success: false,
        message: 'Expense amount must be a non-negative number.',
      });
    }

    const parsedExpenseDate = new Date(expenseDate);
    if (Number.isNaN(parsedExpenseDate.getTime())) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid expense date.',
      });
    }

    let validatedServiceRecordId = null;
    if (serviceRecordId !== undefined && serviceRecordId !== null && String(serviceRecordId).trim() !== '') {
      if (!mongoose.Types.ObjectId.isValid(serviceRecordId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid service record ID format.',
        });
      }
      validatedServiceRecordId = serviceRecordId;
    }

    let ownerId = null;
    let targetVehicleId = null;

    if (vehicleId !== undefined && vehicleId !== null && String(vehicleId).trim() !== '') {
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
          message: 'Vehicle not found.',
        });
      }

      targetVehicleId = vehicle._id;
      ownerId = vehicle.ownerId || null;
    }

    const expense = await Expense.create({
      vehicleId: targetVehicleId,
      ownerId,
      garageId: req.user._id,
      serviceRecordId: validatedServiceRecordId,
      category: String(category).trim(),
      title: String(title).trim(),
      description: description ? String(description).trim() : (reference ? `Ref: ${reference}` : ''),
      amount: parsedAmount,
      expenseDate: parsedExpenseDate,
      vendor: vendor ? String(vendor).trim() : '',
      paymentMethod: paymentMethod ? String(paymentMethod).trim() : '',
      receiptUrl: receiptUrl ? String(receiptUrl).trim() : '',
      notes: notes ? String(notes).trim() : '',
      source: 'manual',
    });

    await AuditLog.create({
      action: 'GARAGE_EXPENSE_RECORDED',
      vehicleId: targetVehicleId,
      actorId: req.user._id,
      actorRole: req.user.role,
      actorName: req.user.displayName || req.user.fullName,
      status: 'success',
      details: {
        expenseId: expense._id,
        category: expense.category,
        amount: expense.amount,
        vendor: expense.vendor,
      },
    });

    return res.status(201).json({
      success: true,
      message: 'Expense recorded successfully.',
      data: {
        expense,
      },
    });
  } catch (error) {
    next(error);
  }
};

const buildGarageExpenseFilter = (user) => {
  if (user?.role === 'admin') {
    return {};
  }
  return {
    garageId: user?._id,
  };
};

// @desc    Get garage operating and vehicle expenses
// @route   GET /api/garage/expenses
// @access  Private (Active Garage & Admin)
const getGarageExpenses = async (req, res, next) => {
  try {
    const filter = buildGarageExpenseFilter(req.user);
    const expenses = await Expense.find(filter)
      .populate('vehicleId', 'registrationNumber manufacturer model')
      .sort({ expenseDate: -1, createdAt: -1 })
      .limit(50);

    return res.status(200).json({
      success: true,
      count: expenses.length,
      data: {
        expenses,
      },
    });
  } catch (error) {
    next(error);
  }
};

const buildGarageAuditLogFilter = (user) => {
  if (user?.role === 'admin') {
    return {};
  }
  return {
    actorId: user?._id,
    actorRole: 'garage',
  };
};

// @desc    Get audit trail logs for verified garage
// @route   GET /api/garage/audit-logs
// @access  Private (Active Garage & Admin)
const getGarageAuditLogs = async (req, res, next) => {
  try {
    const filter = buildGarageAuditLogFilter(req.user);
    const logs = await AuditLog.find(filter)
      .populate('vehicleId', 'registrationNumber manufacturer model')
      .populate('actorId', 'fullName email displayName role')
      .sort({ createdAt: -1 })
      .limit(50);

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

// @desc    Get verified garage profile details (BR-03, Figma Profile)
// @route   GET /api/garage/profile
// @access  Private (Garage Only)
const getGarageProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id).select('-password');
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'Garage user not found.',
      });
    }

    const canonicalWorkshopName =
      user.workshopName || user.displayName || user.fullName || '';
    const canonicalBusinessRegNumber =
      user.businessRegNumber || user.businessRegistrationNumber || '';

    return res.status(200).json({
      success: true,
      data: {
        profile: {
          id: user._id,
          fullName: user.fullName || '',
          displayName: user.displayName || canonicalWorkshopName,
          workshopName: canonicalWorkshopName,
          email: user.email,
          phone: user.phone || '',
          role: 'Garage administrator',
          status: user.status || 'pending',
          accreditationNumber: user.accreditationNumber || '',
          garageIdentifier: user.accreditationNumber || '',
          validThrough: '',
          registrationType: 'Verified Garage Partner',
          businessRegNumber: canonicalBusinessRegNumber,
          businessRegistrationNumber: canonicalBusinessRegNumber,
          city: user.city || '',
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update verified garage profile
// @route   PUT /api/garage/profile
// @access  Private (Garage Only)
const updateGarageProfile = async (req, res, next) => {
  try {
    const {
      fullName,
      displayName,
      workshopName,
      businessRegNumber,
      businessRegistrationNumber,
      phone,
      city,
    } = req.body;
    const user = await User.findById(req.user._id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'Garage profile not found.',
      });
    }

    if (fullName) user.fullName = String(fullName).trim();
    if (displayName) user.displayName = String(displayName).trim();
    if (workshopName) {
      user.workshopName = String(workshopName).trim();
      if (!displayName) user.displayName = user.workshopName;
    }
    const incomingBrn = businessRegNumber ?? businessRegistrationNumber;
    if (incomingBrn !== undefined) {
      user.businessRegNumber = String(incomingBrn).trim();
    }
    if (phone) user.phone = String(phone).trim();
    if (city !== undefined) user.city = String(city).trim();

    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Profile updated successfully.',
      data: {
        user: {
          id: user._id,
          fullName: user.fullName,
          displayName: user.displayName,
          workshopName: user.workshopName || user.displayName || '',
          businessRegNumber: user.businessRegNumber || '',
          accreditationNumber: user.accreditationNumber || '',
          email: user.email,
          phone: user.phone,
          city: user.city,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// Build strict tenant-scoped document visibility filter for Garage Documents listing
const buildGarageDocumentFilter = (user) => {
  if (user && user.role === 'admin') {
    return {};
  }
  return {
    uploadedBy: user._id,
    source: 'verified_garage',
  };
};

// Minimized document DTO for Garage UI (strictly excludes Owner PII and unrelated user metadata)
const formatGarageDocumentSummary = (doc) => {
  const vehicleObj =
    doc.vehicleId && typeof doc.vehicleId === 'object' && doc.vehicleId._id
      ? {
          _id: doc.vehicleId._id,
          registrationNumber: doc.vehicleId.registrationNumber || '',
          manufacturer: doc.vehicleId.manufacturer || '',
          model: doc.vehicleId.model || '',
          manufacturingYear: doc.vehicleId.manufacturingYear || null,
        }
      : null;

  return {
    _id: doc._id,
    title: doc.title,
    documentType: doc.documentType,
    description: doc.description || '',
    fileName: doc.fileName,
    originalName: doc.originalName || '',
    fileUrl: doc.fileUrl,
    mimeType: doc.mimeType || '',
    fileSize: doc.fileSize || 0,
    issueDate: doc.issueDate || null,
    expiryDate: doc.expiryDate || null,
    source: doc.source,
    verificationStatus: doc.verificationStatus,
    notes: doc.notes || '',
    createdAt: doc.createdAt,
    vehicle: vehicleObj,
  };
};

// @desc    Get Garage-scoped verified documents created/uploaded by this garage
// @route   GET /api/garage/documents
// @access  Private (Active Verified Garage & Admin)
const getGarageDocuments = async (req, res, next) => {
  try {
    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only verified and active garage partners can access garage documents.',
      });
    }

    const filter = buildGarageDocumentFilter(req.user);

    const docs = await VehicleDocument.find(filter)
      .select(
        'title documentType description fileName originalName fileUrl mimeType fileSize issueDate expiryDate source verificationStatus notes createdAt vehicleId'
      )
      .populate('vehicleId', 'registrationNumber manufacturer model manufacturingYear')
      .sort({ createdAt: -1 });

    const documents = docs.map(formatGarageDocumentSummary);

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

// Build strict creator-scoped visibility filter for Garage share-links listing
const buildGarageShareLinkFilter = (user) => {
  if (user && user.role === 'admin') {
    return {};
  }
  return {
    createdBy: user._id,
  };
};

// Minimized ShareLink DTO for Garage UI (strictly excludes tokenHash, raw tokens, passcodeHash, recipientEmail, and Owner PII)
const formatGarageShareLinkSummary = (link) => {
  const vehicleObj =
    link.vehicleId && typeof link.vehicleId === 'object' && link.vehicleId._id
      ? {
          _id: link.vehicleId._id,
          registrationNumber: link.vehicleId.registrationNumber || '',
          manufacturer: link.vehicleId.manufacturer || '',
          model: link.vehicleId.model || '',
          manufacturingYear: link.vehicleId.manufacturingYear || null,
        }
      : null;

  return {
    _id: link._id,
    vehicle: vehicleObj,
    permissionLevel: link.permissionLevel,
    allowedSections: Array.isArray(link.allowedSections) ? link.allowedSections : [],
    status: link.status,
    expiresAt: link.expiresAt || null,
    viewCount: typeof link.viewCount === 'number' ? link.viewCount : 0,
    maxViews: typeof link.maxViews === 'number' ? link.maxViews : null,
    lastAccessedAt: link.lastAccessedAt || null,
    revokedAt: link.revokedAt || null,
    createdAt: link.createdAt,
  };
};

// @desc    Get Garage-scoped share links created by this garage
// @route   GET /api/garage/share-links
// @access  Private (Active Verified Garage & Admin)
const getGarageShareLinks = async (req, res, next) => {
  try {
    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only verified and active garage partners can access garage share links.',
      });
    }

    const filter = buildGarageShareLinkFilter(req.user);

    // Synchronize expired active links within the caller's scope before listing
    await ShareLink.updateMany(
      {
        ...filter,
        status: 'active',
        expiresAt: { $lte: new Date() },
      },
      {
        $set: { status: 'expired' },
      }
    );

    const links = await ShareLink.find(filter)
      .select(
        'vehicleId permissionLevel allowedSections status expiresAt viewCount maxViews lastAccessedAt revokedAt createdAt'
      )
      .populate('vehicleId', 'registrationNumber manufacturer model manufacturingYear')
      .sort({ createdAt: -1 });

    const shareLinks = links.map(formatGarageShareLinkSummary);

    return res.status(200).json({
      success: true,
      count: shareLinks.length,
      data: {
        shareLinks,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Revoke an active share link created by this garage (creator-scoped)
// @route   PATCH /api/garage/share-links/:id/revoke
// @access  Private (Active Verified Garage Creator & Admin)
const revokeGarageShareLink = async (req, res, next) => {
  try {
    if (req.user.role === 'garage' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only verified and active garage partners can revoke share links.',
      });
    }

    const { id } = req.params;
    if (!id || typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid share link ID format.',
      });
    }

    const shareLink = await ShareLink.findById(id).populate(
      'vehicleId',
      'registrationNumber manufacturer model manufacturingYear'
    );
    if (!shareLink) {
      return res.status(404).json({
        success: false,
        message: 'Share link not found.',
      });
    }

    if (
      req.user.role !== 'admin' &&
      (!shareLink.createdBy || String(shareLink.createdBy) !== String(req.user._id))
    ) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You can only revoke share links you created.',
      });
    }

    if (shareLink.status === 'active' && shareLink.expiresAt && shareLink.expiresAt <= new Date()) {
      shareLink.status = 'expired';
      await shareLink.save();
      return res.status(400).json({
        success: false,
        message: 'Cannot revoke an expired share link.',
      });
    }

    if (shareLink.status !== 'active') {
      return res.status(400).json({
        success: false,
        message: `Cannot revoke share link with status "${shareLink.status}". Only active links can be revoked.`,
      });
    }

    shareLink.status = 'revoked';
    shareLink.revokedAt = new Date();
    await shareLink.save();

    await AuditLog.create({
      action: 'GARAGE_SHARE_LINK_REVOKED',
      vehicleId:
        shareLink.vehicleId && shareLink.vehicleId._id
          ? shareLink.vehicleId._id
          : shareLink.vehicleId,
      actorId: req.user._id,
      actorRole: req.user.role,
      actorName: req.user.displayName || req.user.fullName,
      status: 'success',
      details: {
        shareLinkId: shareLink._id,
      },
    });

    return res.status(200).json({
      success: true,
      message: 'Share link revoked successfully.',
      data: {
        shareLink: formatGarageShareLinkSummary(shareLink),
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getGarageDashboardStats,
  getGarageRecords,
  createQuotation,
  buildGarageQuotationFilter,
  getQuotations,
  createInvoice,
  getInvoices,
  getGarageCustomerVehicles,
  createGarageExpense,
  buildGarageExpenseFilter,
  getGarageExpenses,
  buildGarageAuditLogFilter,
  getGarageAuditLogs,
  buildGarageDocumentFilter,
  getGarageDocuments,
  buildGarageShareLinkFilter,
  getGarageShareLinks,
  revokeGarageShareLink,
  getGarageProfile,
  updateGarageProfile,
};
