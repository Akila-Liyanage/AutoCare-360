'use strict';

/**
 * Fix 6 Automated Verification Suite (Tests Aâ€“T)
 * - ZERO live database connections or mutations (uses require.cache mocks + static source checks).
 * - Tests every security, tenant-isolation, ownership-transfer, health-query, share-cost,
 *   Secure Link copy, and Garage registration requirement in Fix 6.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '../../..');

const readText = (relPath) =>
  fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8').replace(/\r\n/g, '\n');

const makeRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
});

function loadWithMocks(controllerRelPath, mocks) {
  const fullPath = path.join(REPO_ROOT, controllerRelPath);
  const controllerDir = path.dirname(fullPath);
  const saved = [];

  for (const [relReq, mockExports] of Object.entries(mocks)) {
    const resolved = require.resolve(path.resolve(controllerDir, relReq));
    saved.push([resolved, require.cache[resolved]]);
    require.cache[resolved] = {
      id: resolved,
      filename: resolved,
      loaded: true,
      exports: mockExports,
    };
  }

  delete require.cache[require.resolve(fullPath)];
  const loaded = require(fullPath);

  loaded.__restore = () => {
    for (const [resolved, prev] of saved) {
      if (prev) require.cache[resolved] = prev;
      else delete require.cache[resolved];
    }
  };
  return loaded;
}

const results = [];
async function runTest(id, name, fn) {
  try {
    await fn();
    results.push({ id, name, status: 'PASS' });
    console.log(`[PASS] Test ${id}: ${name}`);
  } catch (err) {
    results.push({ id, name, status: 'FAIL', error: err.message });
    console.error(`[FAIL] Test ${id}: ${name}\n  -> ${err.message}`);
  }
}

(async () => {
  const GARAGE_A = '507f1f77bcf86cd799439011';
  const GARAGE_B = '507f1f77bcf86cd799439012';
  const OWNER_A = '507f1f77bcf86cd799439021';
  const OWNER_B = '507f1f77bcf86cd799439022';
  const VEHICLE_1 = '507f1f77bcf86cd799439031';
  const SERVICE_B = '507f1f77bcf86cd799439041';
  const EXPENSE_OWNER = '507f1f77bcf86cd799439051';
  const TRANSFER_1 = '507f1f77bcf86cd799439061';

  const makeChain = (rows) => ({
    populate() { return this; },
    select() { return this; },
    sort() { return Promise.resolve(rows); },
    then(resolve, reject) { return Promise.resolve(rows).then(resolve, reject); },
  });

  // ==========================================================
  // Tests A, B, C, D, E: Garage Dashboard & my-records isolation
  // ==========================================================
  let capturedServiceQuery = null;
  const allGarageServiceRecords = [
    {
      _id: '507f1f77bcf86cd799439101',
      garageId: GARAGE_A,
      garageName: 'Garage A Workshop',
      serviceType: 'Oil Change',
      totalCost: 15000,
      verificationStatus: 'verified',
      vehicleId: {
        _id: VEHICLE_1,
        registrationNumber: 'WP CAB-1001',
        manufacturer: 'Toyota',
        model: 'Prius',
        ownerId: { _id: OWNER_A, fullName: 'Owner A', displayName: 'Owner A' },
      },
    },
    {
      _id: '507f1f77bcf86cd799439102',
      garageId: GARAGE_B,
      garageName: 'Perera Auto Works',
      serviceType: 'Brake Service',
      totalCost: 28000,
      verificationStatus: 'verified',
      vehicleId: {
        _id: VEHICLE_1,
        registrationNumber: 'WP CAB-1001',
        manufacturer: 'Toyota',
        model: 'Prius',
        ownerId: { _id: OWNER_A, fullName: 'Owner A', displayName: 'Owner A' },
      },
    },
  ];

  const garageCtrl = loadWithMocks('Backend/src/controllers/garageController.js', {
    '../models/ServiceRecord': {
      find: (query) => {
        capturedServiceQuery = query;
        const filtered = allGarageServiceRecords.filter(
          (r) => query && query.garageId && String(r.garageId) === String(query.garageId)
        );
        return makeChain(filtered);
      },
    },
    '../models/Vehicle': {},
    '../models/User': {},
    '../models/Quotation': {},
    '../models/GarageInvoice': {},
    '../models/AuditLog': {},
    '../models/Expense': {},
    '../models/Notification': {},
    '../models/VehicleDocument': {},
    '../models/ShareLink': {},
  });

  // TEST A: Garage A dashboard sees only Garage A data
  await runTest('A', 'Garage A dashboard sees ONLY Garage A records (strict garageId === req.user._id)', async () => {
    capturedServiceQuery = null;
    const res = makeRes();
    await garageCtrl.getGarageDashboardStats(
      { user: { _id: GARAGE_A, role: 'garage', status: 'active', displayName: 'Garage A Workshop', email: 'a@garage.lk' } },
      res,
      (e) => { throw e; }
    );
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(capturedServiceQuery, { garageId: GARAGE_A });
    assert.strictEqual(res.body.data.records.length, 1);
    assert.strictEqual(res.body.data.records[0].garageName, 'Garage A Workshop');
    assert.strictEqual(res.body.data.records[0].customerEmail, undefined);
    assert.strictEqual(res.body.data.records[0].customerPhone, undefined);
  });

  // TEST B: garageName spoof cannot access Garage B data
  await runTest('B', 'Spoofing garageName/displayName to Garage B name cannot access Garage B data', async () => {
    capturedServiceQuery = null;
    const res = makeRes();
    await garageCtrl.getGarageDashboardStats(
      {
        query: { garageName: 'Perera Auto Works' },
        body: { garageName: 'Perera Auto Works' },
        user: { _id: GARAGE_A, role: 'garage', status: 'active', displayName: 'Perera Auto Works', email: 'a@garage.lk' },
      },
      res,
      (e) => { throw e; }
    );
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(capturedServiceQuery, { garageId: GARAGE_A });
    assert.strictEqual(capturedServiceQuery.$or, undefined);
    assert.strictEqual(res.body.data.records.length, 1);
  });

  // TEST C: Special garage@gmail.com email cannot bypass tenant isolation
  await runTest('C', 'Special garage@gmail.com email cannot bypass tenant isolation', async () => {
    capturedServiceQuery = null;
    const res = makeRes();
    await garageCtrl.getGarageDashboardStats(
      { user: { _id: GARAGE_A, role: 'garage', status: 'active', email: 'garage@gmail.com', displayName: 'Perera Auto Works' } },
      res,
      (e) => { throw e; }
    );
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(capturedServiceQuery, { garageId: GARAGE_A });
    assert.strictEqual(res.body.data.records.length, 1);
  });

  // TEST D: Pending Garage blocked from dashboard & private endpoints
  await runTest('D', 'Pending Garage blocked (403) on dashboard and my-records', async () => {
    const res1 = makeRes();
    await garageCtrl.getGarageDashboardStats(
      { user: { _id: GARAGE_A, role: 'garage', status: 'pending', email: 'pending@garage.lk' } },
      res1,
      (e) => { throw e; }
    );
    assert.strictEqual(res1.statusCode, 403);

    const res2 = makeRes();
    await garageCtrl.getGarageRecords(
      { user: { _id: GARAGE_A, role: 'garage', status: 'pending', email: 'pending@garage.lk' } },
      res2,
      (e) => { throw e; }
    );
    assert.strictEqual(res2.statusCode, 403);
  });

  // TEST E: Garage A my-records excludes Garage B
  await runTest('E', 'Garage A my-records queries strictly by garageId and excludes Garage B', async () => {
    capturedServiceQuery = null;
    const res = makeRes();
    await garageCtrl.getGarageRecords(
      { user: { _id: GARAGE_A, role: 'garage', status: 'active', email: 'garage@gmail.com', displayName: 'Perera Auto Works' } },
      res,
      (e) => { throw e; }
    );
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(capturedServiceQuery, { garageId: GARAGE_A });
    assert.strictEqual(res.body.data.records.length, 1);
  });

  garageCtrl.__restore();

  // ==========================================================
  // Test F: Garage cannot read unrelated Owner expense
  // ==========================================================
  let capturedExpenseQuery = null;
  const expenseCtrl = loadWithMocks('Backend/src/controllers/expenseController.js', {
    '../models/Expense': {
      find: (query) => {
        capturedExpenseQuery = query;
        return { sort: () => Promise.resolve([]) };
      },
      findById: async (id) =>
        String(id) === EXPENSE_OWNER
          ? { _id: EXPENSE_OWNER, vehicleId: VEHICLE_1, ownerId: OWNER_A, garageId: null, amount: 5000 }
          : null,
    },
    '../models/Vehicle': {
      findById: async (id) => (String(id) === VEHICLE_1 ? { _id: VEHICLE_1, ownerId: OWNER_A } : null),
    },
    '../models/ServiceRecord': {},
  });

  await runTest('F', 'Garage cannot read unrelated Owner expense via GET /:id, GET /, or GET /summary', async () => {
    const resSingle = makeRes();
    await expenseCtrl.getExpenseById(
      { params: { id: EXPENSE_OWNER }, user: { _id: GARAGE_A, role: 'garage', status: 'active' } },
      resSingle,
      (e) => { throw e; }
    );
    assert.strictEqual(resSingle.statusCode, 403);

    capturedExpenseQuery = null;
    const resList = makeRes();
    await expenseCtrl.getVehicleExpenses(
      { params: { vehicleId: VEHICLE_1 }, query: {}, user: { _id: GARAGE_A, role: 'garage', status: 'active' } },
      resList,
      (e) => { throw e; }
    );
    assert.strictEqual(resList.statusCode, 200);
    assert.strictEqual(String(capturedExpenseQuery.garageId), GARAGE_A);

    capturedExpenseQuery = null;
    const resSummary = makeRes();
    await expenseCtrl.getExpenseSummary(
      { params: { vehicleId: VEHICLE_1 }, query: {}, user: { _id: GARAGE_A, role: 'garage', status: 'active' } },
      resSummary,
      (e) => { throw e; }
    );
    assert.strictEqual(resSummary.statusCode, 200);
    assert.strictEqual(String(capturedExpenseQuery.garageId), GARAGE_A);
  });

  expenseCtrl.__restore();

  // ==========================================================
  // Test G: Garage vehicle response omits unnecessary Owner contact data
  // ==========================================================
  let capturedPopulateSelect = null;
  const vehicleCtrl = loadWithMocks('Backend/src/controllers/vehicleController.js', {
    '../models/Vehicle': {
      findById: () => ({
        populate: async (_path, selectStr) => {
          capturedPopulateSelect = selectStr;
          return {
            _id: VEHICLE_1,
            registrationNumber: 'WP CAB-1001',
            ownerId: { _id: OWNER_A, fullName: 'Owner A', displayName: 'Owner A' },
          };
        },
      }),
    },
    '../models/AuditLog': {},
  });

  await runTest('G', 'GET /vehicles/:id for Garage omits Owner email/phone and blocks pending Garage', async () => {
    const resPending = makeRes();
    await vehicleCtrl.getVehicleById(
      { params: { id: VEHICLE_1 }, user: { _id: GARAGE_A, role: 'garage', status: 'pending' } },
      resPending,
      (e) => { throw e; }
    );
    assert.strictEqual(resPending.statusCode, 403);

    capturedPopulateSelect = null;
    const resActive = makeRes();
    await vehicleCtrl.getVehicleById(
      { params: { id: VEHICLE_1 }, user: { _id: GARAGE_A, role: 'garage', status: 'active' } },
      resActive,
      (e) => { throw e; }
    );
    assert.strictEqual(resActive.statusCode, 200);
    assert(!capturedPopulateSelect.includes('email'), 'Garage populate must NOT include owner email');
    assert(!capturedPopulateSelect.includes('phone'), 'Garage populate must NOT include owner phone');
  });

  vehicleCtrl.__restore();

  // ==========================================================
  // Tests H & P: Health score authorization + VehicleDocument real schema query
  // ==========================================================
  let capturedDocQuery = null;
  const healthCtrl = loadWithMocks('Backend/src/controllers/healthController.js', {
    '../models/Vehicle': {
      findById: async (id) =>
        String(id) === VEHICLE_1
          ? {
              _id: VEHICLE_1,
              ownerId: OWNER_A,
              registrationNumber: 'WP CAB-1001',
              manufacturer: 'Toyota',
              model: 'Prius',
              manufacturingYear: 2021,
              vin: 'JTDKN3DU0A0123456',
              currentMileage: 50000,
            }
          : null,
    },
    '../models/ServiceRecord': {
      exists: async ({ garageId }) => (String(garageId) === GARAGE_A ? { _id: '1' } : null),
      find: () => ({ sort: async () => [] }),
    },
    '../models/Quotation': {
      exists: async () => null,
    },
    '../models/GarageInvoice': {
      exists: async () => null,
    },
    '../models/VehicleDocument': {
      find: async (query) => {
        capturedDocQuery = query;
        return [
          { _id: 'doc1', vehicleId: VEHICLE_1, expiryDate: new Date(Date.now() + 86400000 * 60) },
          { _id: 'doc2', vehicleId: VEHICLE_1, expiryDate: null },
          { _id: 'doc3', vehicleId: VEHICLE_1, expiryDate: new Date(Date.now() - 86400000 * 10) }, // expired
        ];
      },
    },
  });

  await runTest('H', 'Unrelated Garage and pending Garage cannot read vehicle health score (403)', async () => {
    const resUnrelated = makeRes();
    await healthCtrl.getVehicleHealthScore(
      { params: { id: VEHICLE_1 }, user: { _id: GARAGE_B, role: 'garage', status: 'active' } },
      resUnrelated,
      (e) => { throw e; }
    );
    assert.strictEqual(resUnrelated.statusCode, 403);

    const resPending = makeRes();
    await healthCtrl.getVehicleHealthScore(
      { params: { id: VEHICLE_1 }, user: { _id: GARAGE_A, role: 'garage', status: 'pending' } },
      resPending,
      (e) => { throw e; }
    );
    assert.strictEqual(resPending.statusCode, 403);
  });

  await runTest('P', 'Health score queries VehicleDocument without nonexistent status and counts non-expired docs', async () => {
    capturedDocQuery = null;
    const resOwner = makeRes();
    await healthCtrl.getVehicleHealthScore(
      { params: { id: VEHICLE_1 }, user: { _id: OWNER_A, role: 'owner', status: 'active' } },
      resOwner,
      (e) => { throw e; }
    );
    assert.strictEqual(resOwner.statusCode, 200);
    assert.strictEqual(capturedDocQuery.status, undefined, 'Must NOT query nonexistent VehicleDocument.status');
    assert.strictEqual(String(capturedDocQuery.vehicleId), VEHICLE_1);
    // 2 valid (non-expired) documents * 5 = 10 compliance points
    assert.strictEqual(resOwner.body.data.confidenceBreakdown.complianceScore, 10);
  });

  healthCtrl.__restore();

  // ==========================================================
  // Test I: Unrelated Garage cannot GET another Garage's service record
  // ==========================================================
  const serviceCtrl = loadWithMocks('Backend/src/controllers/serviceController.js', {
    '../models/ServiceRecord': {
      findById: async (id) =>
        String(id) === SERVICE_B
          ? { _id: SERVICE_B, vehicleId: VEHICLE_1, garageId: GARAGE_B, recordSource: 'verified_garage' }
          : null,
    },
    '../models/Vehicle': {
      findById: async (id) => (String(id) === VEHICLE_1 ? { _id: VEHICLE_1, ownerId: OWNER_A } : null),
    },
    '../models/Expense': {},
    '../models/Notification': {},
    '../models/VehicleDocument': {},
    '../models/User': {},
  });

  await runTest('I', 'Unrelated Garage A cannot GET Garage B service record (403); Garage B allowed (200)', async () => {
    const resDenied = makeRes();
    await serviceCtrl.getServiceRecordById(
      { params: { id: SERVICE_B }, user: { _id: GARAGE_A, role: 'garage', status: 'active' } },
      resDenied,
      (e) => { throw e; }
    );
    assert.strictEqual(resDenied.statusCode, 403);

    const resAllowed = makeRes();
    await serviceCtrl.getServiceRecordById(
      { params: { id: SERVICE_B }, user: { _id: GARAGE_B, role: 'garage', status: 'active' } },
      resAllowed,
      (e) => { throw e; }
    );
    assert.strictEqual(resAllowed.statusCode, 200);
  });

  serviceCtrl.__restore();

  // ==========================================================
  // Test J: Pending Garage cannot use service upload (and Owner still allowed!)
  // ==========================================================
  const { requireActiveGarageIfGarage } = require(path.join(REPO_ROOT, 'Backend/src/middlewares/authMiddleware'));
  const serviceRoutesSrc = readText('Backend/src/routes/serviceRoutes.js');

  await runTest('J', 'Pending Garage blocked (403) before service upload while Owner passes through', async () => {
    assert(serviceRoutesSrc.includes('router.use(requireActiveGarageIfGarage);'), 'serviceRoutes must mount requireActiveGarageIfGarage');
    assert(serviceRoutesSrc.includes('files: 10'), 'serviceRoutes must preserve file count cap');

    let nextCalledPending = false;
    const resPending = makeRes();
    requireActiveGarageIfGarage({ user: { _id: GARAGE_A, role: 'garage', status: 'pending' } }, resPending, () => {
      nextCalledPending = true;
    });
    assert.strictEqual(nextCalledPending, false);
    assert.strictEqual(resPending.statusCode, 403);

    let nextCalledOwner = false;
    const resOwner = makeRes();
    requireActiveGarageIfGarage({ user: { _id: OWNER_A, role: 'owner', status: 'active' } }, resOwner, () => {
      nextCalledOwner = true;
    });
    assert.strictEqual(nextCalledOwner, true);
  });

  // ==========================================================
  // Tests K, L, M, N, O: Transfer revocation, ownerId sync, non-owner block, duplicate 409
  // ==========================================================
  let shareRevokeCall = null;
  let docUpdateCall = null;
  let expenseUpdateCall = null;
  let pendingTransferExists = false;
  let lookupRecipientUser = null;

  const mongoose = require(path.join(REPO_ROOT, 'Backend/node_modules/mongoose'));
  const origStartSession = mongoose.startSession;
  mongoose.startSession = async () => ({
    startTransaction() {},
    async commitTransaction() {},
    async abortTransaction() {},
    endSession() {},
  });

  const transferCtrl = loadWithMocks('Backend/src/controllers/transferController.js', {
    '../models/TransferRequest': {
      findOne: async () => (pendingTransferExists ? { _id: TRANSFER_1, status: 'pending' } : null),
      findById: async (id) =>
        String(id) === TRANSFER_1
          ? {
              _id: TRANSFER_1,
              vehicleId: VEHICLE_1,
              fromOwnerId: OWNER_A,
              toOwnerId: OWNER_B,
              recipientEmail: 'ownerb@example.com',
              status: 'pending',
              async save() { return this; },
            }
          : null,
      create: async (doc) => ({ _id: TRANSFER_1, ...doc }),
    },
    '../models/Vehicle': {
      findById: async (id) =>
        String(id) === VEHICLE_1
          ? { _id: VEHICLE_1, ownerId: OWNER_A, registrationNumber: 'WP CAB-1001', async save() { return this; } }
          : null,
    },
    '../models/User': {
      findOne: async () => lookupRecipientUser,
    },
    '../models/AuditLog': {
      create: async () => ({}),
    },
    '../models/ShareLink': {
      updateMany: async (filter, update) => {
        shareRevokeCall = { filter, update };
        return { modifiedCount: 2 };
      },
    },
    '../models/VehicleDocument': {
      updateMany: async (filter, update) => {
        docUpdateCall = { filter, update };
        return { modifiedCount: 3 };
      },
    },
    '../models/Expense': {
      updateMany: async (filter, update) => {
        expenseUpdateCall = { filter, update };
        return { modifiedCount: 4 };
      },
    },
  });

  // Tests K, L, M: Accepted transfer revokes ShareLinks + syncs VehicleDocument.ownerId & Expense.ownerId
  await runTest('K', 'Accepted transfer revokes all active ShareLinks for transferred vehicle', async () => {
    shareRevokeCall = null;
    docUpdateCall = null;
    expenseUpdateCall = null;
    const res = makeRes();
    await transferCtrl.acceptTransferRequest(
      {
        params: { id: TRANSFER_1 },
        user: { _id: OWNER_B, role: 'owner', status: 'active', email: 'ownerb@example.com', fullName: 'Owner B' },
      },
      res,
      (e) => { throw e; }
    );
    assert.strictEqual(res.statusCode, 200);
    assert(shareRevokeCall, 'ShareLink.updateMany must be called');
    assert.strictEqual(String(shareRevokeCall.filter.vehicleId), VEHICLE_1);
    assert.strictEqual(shareRevokeCall.filter.status, 'active');
    assert.strictEqual(shareRevokeCall.update.$set.status, 'revoked');
    assert(shareRevokeCall.update.$set.revokedAt instanceof Date, 'revokedAt timestamp must be set');
  });

  await runTest('L', 'Accepted transfer updates VehicleDocument.ownerId to new Owner for transferred vehicle only', () => {
    assert(docUpdateCall, 'VehicleDocument.updateMany must be called');
    assert.strictEqual(String(docUpdateCall.filter.vehicleId), VEHICLE_1);
    assert.strictEqual(String(docUpdateCall.update.$set.ownerId), OWNER_B);
  });

  await runTest('M', 'Accepted transfer updates Expense.ownerId to new Owner without modifying garageId', () => {
    assert(expenseUpdateCall, 'Expense.updateMany must be called');
    assert.strictEqual(String(expenseUpdateCall.filter.vehicleId), VEHICLE_1);
    assert.strictEqual(String(expenseUpdateCall.update.$set.ownerId), OWNER_B);
    assert.strictEqual(expenseUpdateCall.update.$set.garageId, undefined, 'Must NOT modify garageId');
  });

  // Test N: Non-owner recipient transfer blocked (on both create and accept)
  await runTest('N', 'Transfer to non-owner (garage/admin) blocked on create (400) and accept (403)', async () => {
    pendingTransferExists = false;
    lookupRecipientUser = { _id: GARAGE_A, role: 'garage', status: 'active', email: 'garage@lk.com' };
    const resCreate = makeRes();
    await transferCtrl.createTransferRequest(
      {
        params: { vehicleId: VEHICLE_1 },
        body: { recipientEmail: 'garage@lk.com' },
        user: { _id: OWNER_A, role: 'owner', status: 'active', email: 'ownera@example.com' },
      },
      resCreate,
      (e) => { throw e; }
    );
    assert.strictEqual(resCreate.statusCode, 400);

    const resAccept = makeRes();
    await transferCtrl.acceptTransferRequest(
      {
        params: { id: TRANSFER_1 },
        user: { _id: OWNER_B, role: 'garage', status: 'active', email: 'ownerb@example.com' },
      },
      resAccept,
      (e) => { throw e; }
    );
    assert.strictEqual(resAccept.statusCode, 403);
  });

  // Test O: Duplicate pending transfer returns 409 Conflict
  await runTest('O', 'Duplicate pending transfer for same vehicle returns 409 Conflict', async () => {
    pendingTransferExists = true;
    lookupRecipientUser = null;
    const resDup = makeRes();
    await transferCtrl.createTransferRequest(
      {
        params: { vehicleId: VEHICLE_1 },
        body: { recipientEmail: 'ownerb@example.com' },
        user: { _id: OWNER_A, role: 'owner', status: 'active', email: 'ownera@example.com' },
      },
      resDup,
      (e) => { throw e; }
    );
    assert.strictEqual(resDup.statusCode, 409);
  });

  mongoose.startSession = origStartSession;
  transferCtrl.__restore();

  // ==========================================================
  // Test Q: Shared service view uses totalCost (not nonexistent record.cost)
  // ==========================================================
  await runTest('Q', 'ShareLink public service serializer reads record.totalCost and preserves 0/null', () => {
    const shareCtrlSrc = readText('Backend/src/controllers/shareLinkController.js');
    assert(!shareCtrlSrc.includes('base.cost = record.cost;'), 'Must NOT use nonexistent record.cost');
    assert(shareCtrlSrc.includes('record.totalCost'), 'Must read record.totalCost');
    assert(shareCtrlSrc.includes('base.totalCost = resolvedTotalCost;'), 'Must expose totalCost on serialized record');
  });

  // ==========================================================
  // Test R: Secure Link copy never falls back to Mongo _id
  // ==========================================================
  await runTest('R', 'SecureLinkSharingPage never copies or links Mongo _id and shows security notice', () => {
    const secureLinkSrc = readText('Frontend/src/pages/sharing/SecureLinkSharingPage.tsx');
    assert(
      !secureLinkSrc.includes('/shared/vehicle/${selectedShareLink._id}'),
      'Must NEVER construct share URL using selectedShareLink._id'
    );
    assert(!secureLinkSrc.includes('fallbackSlug'), 'Must NEVER fall back to fabricated slug');
    assert(
      secureLinkSrc.includes('For security, the original share link is only shown when created.'),
      'Must display truthful one-time link security notice'
    );
    assert(
      secureLinkSrc.includes('disabled={!isLinkActive || !activeEphemeralUrl}'),
      'Copy button must be disabled unless a valid ephemeral share URL exists'
    );
  });

  // ==========================================================
  // Tests S & T: Garage registration persists workshop/business/city fields; Owner unchanged
  // ==========================================================
  let createdUserDoc = null;
  const authCtrl = loadWithMocks('Backend/src/controllers/authController.js', {
    '../models/User': {
      findOne: async () => null,
      create: async (payload) => {
        createdUserDoc = { _id: GARAGE_A, ...payload };
        return createdUserDoc;
      },
    },
    '../models/PasswordReset': {},
    '../services/emailService': {},
    '../config/env': { getJwtSecret: () => 'test-secret-key-for-fix6-verification-only-123456' },
  });

  await runTest('S', 'Garage registration sends and persists workshopName, businessRegNumber, and city', async () => {
    const regPageSrc = readText('Frontend/src/pages/auth/RegisterPage.tsx');
    const userModelSrc = readText('Backend/src/models/User.js');
    assert(regPageSrc.includes('workshopName: formData.workshopName.trim()'), 'RegisterPage must send workshopName');
    assert(regPageSrc.includes('businessRegNumber: formData.businessRegNumber.trim()'), 'RegisterPage must send businessRegNumber');
    assert(regPageSrc.includes('city: formData.city.trim()'), 'RegisterPage must send city');
    assert(userModelSrc.includes('workshopName:') && userModelSrc.includes('businessRegNumber:'), 'User schema must define canonical Garage fields');

    createdUserDoc = null;
    const resGarage = makeRes();
    await authCtrl.register(
      {
        body: {
          fullName: 'Kamal Silva',
          email: 'kamal@workshop.lk',
          phone: '0771234567',
          password: 'SecurePassword123',
          role: 'garage',
          workshopName: 'Silva Auto Care',
          businessRegNumber: 'PV-2026-9988',
          city: 'Kandy',
        },
      },
      resGarage,
      (e) => { throw e; }
    );
    assert.strictEqual(resGarage.statusCode, 201);
    assert.strictEqual(createdUserDoc.role, 'garage');
    assert.strictEqual(createdUserDoc.status, 'pending');
    assert.strictEqual(createdUserDoc.workshopName, 'Silva Auto Care');
    assert.strictEqual(createdUserDoc.businessRegNumber, 'PV-2026-9988');
    assert.strictEqual(createdUserDoc.city, 'Kandy');

    // Missing required garage fields rejected with 400
    const resBadGarage = makeRes();
    await authCtrl.register(
      {
        body: {
          fullName: 'Kamal Silva',
          email: 'kamal2@workshop.lk',
          phone: '0771234567',
          password: 'SecurePassword123',
          role: 'garage',
        },
      },
      resBadGarage,
      (e) => { throw e; }
    );
    assert.strictEqual(resBadGarage.statusCode, 400);
  });

  await runTest('T', 'Owner registration remains completely unaffected (active status, no garage fields required)', async () => {
    createdUserDoc = null;
    const resOwner = makeRes();
    await authCtrl.register(
      {
        body: {
          fullName: 'Nimal Perera',
          email: 'nimal@owner.lk',
          phone: '0779876543',
          password: 'SecurePassword123',
          role: 'owner',
        },
      },
      resOwner,
      (e) => { throw e; }
    );
    assert.strictEqual(resOwner.statusCode, 201);
    assert.strictEqual(createdUserDoc.role, 'owner');
    assert.strictEqual(createdUserDoc.status, 'active');
    assert.strictEqual(createdUserDoc.workshopName, undefined);
  });

  authCtrl.__restore();

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nFix 6 Verification Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) {
    process.exit(1);
  }
})();
