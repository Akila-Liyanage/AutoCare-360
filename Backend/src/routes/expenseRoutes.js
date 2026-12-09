const express = require('express');
const router = express.Router({ mergeParams: true });
const {
  createExpense,
  getVehicleExpenses,
  getExpenseById,
  updateExpense,
  deleteExpense,
  getExpenseSummary,
} = require('../controllers/expenseController');
const { protect, authorize, requireActiveGarageIfGarage } = require('../middlewares/authMiddleware');

// All expense endpoints require an authenticated session, recognized role, and active garage status for garage callers
router.use(protect);
router.use(authorize('owner', 'garage', 'admin'));
router.use(requireActiveGarageIfGarage);

// Summary analytics endpoint (registered before /:id to prevent route shadowing)
router.get('/summary', getExpenseSummary);
router.get('/summary/:vehicleId', getExpenseSummary);

// Base endpoints for vehicle expense collection
router
  .route('/')
  .post(authorize('owner', 'admin'), createExpense)
  .get(getVehicleExpenses);

// Single expense item operations
router
  .route('/:id')
  .get(getExpenseById)
  .patch(authorize('owner', 'garage', 'admin'), updateExpense)
  .delete(authorize('owner', 'garage', 'admin'), deleteExpense);

module.exports = router;
