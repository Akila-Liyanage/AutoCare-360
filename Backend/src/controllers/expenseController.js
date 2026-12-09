const mongoose = require('mongoose');
const Expense = require('../models/Expense');
const Vehicle = require('../models/Vehicle');
const ServiceRecord = require('../models/ServiceRecord');

// Shared authorization guard for expense update/delete mutations
const authorizeExpenseMutation = (user, expense, vehicle, action = 'modify') => {
  if (!user || !user.role) {
    return {
      allowed: false,
      status: 403,
      message: 'Access denied. Authentication required.',
    };
  }

  if (user.role === 'admin') {
    return { allowed: true };
  }

  if (user.role === 'owner') {
    if (expense.garageId) {
      return {
        allowed: false,
        status: 403,
        message: `Access denied. Vehicle owners cannot ${action} garage-owned expenses.`,
      };
    }

    if (!expense.vehicleId) {
      return {
        allowed: false,
        status: 403,
        message: `Access denied. You do not have permission to ${action} this expense.`,
      };
    }

    if (!vehicle) {
      return {
        allowed: false,
        status: 404,
        message: 'Associated vehicle record not found.',
      };
    }

    if (!vehicle.ownerId || String(vehicle.ownerId) !== String(user._id)) {
      return {
        allowed: false,
        status: 403,
        message: `Access denied. You do not have permission to ${action} expenses for this vehicle.`,
      };
    }

    return { allowed: true };
  }

  if (user.role === 'garage') {
    if (user.status !== 'active') {
      return {
        allowed: false,
        status: 403,
        message: 'Garage account is not active.',
      };
    }

    if (!expense.garageId || String(expense.garageId) !== String(user._id)) {
      return {
        allowed: false,
        status: 403,
        message: `Access denied. Garages can only ${action} their own expenses.`,
      };
    }

    return { allowed: true };
  }

  return {
    allowed: false,
    status: 403,
    message: `Access denied. You do not have permission to ${action} this expense.`,
  };
};

