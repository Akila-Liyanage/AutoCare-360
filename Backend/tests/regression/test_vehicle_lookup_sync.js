'use strict';

/**
 * Vehicle Lookup & Owner-Garage Synchronization Regression Suite (Tests A–I)
 * - ZERO live database connections or mutations (in-memory mocks + static checks).
 * - Verifies:
 *   1) ISO 3779 17-char VIN & regional/JDM chassis number validation (e.g. NZT260-3184920)
 *   2) Space- and hyphen-insensitive exact registration & chassis matching (WP CBE-4812)
 *   3) Role authorization & PII minimization on GET /api/vehicles/lookup (Owner, Active Garage, Pending Garage, Admin)
 *   4) Garage Quotation, Service Record, and Invoice creation for newly registered vehicles
 *   5) Frontend Owner & Garage Portal synchronization checks
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const BACKEND_ROOT = path.join(REPO_ROOT, 'Backend');

const mongoose = require(path.join(BACKEND_ROOT, 'node_modules/mongoose'));
const vehicleIdUtil = require(path.join(BACKEND_ROOT, 'src/utils/vehicleIdentifier'));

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

const matchesMongoCondition = (doc, query) => {
  if (!query || typeof query !== 'object') return true;
  if (query.ownerId && String(doc.ownerId?._id || doc.ownerId) !== String(query.ownerId)) {
    return false;
  }
  if (Array.isArray(query.$or)) {
    return query.$or.some((branch) =>
      Object.entries(branch).every(([field, expected]) => {
        const val = doc[field];
        if (expected instanceof RegExp) {
          return typeof val === 'string' && expected.test(val);
        }
        return val === expected;
      })
    );
  }
  return Object.entries(query).every(([field, expected]) => {
    const val = doc[field];
    if (expected instanceof RegExp) return typeof val === 'string' && expected.test(val);
    return val === expected;
  });
};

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
  // TEST A: VIN & Chassis validation
  await runTest('A', 'isValidVinOrChassis accepts 17-char ISO VINs and JDM chassis numbers while rejecting invalid values', () => {
    assert.strictEqual(vehicleIdUtil.isValidVinOrChassis('JTDKN3DU0A0123456'), true);
    assert.strictEqual(vehicleIdUtil.isValidVinOrChassis('NZT260-3184920'), true);
    assert.strictEqual(vehicleIdUtil.isValidVinOrChassis('nzt260-3184920'), true);
    assert.strictEqual(vehicleIdUtil.isValidVinOrChassis('NHP10-23648102'), true);
    assert.strictEqual(vehicleIdUtil.isValidVinOrChassis('NZT2603184920'), true);

    assert.strictEqual(vehicleIdUtil.isValidVinOrChassis('JTDKN3DU0A012345O'), false, '17-char VIN with O must fail');
    assert.strictEqual(vehicleIdUtil.isValidVinOrChassis('12345'), false, 'Too short must fail');
    assert.strictEqual(vehicleIdUtil.isValidVinOrChassis('ABCDEFGHIJK'), false, 'Letters-only must fail');
    assert.strictEqual(vehicleIdUtil.isValidVinOrChassis('NZT260--3184920'), false, 'Double hyphen must fail');
    assert.strictEqual(vehicleIdUtil.isValidVinOrChassis(''), false);
  });

  // TEST B: Registration number space & hyphen insensitive exact matching
  await runTest('B', 'Registration matching handles spaces, hyphens, and case without partial-match leakage', () => {
    const storedVariants = ['WP CBE-4812', 'WP-CBE-4812', 'WPCBE4812', 'WP CBE 4812'];
    const queryVariants = [
      'WP CBE-4812',
      'wp cbe-4812',
      'WP-CBE-4812',
      'WP CBE 4812',
      'WPCBE4812',
      'WPCBE-4812',
      '  wp   cbe - 4812 ',
    ];

    for (const stored of storedVariants) {
      for (const q of queryVariants) {
        const res = vehicleIdUtil.buildVehicleIdentifierQuery(q);
        assert.strictEqual(res.valid, true, `Query "${q}" should be valid`);
        assert.strictEqual(
          matchesMongoCondition({ registrationNumber: stored, vin: 'NZT260-3184920' }, res.filter),
          true,
          `Query "${q}" must match stored "${stored}"`
        );
      }
    }

    // Must NOT match partial or extended plates
    for (const nonMatch of ['CBE-4812', 'WP CBE-481', 'WP CBE-48120', 'WP CBE-4813']) {
      const res = vehicleIdUtil.buildVehicleIdentifierQuery(nonMatch);
      assert.strictEqual(
        matchesMongoCondition({ registrationNumber: 'WP CBE-4812', vin: 'NZT260-3184920' }, res.filter),
        false,
        `Non-matching query "${nonMatch}" must NOT match "WP CBE-4812"`
      );
    }
  });

  // TEST C: Chassis number lookup handles hyphens and spaces
  await runTest('C', 'Chassis number lookup matches with or without hyphens/spaces', () => {
    const doc = { registrationNumber: 'WP CBE-4812', vin: 'NZT260-3184920' };
    for (const q of ['NZT260-3184920', 'nzt260-3184920', 'NZT2603184920', 'NZT260 3184920']) {
      const res = vehicleIdUtil.buildVehicleIdentifierQuery(q);
      assert.strictEqual(res.valid, true);
      assert.strictEqual(matchesMongoCondition(doc, res.filter), true, `Chassis query "${q}" must match`);
    }
  });

  // Shared fixtures for controller tests
  const OWNER_A_ID = new mongoose.Types.ObjectId();
  const OWNER_B_ID = new mongoose.Types.ObjectId();
  const GARAGE_ACTIVE_ID = new mongoose.Types.ObjectId();
  const GARAGE_PENDING_ID = new mongoose.Types.ObjectId();
  const PREMIO_ID = new mongoose.Types.ObjectId();

  const vehicleStore = [
    {
      _id: PREMIO_ID,
      ownerId: {
        _id: OWNER_A_ID,
        fullName: 'Nisith Akalanka',
        displayName: 'Nisith A.',
        email: 'nisith@example.com',
        phone: '0771234567',
      },
      registrationNumber: 'WP CBE-4812',
      vin: 'NZT260-3184920',
      manufacturer: 'Toyota',
      model: 'Premio G Superior',
      manufacturingYear: 2018,
      currentMileage: 64500,
      status: 'Active',
    },
  ];

  const vehicleCtrl = loadWithMocks('Backend/src/controllers/vehicleController.js', {
    '../models/Vehicle': {
      findOne: (query) => {
        const hit = vehicleStore.find((v) => matchesMongoCondition(v, query)) || null;
        return {
          select() {
            return Promise.resolve(hit);
          },
          populate() {
            return Promise.resolve(hit);
          },
          then(resolve, reject) {
            return Promise.resolve(hit).then(resolve, reject);
          },
        };
      },
      create: async (doc) => {
        const created = { _id: new mongoose.Types.ObjectId(), ...doc };
        vehicleStore.push(created);
        return created;
      },
    },
    '../models/AuditLog': { create: async () => ({}) },
  });

  // TEST D: createVehicle supports JDM chassis numbers and rejects separator-equivalent duplicates
  await runTest('D', 'createVehicle saves normalized registration & chassis numbers and blocks duplicate chassis (409)', async () => {
    const resCreate = makeRes();
    await vehicleCtrl.createVehicle(
      {
        user: { _id: OWNER_A_ID, role: 'owner' },
        body: {
          registrationNumber: '  wp   cbh - 9021 ',
          vin: ' nze161-7012345 ',
          manufacturer: 'Toyota',
          model: 'Axio',
          manufacturingYear: 2019,
          currentMileage: 42000,
        },
      },
      resCreate,
      (e) => { throw e; }
    );
    assert.strictEqual(resCreate.statusCode, 201);
    assert.strictEqual(resCreate.body.data.vehicle.registrationNumber, 'WP CBH-9021');
    assert.strictEqual(resCreate.body.data.vehicle.vin, 'NZE161-7012345');

    // Duplicate without hyphen must return 409
    const resDup = makeRes();
    await vehicleCtrl.createVehicle(
      {
        user: { _id: OWNER_A_ID, role: 'owner' },
        body: {
          registrationNumber: 'WP CBH-9022',
          vin: 'NZE1617012345',
          manufacturer: 'Toyota',
          model: 'Axio',
          manufacturingYear: 2019,
          currentMileage: 42000,
        },
      },
      resDup,
      (e) => { throw e; }
    );
    assert.strictEqual(resDup.statusCode, 409);
  });

  // TEST E: Active Garage lookup works across space/hyphen variants & chassis, with PII minimization
  await runTest('E', 'Active Garage lookup retrieves newly registered vehicle via plate variants & chassis without leaking Owner PII', async () => {
    for (const q of ['WP CBE-4812', 'WPCBE4812', 'WP-CBE-4812', 'wp cbe 4812', 'NZT260-3184920', 'NZT2603184920']) {
      const res = makeRes();
      await vehicleCtrl.lookupVehicle(
        {
          user: { _id: GARAGE_ACTIVE_ID, role: 'garage', status: 'active' },
          query: { regNumber: q },
        },
        res,
        (e) => { throw e; }
      );
      assert.strictEqual(res.statusCode, 200, `Expected 200 for query "${q}", got ${res.statusCode}`);
      const veh = res.body.data.vehicle;
      assert.strictEqual(String(veh._id), String(PREMIO_ID));
      assert.strictEqual(veh.registrationNumber, 'WP CBE-4812');
      assert.strictEqual(veh.vin, 'NZT260-3184920');
      assert.strictEqual(veh.ownerId.fullName, 'Nisith Akalanka');
      assert.strictEqual(veh.ownerId.email, undefined, 'Garage lookup must not leak owner email');
      assert.strictEqual(veh.ownerId.phone, undefined, 'Garage lookup must not leak owner phone');
    }

    // Newly registered vehicle in Test D is immediately discoverable by Active Garage
    const resNew = makeRes();
    await vehicleCtrl.lookupVehicle(
      {
        user: { _id: GARAGE_ACTIVE_ID, role: 'garage', status: 'active' },
        query: { regNumber: 'wpcbh9021' },
      },
      resNew,
      (e) => { throw e; }
    );
    assert.strictEqual(resNew.statusCode, 200);
    assert.strictEqual(resNew.body.data.vehicle.registrationNumber, 'WP CBH-9021');
  });

  // TEST F: Authorization preserved (Pending Garage 403, Owner tenant isolation)
  await runTest('F', 'Pending Garage blocked (403) and Owner lookup strictly isolated to own vehicles', async () => {
    const resPending = makeRes();
    await vehicleCtrl.lookupVehicle(
      {
        user: { _id: GARAGE_PENDING_ID, role: 'garage', status: 'pending' },
        query: { regNumber: 'WP CBE-4812' },
      },
      resPending,
      (e) => { throw e; }
    );
    assert.strictEqual(resPending.statusCode, 403);

    const resOwnerB = makeRes();
    await vehicleCtrl.lookupVehicle(
      {
        user: { _id: OWNER_B_ID, role: 'owner', status: 'active' },
        query: { regNumber: 'WP CBE-4812' },
      },
      resOwnerB,
      (e) => { throw e; }
    );
    assert.strictEqual(resOwnerB.statusCode, 404);

    const resOwnerA = makeRes();
    await vehicleCtrl.lookupVehicle(
      {
        user: { _id: OWNER_A_ID, role: 'owner', status: 'active' },
        query: { regNumber: 'WPCBE4812' },
      },
      resOwnerA,
      (e) => { throw e; }
    );
    assert.strictEqual(resOwnerA.statusCode, 200);
    assert.strictEqual(resOwnerA.body.data.vehicle.registrationNumber, 'WP CBE-4812');
  });

  vehicleCtrl.__restore();

  // TEST G & H: Garage quotation & invoice generation succeed for newly registered Premio
  const garageCtrl = loadWithMocks('Backend/src/controllers/garageController.js', {
    '../models/Vehicle': {
      findOne: async (query) => vehicleStore.find((v) => matchesMongoCondition(v, query)) || null,
      findById: async (id) => vehicleStore.find((v) => String(v._id) === String(id)) || null,
    },
    '../models/Quotation': {
      create: async (doc) => ({ _id: new mongoose.Types.ObjectId(), ...doc }),
    },
    '../models/GarageInvoice': {
      create: async (doc) => ({ _id: new mongoose.Types.ObjectId(), ...doc }),
    },
    '../models/ServiceRecord': {
      findById: async () => null,
    },
    '../models/AuditLog': { create: async () => ({}) },
    '../models/Notification': { create: async () => ({}) },
    '../models/User': {},
    '../models/Expense': {},
    '../models/VehicleDocument': {},
    '../models/ShareLink': {},
    '../services/notificationService': {
      createUserNotification: async () => ({}),
      shouldSendEmailNotification: async () => false,
      dispatchEmailSafely: async () => ({}),
      resolveRecipientUser: async () => null,
    },
  });

  await runTest('G', 'createQuotation resolves vehicle by space/hyphen-insensitive registration number', async () => {
    const resQuote = makeRes();
    await garageCtrl.createQuotation(
      {
        user: { _id: GARAGE_ACTIVE_ID, role: 'garage', status: 'active', fullName: 'Verified Garage' },
        body: {
          registrationNumber: 'WPCBE4812',
          items: [{ description: 'Oil Change', quantity: 1, unitPrice: 12000 }],
          totalAmount: 12000,
        },
      },
      resQuote,
      (e) => { throw e; }
    );
    assert.strictEqual(resQuote.statusCode, 201);
    assert.strictEqual(String(resQuote.body.data.quotation.vehicleId), String(PREMIO_ID));
  });

  await runTest('H', 'Active Garage completes invoice generation for newly registered vehicle; Pending Garage blocked (403)', async () => {
    const resInv = makeRes();
    await garageCtrl.createInvoice(
      {
        user: { _id: GARAGE_ACTIVE_ID, role: 'garage', status: 'active', fullName: 'Verified Garage' },
        body: {
          vehicleId: String(PREMIO_ID),
          serviceDate: '2026-12-22',
          mileage: 64500,
          serviceType: 'Routine Maintenance',
          workPerformed: 'Full periodic inspection and engine oil replacement',
          partsReplaced: ['Engine Oil 0W-20', 'Oil Filter'],
          partsCost: 14500,
          labourCost: 5500,
          taxAmount: 1600,
          totalAmount: 21600,
        },
      },
      resInv,
      (e) => { throw e; }
    );
    assert.strictEqual(resInv.statusCode, 201);
    assert.strictEqual(String(resInv.body.data.invoice.vehicleId), String(PREMIO_ID));
    assert(resInv.body.data.invoice.invoiceNumber.startsWith('INV-'));

    const resPendingInv = makeRes();
    await garageCtrl.createInvoice(
      {
        user: { _id: GARAGE_PENDING_ID, role: 'garage', status: 'pending' },
        body: {
          vehicleId: String(PREMIO_ID),
          serviceDate: '2026-12-22',
          mileage: 64500,
          serviceType: 'Routine Maintenance',
          workPerformed: 'Inspection',
          totalAmount: 5000,
        },
      },
      resPendingInv,
      (e) => { throw e; }
    );
    assert.strictEqual(resPendingInv.statusCode, 403);
  });

  garageCtrl.__restore();

  // TEST I: Frontend wiring checks
  await runTest('I', 'Garage Portal lookup & Invoice Generator pages integrate /vehicles/lookup cleanly', () => {
    const gvSrc = readText('Frontend/src/pages/garage/GarageVehiclesPage.tsx');
    const invSrc = readText('Frontend/src/pages/garage/InvoiceGeneratorPage.tsx');
    const addVehSrc = readText('Frontend/src/pages/vehicles/AddVehiclePage.tsx');
    const viewVehSrc = readText('Frontend/src/pages/vehicles/ViewVehiclePage.tsx');

    assert(gvSrc.includes('/vehicles/lookup?regNumber='), 'GarageVehiclesPage must support authorized /vehicles/lookup');
    assert(gvSrc.includes('/garage/invoices?regNumber='), 'GarageVehiclesPage must link verified vehicles to Invoice Generator');
    assert(invSrc.includes("searchParams.get('regNumber')"), 'InvoiceGeneratorPage must prefill and verify ?regNumber query param');
    assert(addVehSrc.includes('isValidVinOrChassis'), 'AddVehiclePage must accept both ISO VINs and chassis numbers');
    assert(viewVehSrc.includes('editRegistrationNumber'), 'ViewVehiclePage Edit modal must allow editing registrationNumber');
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nVehicle Lookup & Sync Verification Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) {
    process.exit(1);
  }
})();
