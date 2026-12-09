'use strict';

/**
 * Fix 4 Automated Verification Suite (Tests Aâ€“P)
 * - ZERO live database connections or mutations (uses in-memory mocks + static source checks).
 * - Verifies:
 *   1) Garage Vehicle Details response shape + fake fallback removal
 *   2) Garage Quotations customer-vehicles lookup, local filtering, error handling, & status authorization
 *   3) Admin User Management mock/fake-success/password/seed fixes + backend ID validation, regex escaping, & self-guards
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const REPO_ROOT = path.resolve(__dirname, '../../..');

const readText = (relPath) =>
  fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8').replace(/\r\n/g, '\n');

const makeRes = () => {
  const res = {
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
  };
  return res;
};

// Load a backend controller with mocked Mongoose models (zero live DB usage)
// Injects mocks into require.cache so lazy require(...) calls inside functions also resolve to mocks.
function loadWithMocks(controllerRelPath, mocks) {
  const fullPath = path.join(REPO_ROOT, controllerRelPath);
  const controllerDir = path.dirname(fullPath);
  const savedEntries = [];

  for (const [relReq, mockExports] of Object.entries(mocks)) {
    const resolved = require.resolve(path.resolve(controllerDir, relReq));
    savedEntries.push([resolved, require.cache[resolved]]);
    require.cache[resolved] = {
      id: resolved,
      filename: resolved,
      loaded: true,
      exports: mockExports,
    };
  }

  delete require.cache[require.resolve(fullPath)];
  const loaded = require(fullPath);

  // Restore cache entries after consumer is finished via returned cleanup if needed,
  // or keep active for the mocked controller instance (re-replaced on next loadWithMocks call).
  loaded.__restoreMocks = () => {
    for (const [resolved, prev] of savedEntries) {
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
  const garageVehicleDetailsSrc = readText('Frontend/src/pages/garage/GarageVehicleDetailsPage.tsx');
  const quotationPageSrc = readText('Frontend/src/pages/garage/GenerateQuotationPage.tsx');
  const adminPageSrc = readText('Frontend/src/pages/admin/AdminUserManagementPage.tsx');
  const quotationModelSrc = readText('Backend/src/models/Quotation.js');

  // TEST A: Garage Vehicle Details reads data.records
  await runTest('A', 'Garage Vehicle Details parses data.records from GET /services', () => {
    assert(
      garageVehicleDetailsSrc.includes('sRes.data?.data?.records'),
      'Must read sRes.data?.data?.records from GET /services?vehicleId=...'
    );
    const recordsIdx = garageVehicleDetailsSrc.indexOf('sRes.data?.data?.records');
    const legacyIdx = garageVehicleDetailsSrc.indexOf('sRes.data?.data?.serviceRecords');
    assert(recordsIdx > -1 && (legacyIdx === -1 || recordsIdx < legacyIdx), 'data.records must take precedence');
    assert(
      garageVehicleDetailsSrc.includes('setServicesError'),
      'Must expose truthful services load error state'
    );
  });

  // TEST B: Garage Vehicle Details fake fallbacks removed
  await runTest('B', 'Garage Vehicle Details removes hardcoded fake person/contact/date/workshop fallbacks', () => {
    const forbidden = [
      'Chathura Perera',
      'owner@gmail.com',
      '+94 77 112 2334',
      '21 Sep 2026',
      '21 Dec 2026',
      'Perera Auto Works',
      'Unlike version descriptions',
      '45000',
      "'CP'",
      "'Pearl White'",
    ];
    for (const token of forbidden) {
      assert(
        !garageVehicleDetailsSrc.includes(token),
        `Forbidden fake fallback still present in GarageVehicleDetailsPage.tsx: ${token}`
      );
    }
  });

  // TEST C: Garage Quotations uses /garage/customer-vehicles once on mount
  await runTest('C', 'Garage Quotations loads /garage/customer-vehicles once on mount without /garage/vehicles', () => {
    assert(
      !quotationPageSrc.includes("'/garage/vehicles'") && !quotationPageSrc.includes('"/garage/vehicles"'),
      'Must NOT call nonexistent /garage/vehicles endpoint'
    );
    assert(
      quotationPageSrc.includes("api.get('/garage/customer-vehicles')"),
      'Must fetch customer vehicles from /garage/customer-vehicles'
    );
    assert(
      !quotationPageSrc.includes('}, [vehicleReg]);'),
      'Initial data load effect must NOT depend on [vehicleReg] (no per-keystroke network calls)'
    );
  });

  // TEST D: Garage Quotations local filtering & selectedVehicleId sync
  await runTest('D', 'Garage Quotations filters locally and clears stale selectedVehicleId on mismatch', () => {
    assert(
      quotationPageSrc.includes('filteredVehicleOptions'),
      'Must filter loaded customer vehicles locally via filteredVehicleOptions'
    );
    assert(
      quotationPageSrc.includes("setSelectedVehicleId('')"),
      'Must clear selectedVehicleId when typed registration does not match a known vehicle'
    );
  });

  // TEST E: Garage Quotations removes alert() and Garage accept/decline buttons
  await runTest('E', 'Garage Quotations replaces alert() with inline feedback and removes Garage accept/decline actions', () => {
    assert(!/\balert\s*\(/.test(quotationPageSrc), 'Must NOT use browser alert()');
    assert(
      !quotationPageSrc.includes("handleUpdateQuotationStatus(q._id!, 'accepted')") &&
        !quotationPageSrc.includes("handleUpdateQuotationStatus(selectedQuotation._id!, 'accepted')") &&
        !quotationPageSrc.includes("handleUpdateQuotationStatus(selectedQuotation._id!, 'declined')"),
      'Garage UI must NOT trigger accepted/declined status updates'
    );
    assert(
      quotationPageSrc.includes("newStatus: 'draft' | 'sent' | 'cancelled' | 'expired'"),
      'handleUpdateQuotationStatus must restrict Garage transitions in TypeScript'
    );
  });

  // Setup mocked vehicleController for Tests Fâ€“I
  const GARAGE_ID = '507f1f77bcf86cd799439011';
  const OTHER_GARAGE_ID = '507f1f77bcf86cd799439012';
  const OWNER_ID = '507f1f77bcf86cd799439021';
  const VEHICLE_ID = '507f1f77bcf86cd799439031';
  const QUOTATION_ID = '507f1f77bcf86cd799439041';

  const makeMockQuotationController = (initialStatus = 'sent') => {
    let saved = false;
    const quotationDoc = {
      _id: QUOTATION_ID,
      quotationNumber: 'QT-1001',
      garageId: GARAGE_ID,
      vehicleId: VEHICLE_ID,
      totalAmount: 25000,
      status: initialStatus,
      async save() {
        saved = true;
        return this;
      },
    };
    const vehicleDoc = {
      _id: VEHICLE_ID,
      ownerId: OWNER_ID,
      manufacturer: 'Toyota',
      model: 'Prius',
      registrationNumber: 'WP CAB-1234',
    };
    const controller = loadWithMocks('Backend/src/controllers/vehicleController.js', {
      '../models/Vehicle': {
        findById: async (id) => (String(id) === VEHICLE_ID ? vehicleDoc : null),
      },
      '../models/Quotation': {
        findById: async (id) => (String(id) === QUOTATION_ID ? quotationDoc : null),
      },
      '../models/Notification': {
        create: async () => ({}),
      },
      '../models/AuditLog': {
        create: async () => ({}),
      },
    });
    return { controller, quotationDoc, wasSaved: () => saved };
  };

  // TEST F: Garage cannot mark quotation accepted
  await runTest('F', 'Backend blocks Garage from setting quotation status to accepted (403)', async () => {
    const { controller, quotationDoc, wasSaved } = makeMockQuotationController('sent');
    const req = {
      params: { id: QUOTATION_ID },
      body: { status: 'accepted' },
      user: { _id: GARAGE_ID, role: 'garage', status: 'active' },
    };
    const res = makeRes();
    await controller.updateQuotationStatus(req, res, (err) => {
      throw err;
    });
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(wasSaved(), false);
    assert.strictEqual(quotationDoc.status, 'sent');
  });

  // TEST G: Garage cannot mark quotation declined
  await runTest('G', 'Backend blocks Garage from setting quotation status to declined (403)', async () => {
    const { controller, quotationDoc, wasSaved } = makeMockQuotationController('sent');
    const req = {
      params: { id: QUOTATION_ID },
      body: { status: 'declined' },
      user: { _id: GARAGE_ID, role: 'garage', status: 'active' },
    };
    const res = makeRes();
    await controller.updateQuotationStatus(req, res, (err) => {
      throw err;
    });
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(wasSaved(), false);
    assert.strictEqual(quotationDoc.status, 'sent');
  });

  // TEST H: Garage can update own quotation to sent/cancelled; cross-garage blocked
  await runTest('H', 'Backend allows Garage own sent/cancelled updates (200) and blocks other garages (403)', async () => {
    const { controller, quotationDoc, wasSaved } = makeMockQuotationController('draft');
    const res1 = makeRes();
    await controller.updateQuotationStatus(
      {
        params: { id: QUOTATION_ID },
        body: { status: 'sent' },
        user: { _id: GARAGE_ID, role: 'garage', status: 'active' },
      },
      res1,
      (err) => {
        throw err;
      }
    );
    assert.strictEqual(res1.statusCode, 200);
    assert.strictEqual(wasSaved(), true);
    assert.strictEqual(quotationDoc.status, 'sent');

    const res2 = makeRes();
    await controller.updateQuotationStatus(
      {
        params: { id: QUOTATION_ID },
        body: { status: 'cancelled' },
        user: { _id: GARAGE_ID, role: 'garage', status: 'active' },
      },
      res2,
      (err) => {
        throw err;
      }
    );
    assert.strictEqual(res2.statusCode, 200);
    assert.strictEqual(quotationDoc.status, 'cancelled');

    const resOther = makeRes();
    await controller.updateQuotationStatus(
      {
        params: { id: QUOTATION_ID },
        body: { status: 'sent' },
        user: { _id: OTHER_GARAGE_ID, role: 'garage', status: 'active' },
      },
      resOther,
      (err) => {
        throw err;
      }
    );
    assert.strictEqual(resOther.statusCode, 403);
  });

  // TEST I: Owner accept/decline flow preserved; Owner cannot set sent/cancelled
  await runTest('I', 'Backend preserves Owner accept/decline (200) and blocks Owner sent/cancelled (403)', async () => {
    const { controller, quotationDoc } = makeMockQuotationController('sent');
    const resAccept = makeRes();
    await controller.updateQuotationStatus(
      {
        params: { id: QUOTATION_ID },
        body: { status: 'accepted' },
        user: { _id: OWNER_ID, role: 'owner', fullName: 'Vehicle Owner' },
      },
      resAccept,
      (err) => {
        throw err;
      }
    );
    assert.strictEqual(resAccept.statusCode, 200);
    assert.strictEqual(quotationDoc.status, 'accepted');

    const resCancel = makeRes();
    await controller.updateQuotationStatus(
      {
        params: { id: QUOTATION_ID },
        body: { status: 'cancelled' },
        user: { _id: OWNER_ID, role: 'owner', fullName: 'Vehicle Owner' },
      },
      resCancel,
      (err) => {
        throw err;
      }
    );
    assert.strictEqual(resCancel.statusCode, 403);
  });

  // TEST J: Admin User Management removes MOCK_* runtime fallbacks & initializes empty
  await runTest('J', 'Admin User Management removes MOCK_* fallbacks and shows real error/retry UI', () => {
    const forbiddenMocks = [
      'MOCK_ADMIN_USERS',
      'MOCK_USER_ANALYTICS',
      'MOCK_ROLE_DISTRIBUTION',
      'MOCK_STATUS_DISTRIBUTION',
      'MOCK_VEHICLE_OWNERSHIP_DISTRIBUTION',
      'MOCK_DUMMY_VEHICLES_MAP',
      'MOCK_GROWTH_TRENDS',
      './adminUserData',
      'WP CAB-8899',
    ];
    for (const token of forbiddenMocks) {
      assert(!adminPageSrc.includes(token), `Mock fallback still present in AdminUserManagementPage.tsx: ${token}`);
    }
    assert(adminPageSrc.includes('useState<AdminUser[]>([])'), 'users must initialize to empty array []');
    assert(
      adminPageSrc.includes('useState<UserAnalyticsData | null>(null)'),
      'analytics must initialize to null'
    );
    assert(adminPageSrc.includes('Unable to Load Users'), 'Must render truthful error state on load failure');
  });

  // TEST K: Admin User Management removes fake success catch blocks
  await runTest('K', 'Admin User Management removes fake optimistic successes in mutation catch blocks', () => {
    assert(
      !adminPageSrc.includes('Optimistic local update') &&
        !adminPageSrc.includes('Optimistic local removal') &&
        !adminPageSrc.includes('Local optimistic fallback') &&
        !adminPageSrc.includes('mockCreated'),
      'Must NOT perform fake local optimistic state mutations on API error'
    );
    assert(
      adminPageSrc.includes("extractApiError(err, `Failed to update status") &&
        adminPageSrc.includes("extractApiError(err, `Failed to delete") &&
        adminPageSrc.includes("extractApiError(err, 'Failed to create user account"),
      'All three mutation handlers must report real API errors'
    );
  });

  // TEST L: Admin password field empty/masked & Seed Dummy Data strictly DEV-gated
  await runTest('L', 'Admin password starts empty/masked (no Password123!) and Seed Dummy Data is DEV-only', () => {
    assert(!adminPageSrc.includes('Password123!'), 'Hardcoded Password123! must be removed from frontend');
    assert(
      adminPageSrc.includes("password: ''") &&
        adminPageSrc.includes("type={showPassword ? 'text' : 'password'}"),
      'Password field must default empty and use masked password input with toggle'
    );
    assert(
      adminPageSrc.includes('{import.meta.env.DEV && (') &&
        adminPageSrc.includes('if (!import.meta.env.DEV) return;'),
      'Seed Dummy Data must be gated by import.meta.env.DEV in UI and handler'
    );
  });

  // Setup mocked adminController for Tests Mâ€“O
  const ADMIN_ID = '507f1f77bcf86cd799439099';
  let dbTouched = false;
  let capturedFilter = null;

  const mockAdminController = loadWithMocks('Backend/src/controllers/adminController.js', {
    '../models/User': {
      findOne: async () => {
        dbTouched = true;
        return null;
      },
      findById: async (id) => {
        dbTouched = true;
        if (String(id) === ADMIN_ID) {
          return {
            _id: ADMIN_ID,
            fullName: 'Primary Admin',
            email: 'admin@autocare360.com',
            role: 'admin',
            status: 'active',
            async save() {
              throw new Error('Should not save blocked self-action');
            },
          };
        }
        return null;
      },
      findByIdAndDelete: async () => {
        throw new Error('Should not delete blocked self-action');
      },
      find: (filter) => {
        capturedFilter = filter;
        return {
          select() {
            return this;
          },
          sort() {
            return this;
          },
          skip() {
            return this;
          },
          limit() {
            return this;
          },
          lean: async () => [],
        };
      },
      countDocuments: async () => 0,
      aggregate: async () => [],
    },
    '../models/Vehicle': {
      aggregate: async () => [],
      countDocuments: async () => 0,
    },
    '../models/ServiceRecord': { countDocuments: async () => 0 },
    '../models/AuditLog': {
      countDocuments: async () => 0,
      create: async () => ({}),
    },
    '../models/Expense': {},
  });

  // TEST M: Backend adminController rejects invalid ObjectIds with 400 before DB calls
  await runTest('M', 'Backend adminController validates ObjectId (400) before DB queries', async () => {
    const invalidId = 'not-a-valid-object-id';
    dbTouched = false;

    const r1 = makeRes();
    await mockAdminController.updateGarageStatus(
      { params: { id: invalidId }, body: { status: 'active' }, user: { _id: ADMIN_ID } },
      r1,
      (e) => { throw e; }
    );
    assert.strictEqual(r1.statusCode, 400);

    const r2 = makeRes();
    await mockAdminController.updateUserStatus(
      { params: { id: invalidId }, body: { status: 'suspended' }, user: { _id: ADMIN_ID } },
      r2,
      (e) => { throw e; }
    );
    assert.strictEqual(r2.statusCode, 400);

    const r3 = makeRes();
    await mockAdminController.updateUserRole(
      { params: { id: invalidId }, body: { role: 'owner' }, user: { _id: ADMIN_ID } },
      r3,
      (e) => { throw e; }
    );
    assert.strictEqual(r3.statusCode, 400);

    const r4 = makeRes();
    await mockAdminController.deleteUser(
      { params: { id: invalidId }, user: { _id: ADMIN_ID } },
      r4,
      (e) => { throw e; }
    );
    assert.strictEqual(r4.statusCode, 400);

    assert.strictEqual(dbTouched, false, 'No DB lookup may run when ObjectId is invalid');
  });

  // TEST N: Backend adminController escapes regex metacharacters in user search
  await runTest('N', 'Backend adminController.getAllUsers safely escapes regex metacharacters in search', async () => {
    capturedFilter = null;
    const trickySearch = 'admin+(test).*?[a-z]$^\\';
    const res = makeRes();
    await mockAdminController.getAllUsers(
      { query: { search: trickySearch }, user: { _id: ADMIN_ID } },
      res,
      (e) => { throw e; }
    );
    assert.strictEqual(res.statusCode, 200);
    assert(capturedFilter && Array.isArray(capturedFilter.$or), 'Expected $or search filter');
    const regex = capturedFilter.$or[0].fullName;
    assert(regex instanceof RegExp, 'Expected RegExp instance');
    assert.strictEqual(regex.test(trickySearch), true, 'Escaped regex must match literal input');
    assert.strictEqual(regex.test('adminXtestYYYYa'), false, 'Escaped regex must not behave as raw wildcard regex');
  });

  // TEST O: Backend blocks Admin self-delete, self-demotion, and self-suspend/pending
  await runTest('O', 'Backend blocks Admin self-delete, self-demotion, and self-deactivation (400)', async () => {
    const rDel = makeRes();
    await mockAdminController.deleteUser(
      { params: { id: ADMIN_ID }, user: { _id: ADMIN_ID } },
      rDel,
      (e) => { throw e; }
    );
    assert.strictEqual(rDel.statusCode, 400);

    const rDemote = makeRes();
    await mockAdminController.updateUserRole(
      { params: { id: ADMIN_ID }, body: { role: 'owner' }, user: { _id: ADMIN_ID } },
      rDemote,
      (e) => { throw e; }
    );
    assert.strictEqual(rDemote.statusCode, 400);

    const rSuspend = makeRes();
    await mockAdminController.updateUserStatus(
      { params: { id: ADMIN_ID }, body: { status: 'suspended' }, user: { _id: ADMIN_ID } },
      rSuspend,
      (e) => { throw e; }
    );
    assert.strictEqual(rSuspend.statusCode, 400);

    const rPending = makeRes();
    await mockAdminController.updateUserStatus(
      { params: { id: ADMIN_ID }, body: { status: 'pending' }, user: { _id: ADMIN_ID } },
      rPending,
      (e) => { throw e; }
    );
    assert.strictEqual(rPending.statusCode, 400);
  });

  // TEST P: Quotation enum supports cancelled & getUserAnalytics returns truthful zero metrics when empty
  await runTest('P', 'Quotation schema includes cancelled enum & empty analytics returns truthful 0.0 / 0%', async () => {
    assert(
      quotationModelSrc.includes("'cancelled'"),
      'Quotation schema status enum must include cancelled'
    );
    const rAnalytics = makeRes();
    await mockAdminController.getUserAnalytics({ user: { _id: ADMIN_ID } }, rAnalytics, (e) => {
      throw e;
    });
    assert.strictEqual(rAnalytics.statusCode, 200);
    assert.strictEqual(rAnalytics.body.data.overview.avgVehiclesPerOwner, '0.0');
    assert.strictEqual(rAnalytics.body.data.overview.activityRate, '0%');
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nFix 4 Verification Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) {
    process.exit(1);
  }
})();