// @desc    Create / Log a new expense
// @route   POST /api/expenses or POST /api/vehicles/:vehicleId/expenses
// @access  Private (Owner Only)
const createExpense = async (req, res, next) => {
  try {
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

    const isOwner = req.user.role === 'owner';

    // Role and ownership authorization: only vehicle owners (for their own vehicle) or admins may log vehicle expenses here
    if (isOwner) {
      if (!vehicle.ownerId || String(vehicle.ownerId) !== String(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You can only log expenses for vehicles you own.',
        });
      }
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only vehicle owners or administrators can log vehicle expenses on this endpoint.',
      });
    }

    const {
      category,
      title,
      description,
      amount,
      expenseDate,
      vendor,
      paymentMethod,
      receiptUrl,
      serviceRecordId,
      notes,
    } = req.body;

    // Validate required fields
    if (!category || !String(category).trim() || !title || !String(title).trim() || amount === undefined || amount === null || !expenseDate) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields: category, title, amount, and expenseDate.',
      });
    }

    const parsedAmount = Number(amount);
    if (isNaN(parsedAmount) || parsedAmount < 0) {
      return res.status(400).json({
        success: false,
        message: 'Expense amount must be a non-negative number.',
      });
    }

    const parsedDate = new Date(expenseDate);
    if (isNaN(parsedDate.getTime())) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid expense date.',
      });
    }

    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    if (parsedDate > endOfToday) {
      return res.status(400).json({
        success: false,
        message: 'Expense date cannot be in the future.',
      });
    }

    // Determine provenance source and validate service record association if supplied
    let source = 'manual';
    let linkedServiceRecordId = null;

    if (serviceRecordId) {
      if (!mongoose.Types.ObjectId.isValid(serviceRecordId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid service record ID format.',
        });
      }

      const serviceRecord = await ServiceRecord.findById(serviceRecordId);
      if (!serviceRecord) {
        return res.status(404).json({
          success: false,
          message: 'Linked service record not found.',
        });
      }

      if (serviceRecord.vehicleId.toString() !== vehicle._id.toString()) {
        return res.status(400).json({
          success: false,
          message: 'Service record does not belong to the specified vehicle.',
        });
      }

      source = 'service_record';
      linkedServiceRecordId = serviceRecord._id;
    }

    const expense = await Expense.create({
      vehicleId: vehicle._id,
      ownerId: vehicle.ownerId,
      serviceRecordId: linkedServiceRecordId,
      category: String(category).trim(),
      title: String(title).trim(),
      description: description ? String(description).trim() : '',
      amount: parsedAmount,
      expenseDate: parsedDate,
      vendor: vendor ? String(vendor).trim() : '',
      paymentMethod: paymentMethod ? String(paymentMethod).trim() : '',
      receiptUrl: receiptUrl ? String(receiptUrl).trim() : '',
      source,
      notes: notes ? String(notes).trim() : '',
    });

    return res.status(201).json({
      success: true,
      message: 'Expense logged successfully.',
      data: {
        expense,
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

// @desc    Get all expenses for a vehicle (sorted by date descending)
// @route   GET /api/vehicles/:vehicleId/expenses or GET /api/expenses?vehicleId=...
// @access  Private (Owner tenant protected)
const getVehicleExpenses = async (req, res, next) => {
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

    // Role-based tenant isolation
    const queryFilter = { vehicleId: targetVehicleId };

    if (req.user.role === 'owner') {
      if (!vehicle.ownerId || vehicle.ownerId.toString() !== req.user._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You do not have permission to view expenses for this vehicle.',
        });
      }
      // Owners see vehicle expenses (excluding internal garage-only operating expenses)
      queryFilter.garageId = null;
    } else if (req.user.role === 'garage') {
      if (req.user.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'Garage account is not active.',
        });
      }
      // Garages may ONLY view expenses created by and belonging to their own garage
      queryFilter.garageId = req.user._id;
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view expenses for this vehicle.',
      });
    }

    const expenses = await Expense.find(queryFilter).sort({
      expenseDate: -1,
      createdAt: -1,
    });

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

