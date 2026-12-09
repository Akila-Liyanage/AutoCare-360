'use strict';

/**
 * Fix 9 Automated Verification Suite (Tests A–P)
 * - ZERO live database connections or mutations (in-memory mocks + temp file ownership checks + static checks).
 * - Verifies Backend/node_modules untracking, profile/vehicle image path ownership hardening,
 *   pending transfer PII privacy, Garage customer vehicle scoping + N+1 removal, Admin direct endpoints,
 *   rejection reason persistence, Admin users query validation, frontend static fallback cleanup,
 *   Garage expense controls, pagination removal, ViewVehicle alert removal, silent error handling,
 *   and dead mock cleanup.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const BACKEND_ROOT = path.join(REPO_ROOT, 'Backend');

const mongoose = require(path.join(BACKEND_ROOT, 'node_modules/mongoose'));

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
  // TEST A: Backend/node_modules no longer tracked
  await runTest('A', 'Backend/node_modules is no longer tracked in Git and ignored in .gitignore', () => {
    const tracked = execSync('git ls-files Backend/node_modules', {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    assert.strictEqual(tracked, '', 'Backend/node_modules must have zero tracked files');
    const gitignore = readText('.gitignore');
    assert(gitignore.includes('Backend/node_modules/'), '.gitignore must include Backend/node_modules/');
    assert(gitignore.includes('**/node_modules/'), '.gitignore must include **/node_modules/');
  });

  // TEST B: local Backend/node_modules remains on disk
  await runTest('B', 'Local Backend/node_modules remains intact on disk', () => {
    assert.strictEqual(fs.existsSync(path.join(BACKEND_ROOT, 'node_modules')), true);
    assert.strictEqual(fs.existsSync(path.join(BACKEND_ROOT, 'node_modules/express')), true);
  });

  // TEST C: Forged profile image path cannot delete another user's file
  await runTest('C', 'Forged profile image path is rejected and cannot delete another user file', async () => {
    const profileDir = path.join(BACKEND_ROOT, 'uploads/profile');
    fs.mkdirSync(profileDir, { recursive: true });

    const attackerId = new mongoose.Types.ObjectId();
    const victimId = new mongoose.Types.ObjectId();
    const ts = Date.now();
    const victimFile = `profile-${String(victimId)}-${ts}-victim.jpg`;
    const attackerNewFile = `profile-${String(attackerId)}-${ts}-new.jpg`;
    const victimPath = path.join(profileDir, victimFile);
    const attackerNewPath = path.join(profileDir, attackerNewFile);

    const attackerDoc = {
      _id: attackerId,
      fullName: 'Attacker User',
      email: 'attacker@example.com',
      phone: '0770000001',
      profileImage: `/api/auth/uploads/profile/${victimFile}`, // simulate pre-existing forged DB string
      async save() { return this; },
    };

    const authCtrl = loadWithMocks('Backend/src/controllers/authController.js', {
      '../models/User': {
        findById: async (id) => (String(id) === String(attackerId) ? attackerDoc : null),
      },
      '../models/PasswordReset': {},
      '../services/emailService': {},
      '../config/env': { getJwtSecret: () => 'fix9-test-secret' },
    });

    try {
      fs.writeFileSync(victimPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
      fs.writeFileSync(attackerNewPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));

      // 1) PATCH /api/auth/profile rejects client-forged profileImage path
      const resPatch = makeRes();
      await authCtrl.updateProfile(
        {
          user: { _id: attackerId },
          body: { profileImage: `/api/auth/uploads/profile/profile-${String(victimId)}-other.jpg` },
        },
        resPatch,
        (e) => { throw e; }
      );
      assert.strictEqual(resPatch.statusCode, 400);

      // 2) POST /api/auth/profile/image must NOT unlink victim's file even if DB referenced it
      const resUpload = makeRes();
      await authCtrl.uploadProfileImage(
        {
          user: { _id: attackerId },
          file: { filename: attackerNewFile, path: attackerNewPath },
          protocol: 'http',
          get: () => 'localhost:5000',
        },
        resUpload,
        (e) => { throw e; }
      );
      assert.strictEqual(resUpload.statusCode, 200);
      assert.strictEqual(fs.existsSync(victimPath), true, 'Victim profile image must NOT be deleted');
    } finally {
      authCtrl.__restore();
      if (fs.existsSync(victimPath)) fs.unlinkSync(victimPath);
      if (fs.existsSync(attackerNewPath)) fs.unlinkSync(attackerNewPath);
    }
  });

  // TEST D: Forged vehicle image path cannot delete another vehicle's file
  await runTest('D', 'Forged vehicle image path is rejected and cannot delete another vehicle file', async () => {
    const vehicleDir = path.join(BACKEND_ROOT, 'uploads/vehicles');
    fs.mkdirSync(vehicleDir, { recursive: true });

    const ownerAId = new mongoose.Types.ObjectId();
    const ownerBId = new mongoose.Types.ObjectId();
    const vehicleAId = new mongoose.Types.ObjectId();
    const ts = Date.now();
    const victimFile = `vehicle-${String(ownerBId)}-${ts}-victim.jpg`;
    const ownerANewFile = `vehicle-${String(ownerAId)}-${ts}-new.jpg`;
    const victimPath = path.join(vehicleDir, victimFile);
    const ownerANewPath = path.join(vehicleDir, ownerANewFile);

    const vehicleADoc = {
      _id: vehicleAId,
      ownerId: ownerAId,
      registrationNumber: 'WP FIX-9001',
      imageUrl: `/uploads/vehicles/${victimFile}`, // simulate forged DB entry
      async save() { return this; },
    };

    const vehicleCtrl = loadWithMocks('Backend/src/controllers/vehicleController.js', {
      '../models/Vehicle': {
        findOne: async () => null,
        findById: (id) => {
          const doc = String(id) === String(vehicleAId) ? vehicleADoc : null;
          return {
            populate: async () => doc,
            then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
          };
        },
        exists: async () => false,
        create: async (d) => ({ _id: vehicleAId, ...d }),
      },
      '../models/AuditLog': {},
    });

    try {
      fs.writeFileSync(victimPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
      fs.writeFileSync(ownerANewPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));

      // 1) POST /api/vehicles rejects forged imageUrl belonging to another owner
      const resCreate = makeRes();
      await vehicleCtrl.createVehicle(
        {
          user: { _id: ownerAId, role: 'owner' },
          body: {
            registrationNumber: 'WP FIX-9002',
            vin: 'JTDBR32E999000111',
            manufacturer: 'Toyota',
            model: 'Aqua',
            manufacturingYear: 2021,
            currentMileage: 25000,
            imageUrl: `/uploads/vehicles/${victimFile}`,
          },
        },
        resCreate,
        (e) => { throw e; }
      );
      assert.strictEqual(resCreate.statusCode, 400);

      // 2) PATCH /api/vehicles/:id rejects forged imageUrl
      const resPatch = makeRes();
      await vehicleCtrl.updateVehicle(
        {
          params: { id: String(vehicleAId) },
          user: { _id: ownerAId, role: 'owner' },
          body: { imageUrl: `/uploads/vehicles/vehicle-${String(ownerBId)}-other.jpg` },
        },
        resPatch,
        (e) => { throw e; }
      );
      assert.strictEqual(resPatch.statusCode, 400);

      // 3) POST /api/vehicles/:id/image must NOT unlink victim owner's file
      const resPhoto = makeRes();
      await vehicleCtrl.updateVehiclePhoto(
        {
          params: { id: String(vehicleAId) },
          user: { _id: ownerAId, role: 'owner' },
          file: { filename: ownerANewFile, path: ownerANewPath },
        },
        resPhoto,
        (e) => { throw e; }
      );
      assert.strictEqual(resPhoto.statusCode, 200);
      assert.strictEqual(fs.existsSync(victimPath), true, 'Victim vehicle image must NOT be deleted');
    } finally {
      vehicleCtrl.__restore();
      if (fs.existsSync(victimPath)) fs.unlinkSync(victimPath);
      if (fs.existsSync(ownerANewPath)) fs.unlinkSync(ownerANewPath);
    }
  });

  // TEST E: Pending transfer response omits phone and masks recipient profile
  await runTest('E', 'Pending transfer responses omit phone and avoid exposing recipient PII before acceptance', async () => {
    const senderId = new mongoose.Types.ObjectId();
    const recipientId = new mongoose.Types.ObjectId();
    const vehicleId = new mongoose.Types.ObjectId();
    const transferId = new mongoose.Types.ObjectId();

    const pendingTransferDoc = {
      _id: transferId,
      vehicleId: { _id: vehicleId, registrationNumber: 'WP TRN-1000' },
      fromOwnerId: { _id: senderId, fullName: 'Sender Owner', email: 'sender@example.com', phone: '0771111111' },
      toOwnerId: { _id: recipientId, fullName: 'Secret Recipient Name', email: 'recipient@example.com', phone: '0779999999' },
      recipientEmail: 'recipient@example.com',
      recipientName: '',
      status: 'pending',
    };

    const transferCtrl = loadWithMocks('Backend/src/controllers/transferController.js', {
      '../models/TransferRequest': {
        find: () => ({
          populate() { return this; },
          sort: async () => [pendingTransferDoc],
        }),
        findById: () => ({
          populate() { return this; },
          then: (resolve, reject) => Promise.resolve(pendingTransferDoc).then(resolve, reject),
        }),
        findOne: async () => null,
        create: async (d) => ({ _id: transferId, ...d }),
      },
      '../models/Vehicle': {
        findById: async () => ({ _id: vehicleId, ownerId: senderId }),
      },
      '../models/User': {
        findOne: async () => ({
          _id: recipientId,
          fullName: 'Secret Recipient Name',
          email: 'recipient@example.com',
          phone: '0779999999',
          role: 'owner',
          status: 'active',
        }),
      },
      '../models/AuditLog': { create: async () => ({}) },
      '../models/ShareLink': {},
      '../models/ServiceImportToken': {},
    });

    try {
      // 1) createTransferRequest must NOT auto-fill recipientName from DB User.fullName
      const resInit = makeRes();
      await transferCtrl.createTransferRequest(
        {
          params: { vehicleId: String(vehicleId) },
          user: { _id: senderId, role: 'owner', email: 'sender@example.com', fullName: 'Sender Owner' },
          body: { recipientEmail: 'recipient@example.com' },
        },
        resInit,
        (e) => { throw e; }
      );
      assert.strictEqual(resInit.statusCode, 201);
      assert.strictEqual(resInit.body.data.transferRequest.recipientName, '');

      // 2) getOutgoingTransfers omits recipient phone and fullName and masks email
      const resOut = makeRes();
      await transferCtrl.getOutgoingTransfers(
        { user: { _id: senderId, role: 'owner', email: 'sender@example.com' } },
        resOut,
        (e) => { throw e; }
      );
      assert.strictEqual(resOut.statusCode, 200);
      const tOut = resOut.body.data.transfers[0];
      assert.strictEqual(tOut.toOwnerId.phone, undefined, 'Pending transfer must omit recipient phone');
      assert.strictEqual(tOut.toOwnerId.fullName, undefined, 'Pending outgoing transfer must omit DB recipient fullName');
      assert(tOut.toOwnerId.email.includes('***@'), 'Pending outgoing transfer should mask recipient account email');

      // 3) getTransferById omits phone for pending transfer
      const resById = makeRes();
      await transferCtrl.getTransferById(
        { params: { id: String(transferId) }, user: { _id: senderId, role: 'owner', email: 'sender@example.com' } },
        resById,
        (e) => { throw e; }
      );
      assert.strictEqual(resById.statusCode, 200);
      assert.strictEqual(resById.body.data.transferRequest.toOwnerId.phone, undefined);
      assert.strictEqual(resById.body.data.transferRequest.fromOwnerId.phone, undefined);
    } finally {
      transferCtrl.__restore();
    }
  });

  // TEST F, G, H: Garage A customer vehicles scoping, latestService isolation, no platform-wide Vehicle.find / N+1
  const GARAGE_A_ID = new mongoose.Types.ObjectId();
  const GARAGE_B_ID = new mongoose.Types.ObjectId();
  const VEH_A_SR = new mongoose.Types.ObjectId();
  const VEH_A_QUOTE = new mongoose.Types.ObjectId();
  const VEH_UNRELATED = new mongoose.Types.ObjectId();
  const OWNER_ID = new mongoose.Types.ObjectId();

  let capturedVehicleFindQuery = null;
  let serviceFindOneCalls = 0;

  const garageCtrl = loadWithMocks('Backend/src/controllers/garageController.js', {
    '../models/ServiceRecord': {
      find: (query) => {
        const all = [
          {
            _id: new mongoose.Types.ObjectId(),
            vehicleId: VEH_A_SR,
            garageId: GARAGE_A_ID,
            garageName: 'Garage A Workshop',
            serviceType: 'Garage A Brake Service',
            serviceDate: new Date('2026-08-10T00:00:00Z'),
            totalCost: 19000,
            verificationStatus: 'verified',
            mileage: 45000,
          },
          {
            _id: new mongoose.Types.ObjectId(),
            vehicleId: VEH_A_SR,
            garageId: GARAGE_B_ID,
            garageName: 'Competitor Garage B',
            serviceType: 'Garage B Secret Engine Work',
            serviceDate: new Date('2026-09-15T00:00:00Z'),
            totalCost: 95000,
            verificationStatus: 'verified',
            mileage: 46000,
          },
          {
            _id: new mongoose.Types.ObjectId(),
            vehicleId: VEH_UNRELATED,
            garageId: GARAGE_B_ID,
            garageName: 'Competitor Garage B',
            serviceType: 'Unrelated Vehicle Work',
            serviceDate: new Date('2026-09-20T00:00:00Z'),
            totalCost: 42000,
            verificationStatus: 'verified',
            mileage: 22000,
          },
        ];
        const filtered = all.filter((r) => String(r.garageId) === String(query.garageId));
        return {
          select() { return this; },
          sort: async () => filtered,
        };
      },
      findOne: () => {
        serviceFindOneCalls += 1;
        return { sort: async () => null };
      },
    },
    '../models/GarageInvoice': {
      distinct: async () => [],
    },
    '../models/Quotation': {
      distinct: async (_field, query) =>
        String(query.garageId) === String(GARAGE_A_ID) ? [VEH_A_QUOTE] : [],
    },
    '../models/Vehicle': {
      find: (query) => {
        capturedVehicleFindQuery = query;
        const pool = [
          {
            _id: VEH_A_SR,
            registrationNumber: 'WP GAR-0001',
            manufacturer: 'Toyota',
            model: 'Prius',
            manufacturingYear: 2020,
            currentMileage: 45000,
            ownerId: { _id: OWNER_ID, fullName: 'Owner A', displayName: 'Owner A' },
          },
          {
            _id: VEH_A_QUOTE,
            registrationNumber: 'WP GAR-0002',
            manufacturer: 'Honda',
            model: 'Vezel',
            manufacturingYear: 2019,
            currentMileage: 32000,
            ownerId: { _id: OWNER_ID, fullName: 'Owner A', displayName: 'Owner A' },
          },
          {
            _id: VEH_UNRELATED,
            registrationNumber: 'WP OTH-9999',
            manufacturer: 'Nissan',
            model: 'Leaf',
            manufacturingYear: 2022,
            currentMileage: 12000,
            ownerId: { _id: OWNER_ID, fullName: 'Other Owner', displayName: 'Other Owner' },
          },
        ];
        const idSet = new Set(((query && query._id && query._id.$in) || []).map(String));
        const matched = pool.filter((v) => idSet.has(String(v._id)));
        return {
          populate() { return this; },
          sort: async () => matched,
        };
      },
    },
    '../models/User': {},
    '../models/AuditLog': {},
    '../models/Expense': {},
    '../models/Notification': {},
    '../models/VehicleDocument': {},
    '../models/ShareLink': {},
  });

  let garageACustomerVehicles = [];
  await runTest('F', 'Garage A customer-vehicles excludes unrelated Garage/Owner vehicles', async () => {
    const res = makeRes();
    await garageCtrl.getGarageCustomerVehicles(
      { user: { _id: GARAGE_A_ID, role: 'garage', status: 'active' } },
      res,
      (e) => { throw e; }
    );
    assert.strictEqual(res.statusCode, 200);
    garageACustomerVehicles = res.body.data;
    assert.strictEqual(garageACustomerVehicles.length, 2);
    assert(!garageACustomerVehicles.some((v) => String(v._id) === String(VEH_UNRELATED)));
  });

  await runTest('G', 'Garage customer-vehicles returns ONLY Garage A latestService (never competitor Garage B)', () => {
    const v1 = garageACustomerVehicles.find((v) => String(v._id) === String(VEH_A_SR));
    assert(v1 && v1.latestService);
    assert.strictEqual(v1.latestService.garageName, 'Garage A Workshop');
    assert.strictEqual(v1.latestService.totalCost, 19000);
    assert.strictEqual(v1.serviceCount, 1);

    const v2 = garageACustomerVehicles.find((v) => String(v._id) === String(VEH_A_QUOTE));
    assert(v2);
    assert.strictEqual(v2.latestService, null);
  });

  await runTest('H', 'No platform-wide Vehicle.find() scan and zero N+1 ServiceRecord.findOne calls', () => {
    assert(capturedVehicleFindQuery && capturedVehicleFindQuery._id && Array.isArray(capturedVehicleFindQuery._id.$in));
    assert.strictEqual(serviceFindOneCalls, 0, 'Must not run per-vehicle ServiceRecord.findOne N+1 queries');
    const src = readText('Backend/src/controllers/garageController.js');
    assert(!src.includes('await Vehicle.find()'), 'Must not execute unscoped Vehicle.find()');
  });

  garageCtrl.__restore();

  // TEST I: adminService.ts has no nonexistent Garage endpoints
  await runTest('I', 'adminService.ts calls real mounted admin Garage endpoints directly (no 404 endpoints)', () => {
    const svc = readText('Frontend/src/services/adminService.ts');
    assert(!svc.includes('/admin/garages/${id}/approve'), 'Must remove nonexistent /approve endpoint');
    assert(!svc.includes('/admin/garages/${id}/reject'), 'Must remove nonexistent /reject endpoint');
    assert(!/api\.get\([^)]*`\/admin\/garages\/\$\{id\}`/.test(svc), 'Must remove nonexistent GET /admin/garages/:id');
    assert(svc.includes('/admin/garages/${id}/verify'), 'Must call real /verify endpoint');
    assert(svc.includes('/admin/garages/${id}/status'), 'Must call real /status endpoint');
  });

  // TEST J & K: Rejection reason persists & GET /api/admin/users validates query parameters
  const GARAGE_TARGET_ID = new mongoose.Types.ObjectId();
  const garageUserDoc = {
    _id: GARAGE_TARGET_ID,
    fullName: 'Pending Workshop',
    email: 'pending@garage.lk',
    role: 'garage',
    status: 'pending',
    rejectionReason: '',
    verifiedAt: null,
    async save() { return this; },
  };

  const adminCtrl = loadWithMocks('Backend/src/controllers/adminController.js', {
    '../models/User': {
      findOne: async () => garageUserDoc,
      find: () => ({
        select() { return this; },
        sort() { return this; },
        skip() { return this; },
        limit() { return this; },
        lean: async () => [],
      }),
      countDocuments: async () => 0,
    },
    '../models/Vehicle': {
      aggregate: async () => [],
    },
    '../models/ServiceRecord': {},
    '../models/AuditLog': { create: async () => ({}) },
    '../models/Expense': {},
  });

  await runTest('J', 'Admin garage rejection persists rejectionReason on User schema and clears on verify', async () => {
    const userModelSrc = readText('Backend/src/models/User.js');
    assert(userModelSrc.includes('rejectionReason'), 'User schema must define rejectionReason');

    const resReject = makeRes();
    await adminCtrl.updateGarageStatus(
      {
        params: { id: String(GARAGE_TARGET_ID) },
        user: { _id: new mongoose.Types.ObjectId(), fullName: 'Admin' },
        body: { status: 'suspended', rejectionReason: 'Incomplete business registration certificate' },
      },
      resReject,
      (e) => { throw e; }
    );
    assert.strictEqual(resReject.statusCode, 200);
    assert.strictEqual(garageUserDoc.status, 'suspended');
    assert.strictEqual(garageUserDoc.rejectionReason, 'Incomplete business registration certificate');

    const resVerify = makeRes();
    await adminCtrl.verifyGarage(
      {
        params: { id: String(GARAGE_TARGET_ID) },
        user: { _id: new mongoose.Types.ObjectId(), fullName: 'Admin' },
      },
      resVerify,
      (e) => { throw e; }
    );
    assert.strictEqual(resVerify.statusCode, 200);
    assert.strictEqual(garageUserDoc.rejectionReason, '');
  });

  await runTest('K', 'GET /api/admin/users rejects invalid role, status, search, page, and limit with 400', async () => {
    const badQueries = [
      { role: 'superadmin' },
      { role: { $ne: 'admin' } },
      { status: 'deleted' },
      { search: { $gt: '' } },
      { search: ['a', 'b'] },
      { page: 'abc' },
      { page: '0' },
      { limit: '999' },
    ];
    for (const q of badQueries) {
      const res = makeRes();
      await adminCtrl.getAllUsers({ query: q }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 400, `Expected 400 for query ${JSON.stringify(q)}, got ${res.statusCode}`);
    }

    const resValid = makeRes();
    await adminCtrl.getAllUsers(
      { query: { role: 'owner', status: 'active', search: 'john', page: '1', limit: '20' } },
      resValid,
      (e) => { throw e; }
    );
    assert.strictEqual(resValid.statusCode, 200);
  });

  adminCtrl.__restore();

  // TEST L: Remaining audited fake fallbacks & dead mocks removed
  await runTest('L', 'Remaining audited static fallbacks and dead mock exports are removed', () => {
    const buyer = readText('Frontend/src/pages/sharing/BuyerSharedRecordViewPage.tsx');
    assert(!buyer.includes("'24,500 km'"), 'BuyerSharedRecordViewPage must remove 24,500 km fallback');
    assert(!buyer.includes("'WP CAA-1234'"), 'BuyerSharedRecordViewPage must remove WP CAA-1234 fallback');
    assert(!buyer.includes("'JTDKN3DU5F1234567'"), 'BuyerSharedRecordViewPage must remove fake VIN fallback');
    assert(!buyer.includes("'Pearl White'"), 'BuyerSharedRecordViewPage must remove Pearl White fallback');

    const gv = readText('Frontend/src/pages/garage/GarageVehiclesPage.tsx');
    assert(!gv.includes("'12 Sep 2026'"), 'GarageVehiclesPage must remove 12 Sep 2026 fallback');

    const gd = readText('Frontend/src/pages/garage/GarageDashboardPage.tsx');
    assert(!gd.includes('31 Dec 2026'), 'GarageDashboardPage must remove 31 Dec 2026');

    const gl = readText('Frontend/src/components/layout/GarageLayout.tsx');
    assert(!gl.includes('SLT-CERTIFIED LEVEL 4'), 'GarageLayout must remove hardcoded Level 4 claim');
    assert(!gl.includes('31 Dec 2026'), 'GarageLayout must remove 31 Dec 2026');

    const vd = readText('Frontend/src/pages/vehicles/VehicleDocumentsPage.tsx');
    assert(!vd.includes('Apex Tech Service Center'), 'VehicleDocumentsPage must remove fabricated Apex Tech issuer');
    assert(!vd.includes('Ceylinco General Insurance PLC'), 'VehicleDocumentsPage must remove fabricated Ceylinco issuer');

    const amr = readText('Frontend/src/pages/garage/AddMaintenanceRecordPage.tsx');
    assert(!amr.includes("'WP CAB-7890'"), 'AddMaintenanceRecordPage must remove prefilled WP CAB-7890');
    assert(!amr.includes("'45600'"), 'AddMaintenanceRecordPage must remove prefilled 45600');

    const sls = readText('Frontend/src/pages/sharing/SecureLinkSharingPage.tsx');
    assert(!sls.includes('N. Fernando'), 'SecureLinkSharingPage must remove N. Fernando default');
    assert(!sls.includes('inspection@ceylinco.lk'), 'SecureLinkSharingPage must remove ceylinco email default');
    assert(!sls.includes('21 Sep 2026'), 'SecureLinkSharingPage must remove 21 Sep 2026 default');

    assert.strictEqual(
      fs.existsSync(path.join(REPO_ROOT, 'Frontend/src/pages/admin/adminUserData.ts')),
      false,
      'Dead adminUserData.ts must be deleted'
    );
    const expData = readText('Frontend/src/pages/expenses/expensesData.ts');
    assert(!expData.includes('MOCK_RECURRING_UPCOMING'), 'Dead MOCK_RECURRING_UPCOMING must be removed');
  });

  // TEST M: GarageAddExpensePage dropzone & service selector truthful
  await runTest('M', 'GarageAddExpensePage replaces fake dropzone truthfully and populates own service records', () => {
    const src = readText('Frontend/src/pages/garage/GarageAddExpensePage.tsx');
    assert(!src.includes('Click to upload or drag and drop a receipt'), 'Fake non-clickable dropzone must be removed');
    assert(src.includes('/garage/my-records'), 'Must load Garage own service records');
    assert(src.includes('name="serviceRecordId"'), 'Must wire real serviceRecordId select control');
  });

  // TEST N: Fake disabled pagination removed from GarageVehiclesPage
  await runTest('N', 'Fake disabled Page 1 of 1 pagination controls removed from GarageVehiclesPage', () => {
    const src = readText('Frontend/src/pages/garage/GarageVehiclesPage.tsx');
    assert(!src.includes('Page 1 of 1'), 'Fake Page 1 of 1 pagination must be removed');
  });

  // TEST O: ViewVehiclePage has no browser alert()
  await runTest('O', 'ViewVehiclePage replaces browser alert() with inline feedback UI', () => {
    const src = readText('Frontend/src/pages/vehicles/ViewVehiclePage.tsx');
    assert(!/\balert\(/.test(src), 'ViewVehiclePage must contain zero browser alert() calls');
    assert(src.includes('quotationFeedback'), 'ViewVehiclePage must provide inline quotation feedback UI');
  });

  // TEST P: Known silent-error pages have user-visible error state
  await runTest('P', 'All audited silent-error pages surface user-visible error state', () => {
    const adminDash = readText('Frontend/src/pages/admin/AdminDashboardPage.tsx');
    assert(adminDash.includes('failedParts.length > 0'), 'AdminDashboardPage must handle rejected Promise.allSettled items');

    const garageDash = readText('Frontend/src/pages/garage/GarageDashboardPage.tsx');
    assert(garageDash.includes('dashboardError') && garageDash.includes('setDashboardError'), 'GarageDashboardPage must expose dashboardError');

    const garageSR = readText('Frontend/src/pages/garage/GarageServiceRecordsPage.tsx');
    assert(garageSR.includes('errorMessage') && garageSR.includes('setErrorMessage'), 'GarageServiceRecordsPage must expose errorMessage');

    const addMaint = readText('Frontend/src/pages/garage/AddMaintenanceRecordPage.tsx');
    assert(addMaint.includes('Failed to upload attached service files'), 'AddMaintenanceRecordPage must surface upload error instead of ignoring');

    const garageNotif = readText('Frontend/src/pages/garage/GarageNotificationsPage.tsx');
    assert(garageNotif.includes('actionError') && garageNotif.includes('setActionError'), 'GarageNotificationsPage must expose actionError');

    const garageExp = readText('Frontend/src/pages/garage/GarageAddExpensePage.tsx');
    assert(garageExp.includes('loadWarning') && garageExp.includes('setLoadWarning'), 'GarageAddExpensePage must surface linkage load warning');
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nFix 9 Verification Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) {
    process.exit(1);
  }
})();