// @desc    Get a single expense by ID
// @route   GET /api/expenses/:id
// @access  Private (Owner tenant protected)
const getExpenseById = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid expense ID format.',
      });
    }

    const expense = await Expense.findById(id);
    if (!expense) {
      return res.status(404).json({
        success: false,
        message: 'Expense record not found.',
      });
    }

    const vehicle =
      expense.vehicleId && mongoose.Types.ObjectId.isValid(expense.vehicleId)
        ? await Vehicle.findById(expense.vehicleId)
        : null;

    if (req.user.role === 'owner') {
      if (expense.garageId) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You do not have permission to view garage-owned expenses.',
        });
      }
      if (!vehicle) {
        return res.status(404).json({
          success: false,
          message: 'Associated vehicle record not found.',
        });
      }
      if (!vehicle.ownerId || vehicle.ownerId.toString() !== req.user._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You do not have permission to view this expense.',
        });
      }
    } else if (req.user.role === 'garage') {
      if (req.user.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'Garage account is not active.',
        });
      }
      if (!expense.garageId || String(expense.garageId) !== String(req.user._id)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Garages can only view expenses belonging to their own workshop.',
        });
      }
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view this expense.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        expense,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update an existing expense
// @route   PATCH /api/expenses/:id
// @access  Private (Owner tenant protected)
const updateExpense = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid expense ID format.',
      });
    }

    if (req.params.vehicleId && !mongoose.Types.ObjectId.isValid(req.params.vehicleId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    const expense = await Expense.findById(id);
    if (!expense) {
      return res.status(404).json({
        success: false,
        message: 'Expense record not found.',
      });
    }

    if (req.params.vehicleId && String(expense.vehicleId || '') !== String(req.params.vehicleId)) {
      return res.status(404).json({
        success: false,
        message: 'Expense record not found.',
      });
    }

    const vehicle =
      expense.vehicleId && mongoose.Types.ObjectId.isValid(expense.vehicleId)
        ? await Vehicle.findById(expense.vehicleId)
        : null;

    const authResult = authorizeExpenseMutation(req.user, expense, vehicle, 'modify');
    if (!authResult.allowed) {
      return res.status(authResult.status).json({
        success: false,
        message: authResult.message,
      });
    }

    // Prevent changing immutable security fields
    if (
      req.body.vehicleId !== undefined &&
      String(req.body.vehicleId || '') !== String(expense.vehicleId || '')
    ) {
      return res.status(400).json({
        success: false,
        message: 'Vehicle association cannot be modified once an expense is created.',
      });
    }

    if (
      req.body.ownerId !== undefined &&
      String(req.body.ownerId || '') !== String(expense.ownerId || '')
    ) {
      return res.status(400).json({
        success: false,
        message: 'Expense ownership cannot be modified directly.',
      });
    }

    if (
      req.body.garageId !== undefined &&
      String(req.body.garageId || '') !== String(expense.garageId || '')
    ) {
      return res.status(400).json({
        success: false,
        message: 'Garage ownership cannot be modified directly.',
      });
    }

    if (
      req.body.serviceRecordId !== undefined &&
      String(req.body.serviceRecordId || '') !== String(expense.serviceRecordId || '')
    ) {
      return res.status(400).json({
        success: false,
        message: 'Linked service record association cannot be modified directly.',
      });
    }

    if (req.body.source && req.body.source !== expense.source) {
      return res.status(400).json({
        success: false,
        message: 'Expense source provenance cannot be modified.',
      });
    }

    // Validate and update fields
    if (req.body.category !== undefined) {
      if (!String(req.body.category).trim()) {
        return res.status(400).json({ success: false, message: 'Expense category cannot be empty.' });
      }
      expense.category = String(req.body.category).trim();
    }

    if (req.body.title !== undefined) {
      if (!String(req.body.title).trim()) {
        return res.status(400).json({ success: false, message: 'Expense title cannot be empty.' });
      }
      expense.title = String(req.body.title).trim();
    }

    if (req.body.description !== undefined) {
      expense.description = String(req.body.description).trim();
    }

    if (req.body.amount !== undefined && req.body.amount !== null) {
      const parsed = Number(req.body.amount);
      if (isNaN(parsed) || parsed < 0) {
        return res.status(400).json({
          success: false,
          message: 'Expense amount must be a non-negative number.',
        });
      }
      expense.amount = parsed;
    }

    if (req.body.expenseDate !== undefined) {
      const d = new Date(req.body.expenseDate);
      if (isNaN(d.getTime())) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid expense date.',
        });
      }
      const endOfToday = new Date();
      endOfToday.setHours(23, 59, 59, 999);
      if (d > endOfToday) {
        return res.status(400).json({
          success: false,
          message: 'Expense date cannot be in the future.',
        });
      }
      expense.expenseDate = d;
    }

    if (req.body.vendor !== undefined) {
      expense.vendor = String(req.body.vendor).trim();
    }

    if (req.body.paymentMethod !== undefined) {
      expense.paymentMethod = String(req.body.paymentMethod).trim();
    }

    if (req.body.receiptUrl !== undefined) {
      expense.receiptUrl = String(req.body.receiptUrl).trim();
    }

    if (req.body.notes !== undefined) {
      expense.notes = String(req.body.notes).trim();
    }

    await expense.save();

    return res.status(200).json({
      success: true,
      message: 'Expense updated successfully.',
      data: {
        expense,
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

// @desc    Delete an expense (manual expenses only)
// @route   DELETE /api/expenses/:id
// @access  Private (Owner tenant protected)
const deleteExpense = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid expense ID format.',
      });
    }

    if (req.params.vehicleId && !mongoose.Types.ObjectId.isValid(req.params.vehicleId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid vehicle ID format.',
      });
    }

    const expense = await Expense.findById(id);
    if (!expense) {
      return res.status(404).json({
        success: false,
        message: 'Expense record not found.',
      });
    }

    if (req.params.vehicleId && String(expense.vehicleId || '') !== String(req.params.vehicleId)) {
      return res.status(404).json({
        success: false,
        message: 'Expense record not found.',
      });
    }

    const vehicle =
      expense.vehicleId && mongoose.Types.ObjectId.isValid(expense.vehicleId)
        ? await Vehicle.findById(expense.vehicleId)
        : null;

    const authResult = authorizeExpenseMutation(req.user, expense, vehicle, 'delete');
    if (!authResult.allowed) {
      return res.status(authResult.status).json({
        success: false,
        message: authResult.message,
      });
    }

    // Strict provenance protection: Prevent direct deletion of service_record-linked expenses
    if (expense.source === 'service_record') {
      return res.status(403).json({
        success: false,
        message: 'Service-linked expenses cannot be deleted directly. They are managed through the associated service record.',
      });
    }

    await expense.deleteOne();

    return res.status(200).json({
      success: true,
      message: 'Expense deleted successfully.',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get expense analytics summary for a vehicle
// @route   GET /api/vehicles/:vehicleId/expenses/summary
// @access  Private (Owner tenant protected)
const getExpenseSummary = async (req, res, next) => {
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

    // Role-based tenant isolation
    const summaryFilter = { vehicleId: targetVehicleId };

    if (req.user.role === 'owner') {
      if (!vehicle.ownerId || vehicle.ownerId.toString() !== req.user._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. You do not have permission to view expense summaries for this vehicle.',
        });
      }
      summaryFilter.garageId = null;
    } else if (req.user.role === 'garage') {
      if (req.user.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'Garage account is not active.',
        });
      }
      summaryFilter.garageId = req.user._id;
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You do not have permission to view expense summaries for this vehicle.',
      });
    }

    const expenses = await Expense.find(summaryFilter).sort({
      expenseDate: -1,
    });

    let totalExpense = 0;
    let serviceExpenseTotal = 0;
    let manualExpenseTotal = 0;

    const categoryTotals = {};
    const categoryCounts = {};
    const monthlyTotals = {};
    const monthlyCounts = {};

    for (const exp of expenses) {
      const amt = Number(exp.amount) || 0;
      totalExpense += amt;

      if (exp.source === 'service_record') {
        serviceExpenseTotal += amt;
      } else {
        manualExpenseTotal += amt;
      }

      // Category breakdown
      const cat = exp.category ? String(exp.category).trim() : 'Other';
      categoryTotals[cat] = (categoryTotals[cat] || 0) + amt;
      categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;

      // Monthly breakdown (YYYY-MM)
      if (exp.expenseDate) {
        const d = new Date(exp.expenseDate);
        if (!isNaN(d.getTime())) {
          const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          monthlyTotals[monthKey] = (monthlyTotals[monthKey] || 0) + amt;
          monthlyCounts[monthKey] = (monthlyCounts[monthKey] || 0) + 1;
        }
      }
    }

    const categoryBreakdown = Object.keys(categoryTotals).map((cat) => ({
      category: cat,
      total: categoryTotals[cat],
      count: categoryCounts[cat],
      percentage: totalExpense > 0 ? Number(((categoryTotals[cat] / totalExpense) * 100).toFixed(1)) : 0,
    }));

    const monthlyBreakdown = Object.keys(monthlyTotals)
      .sort((a, b) => b.localeCompare(a))
      .map((m) => ({
        month: m,
        total: monthlyTotals[m],
        count: monthlyCounts[m],
      }));

    return res.status(200).json({
      success: true,
      data: {
        summary: {
          totalExpense,
          totalExpenses: totalExpense,
          serviceExpenseTotal,
          manualExpenseTotal,
          expenseCount: expenses.length,
          categoryBreakdown,
          monthlyBreakdown,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createExpense,
  getVehicleExpenses,
  getExpenseById,
  updateExpense,
  deleteExpense,
  getExpenseSummary,
};
