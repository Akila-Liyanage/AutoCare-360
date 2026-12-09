const assert = require('assert');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../..');
const backendRoot = path.join(repoRoot, 'Backend');

const mongoose = require(path.join(backendRoot, 'node_modules/mongoose'));
const GarageInvoice = require(path.join(backendRoot, 'src/models/GarageInvoice'));
const ServiceRecord = require(path.join(backendRoot, 'src/models/ServiceRecord'));
const ServiceImportToken = require(path.join(backendRoot, 'src/models/ServiceImportToken'));
const Vehicle = require(path.join(backendRoot, 'src/models/Vehicle'));
const User = require(path.join(backendRoot, 'src/models/User'));
const Expense = require(path.join(backendRoot, 'src/models/Expense'));
const AuditLog = require(path.join(backendRoot, 'src/models/AuditLog'));
const tokenHelper = require(path.join(backendRoot, 'src/utils/serviceImportToken'));
const controller = require(path.join(backendRoot, 'src/controllers/serviceImportController'));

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

const run = async () => {
  const results = [];
  const record = (id, name, pass, detail = '') => {
    results.push({ id, name, pass, detail });
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Test ${id}: ${name}${detail ? ` (${detail})` : ''}`);
  };

  // In-memory mocked collections (ZERO live DB connection/mutation)
  const store = {
    users: new Map(),
    vehicles: new Map(),
    invoices: new Map(),
    serviceRecords: new Map(),
    tokens: new Map(),
    expenses: [],
    auditLogs: [],
    simulateDuplicateRaceOnNextCreate: false,
  };

  // Save originals so we restore cleanly
  const orig = {
    UserFindById: User.findById,
    VehicleFindById: Vehicle.findById,
    InvoiceFindById: GarageInvoice.findById,
    InvoiceUpdateOne: GarageInvoice.updateOne,
    SRFindById: ServiceRecord.findById,
    SRFindOne: ServiceRecord.findOne,
    SRCreate: ServiceRecord.create,
    SRUpdateOne: ServiceRecord.updateOne,
    TokenCreate: ServiceImportToken.create,
    TokenFindOne: ServiceImportToken.findOne,
    TokenFindOneAndUpdate: ServiceImportToken.findOneAndUpdate,
    TokenUpdateOne: ServiceImportToken.updateOne,
    ExpenseFindOne: Expense.findOne,
    ExpenseCreate: Expense.create,
    AuditCreate: AuditLog.create,
  };

  User.findById = async (id) => store.users.get(String(id)) || null;
  Vehicle.findById = async (id) => store.vehicles.get(String(id)) || null;
  GarageInvoice.findById = async (id) => store.invoices.get(String(id)) || null;
  GarageInvoice.updateOne = async (filter, update) => {
    const inv = store.invoices.get(String(filter._id));
    if (!inv) return { modifiedCount: 0 };
    if (Object.prototype.hasOwnProperty.call(filter, 'serviceRecordId') && filter.serviceRecordId === null && inv.serviceRecordId !== null) {
      return { modifiedCount: 0 };
    }
    Object.assign(inv, update.$set || {});
    return { modifiedCount: 1 };
  };
  ServiceRecord.findById = async (id) => store.serviceRecords.get(String(id)) || null;
  ServiceRecord.findOne = async (query) => {
    for (const sr of store.serviceRecords.values()) {
      if (query.invoiceId && String(sr.invoiceId || '') === String(query.invoiceId)) {
        return sr;
      }
    }
    return null;
  };
  ServiceRecord.create = async (doc) => {
    if (store.simulateDuplicateRaceOnNextCreate) {
      store.simulateDuplicateRaceOnNextCreate = false;
      // Simulate another concurrent writer having just inserted the record for this invoiceId
      const winnerId = new mongoose.Types.ObjectId();
      const winner = { _id: winnerId, ...doc };
      store.serviceRecords.set(String(winnerId), winner);
      const err = new Error('E11000 duplicate key error collection: servicerecords index: invoiceId_1');
      err.code = 11000;
      throw err;
    }
    // Enforce partial unique invoiceId index in mock
    if (doc.invoiceId) {
      for (const sr of store.serviceRecords.values()) {
        if (sr.invoiceId && String(sr.invoiceId) === String(doc.invoiceId)) {
          const err = new Error('E11000 duplicate key error');
          err.code = 11000;
          throw err;
        }
      }
    }
    const _id = new mongoose.Types.ObjectId();
    const created = { _id, ...doc };
    store.serviceRecords.set(String(_id), created);
    return created;
  };
  ServiceRecord.updateOne = async (filter, update) => {
    const sr = store.serviceRecords.get(String(filter._id));
    if (!sr) return { modifiedCount: 0 };
    Object.assign(sr, update.$set || {});
    return { modifiedCount: 1 };
  };
  ServiceImportToken.create = async (doc) => {
    const _id = new mongoose.Types.ObjectId();
    const created = { _id, ...doc };
    store.tokens.set(String(_id), created);
    return created;
  };
  ServiceImportToken.findOne = async (query) => {
    for (const t of store.tokens.values()) {
      if (query.tokenHash && t.tokenHash === query.tokenHash) return t;
    }
    return null;
  };
  ServiceImportToken.findOneAndUpdate = async (filter, update) => {
    for (const t of store.tokens.values()) {
      if (
        String(t._id) === String(filter._id) &&
        t.tokenHash === filter.tokenHash &&
        t.status === filter.status &&
        (!filter.expiresAt || new Date(t.expiresAt) > filter.expiresAt.$gt)
      ) {
        Object.assign(t, update.$set || {});
        return t;
      }
    }
    return null;
  };
  ServiceImportToken.updateOne = async (filter, update) => {
    const t = store.tokens.get(String(filter._id));
    if (!t) return { modifiedCount: 0 };
    Object.assign(t, update.$set || {});
    return { modifiedCount: 1 };
  };
  Expense.findOne = async (query) =>
    store.expenses.find((e) => String(e.serviceRecordId || '') === String(query.serviceRecordId || '')) || null;
  Expense.create = async (doc) => {
    const created = { _id: new mongoose.Types.ObjectId(), ...doc };
    store.expenses.push(created);
    return created;
  };
  AuditLog.create = async (doc) => {
    store.auditLogs.push(doc);
    return doc;
  };

  try {
    // Fixtures
    const garageAId = new mongoose.Types.ObjectId();
    const garageBId = new mongoose.Types.ObjectId();
    const ownerAId = new mongoose.Types.ObjectId();
    const ownerBId = new mongoose.Types.ObjectId();
    const vehicleAId = new mongoose.Types.ObjectId();

    store.users.set(String(garageAId), {
      _id: garageAId,
      role: 'garage',
      status: 'active',
      displayName: 'Perera Auto Works',
      fullName: 'Perera Auto Works Pvt Ltd',
      email: 'garageA@private.test',
      phone: '+94771112222',
    });
    store.users.set(String(garageBId), {
      _id: garageBId,
      role: 'garage',
      status: 'active',
      displayName: 'Colombo Motors',
      fullName: 'Colombo Motors',
      email: 'garageB@private.test',
      phone: '+94773334444',
    });
    store.users.set(String(ownerAId), {
      _id: ownerAId,
      role: 'owner',
      status: 'active',
      fullName: 'Kasun Perera',
      email: 'ownerA@private.test',
      phone: '+94775556666',
    });
    store.users.set(String(ownerBId), {
      _id: ownerBId,
      role: 'owner',
      status: 'active',
      fullName: 'Nimal Silva',
      email: 'ownerB@private.test',
      phone: '+94777778888',
    });

    const vehicleA = {
      _id: vehicleAId,
      ownerId: ownerAId,
      registrationNumber: 'WP CAB-9988',
      manufacturer: 'Toyota',
      model: 'Prius',
      currentMileage: 50000,
      lastServiceDate: new Date('2026-06-01T00:00:00.000Z'),
      saveCount: 0,
      async save() {
        this.saveCount += 1;
        return this;
      },
    };
    store.vehicles.set(String(vehicleAId), vehicleA);

    const validStructuredInvoiceId = new mongoose.Types.ObjectId();
    store.invoices.set(String(validStructuredInvoiceId), {
      _id: validStructuredInvoiceId,
      garageId: garageAId,
      vehicleId: vehicleAId,
      serviceRecordId: null,
      invoiceNumber: 'INV-2026-10001',
      serviceDate: new Date('2026-10-15T00:00:00.000Z'),
      mileage: 54200,
      serviceType: 'Full Service',
      technicianName: 'Ruwan Master Tech',
      workPerformed: 'Engine oil & filter replacement, brake inspection',
      partsReplaced: ['0W-20 Synthetic Oil', 'OEM Oil Filter'],
      labourCost: 6000,
      partsCost: 14000,
      taxAmount: 1600,
      discountAmount: 0,
      totalAmount: 21600,
      issueDate: new Date('2026-10-15T00:00:00.000Z'),
      notes: 'Verified full service invoice',
    });

    const incompleteInvoiceId = new mongoose.Types.ObjectId();
    store.invoices.set(String(incompleteInvoiceId), {
      _id: incompleteInvoiceId,
      garageId: garageAId,
      vehicleId: vehicleAId,
      serviceRecordId: null,
      invoiceNumber: 'INV-2026-10002',
      labourCost: 2000,
      partsCost: 0,
      totalAmount: 2000,
      issueDate: new Date('2026-10-15T00:00:00.000Z'),
      notes: 'Incomplete legacy invoice',
    });

    // Test A: Garage creates token for own valid invoice
    let validRawToken = '';
    try {
      const res = makeRes();
      await controller.createServiceImportToken(
        { user: store.users.get(String(garageAId)), body: { invoiceId: String(validStructuredInvoiceId) } },
        res,
        (err) => { throw err; }
      );
      assert.strictEqual(res.statusCode, 201);
      assert.strictEqual(res.body.success, true);
      assert(tokenHelper.isValidRawImportToken(res.body.data.token));
      assert.strictEqual(res.body.data.tokenHash, undefined);
      validRawToken = res.body.data.token;

      const storedDoc = await ServiceImportToken.findOne({ tokenHash: tokenHelper.hashImportToken(validRawToken) });
      assert(storedDoc, 'Token hash should be stored');
      assert.strictEqual(storedDoc.token, undefined, 'Raw token must NEVER be stored');
      assert.strictEqual(storedDoc.tokenHash, tokenHelper.hashImportToken(validRawToken));
      record('A', 'Garage creates token for own valid invoice (201, raw token once, hash stored)', true);
    } catch (err) {
      record('A', 'Garage creates token', false, err.message);
    }

    // Test B: Garage B tries Garage A's invoice -> 403
    try {
      const res = makeRes();
      await controller.createServiceImportToken(
        { user: store.users.get(String(garageBId)), body: { invoiceId: String(validStructuredInvoiceId) } },
        res,
        (err) => { throw err; }
      );
      assert.strictEqual(res.statusCode, 403);
      record('B', 'Cross-garage token generation blocked (403)', true);
    } catch (err) {
      record('B', 'Cross-garage token generation', false, err.message);
    }

    // Test C: Incomplete invoice (no serviceRecordId + missing structured fields) -> 400
    try {
      const res = makeRes();
      await controller.createServiceImportToken(
        { user: store.users.get(String(garageAId)), body: { invoiceId: String(incompleteInvoiceId) } },
        res,
        (err) => { throw err; }
      );
      assert.strictEqual(res.statusCode, 400);
      assert(res.body.message.includes('mileage') && res.body.message.includes('serviceType') && res.body.message.includes('workPerformed'));
      record('C', 'Invoice missing required structured fields and serviceRecordId rejected (400)', true);
    } catch (err) {
      record('C', 'Incomplete invoice rejected', false, err.message);
    }

    // Test D: Owner A previews valid token + owns vehicle -> safe preview DTO
    try {
      const res = makeRes();
      await controller.previewServiceImport(
        { user: store.users.get(String(ownerAId)), params: { token: validRawToken } },
        res,
        (err) => { throw err; }
      );
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.success, true);
      assert.strictEqual(res.body.data.vehicle.registrationNumber, 'WP CAB-9988');
      assert.strictEqual(res.body.data.garage.name, 'Perera Auto Works');
      assert.strictEqual(res.body.data.garage.verified, true);
      assert.strictEqual(res.body.data.invoice.invoiceNumber, 'INV-2026-10001');
      assert.strictEqual(res.body.data.invoice.existingServiceRecord, false);
      const serialized = JSON.stringify(res.body);
      assert(!serialized.includes('tokenHash'));
      assert(!serialized.includes('garageA@private.test'));
      assert(!serialized.includes('ownerA@private.test'));
      assert(!serialized.includes('+9477'));
      record('D', 'Owner preview valid token returns minimal safe DTO without PII/tokenHash', true);
    } catch (err) {
      record('D', 'Owner preview valid token', false, err.message);
    }

    // Test E: Owner B (does NOT own vehicle) -> 403 and zero service details
    try {
      const res = makeRes();
      await controller.previewServiceImport(
        { user: store.users.get(String(ownerBId)), params: { token: validRawToken } },
        res,
        (err) => { throw err; }
      );
      assert.strictEqual(res.statusCode, 403);
      assert.strictEqual(res.body.data, undefined);
      assert(!JSON.stringify(res.body).includes('INV-2026-10001'));
      assert(!JSON.stringify(res.body).includes('Perera Auto Works'));
      record('E', 'Non-owner preview blocked (403) with zero invoice/service disclosure', true);
    } catch (err) {
      record('E', 'Non-owner preview rejection', false, err.message);
    }

    // Test F: Expired, revoked, imported, and missing token preview rejected cleanly
    try {
      const expiredRaw = tokenHelper.generateRawImportToken();
      await ServiceImportToken.create({
        tokenHash: tokenHelper.hashImportToken(expiredRaw),
        invoiceId: validStructuredInvoiceId,
        vehicleId: vehicleAId,
        garageId: garageAId,
        status: 'active',
        expiresAt: new Date(Date.now() - 60000),
      });
      const resExp = makeRes();
      await controller.previewServiceImport({ user: store.users.get(String(ownerAId)), params: { token: expiredRaw } }, resExp, (e) => { throw e; });
      assert.strictEqual(resExp.statusCode, 410);

      const revokedRaw = tokenHelper.generateRawImportToken();
      await ServiceImportToken.create({
        tokenHash: tokenHelper.hashImportToken(revokedRaw),
        invoiceId: validStructuredInvoiceId,
        vehicleId: vehicleAId,
        garageId: garageAId,
        status: 'revoked',
        expiresAt: new Date(Date.now() + 600000),
      });
      const resRev = makeRes();
      await controller.previewServiceImport({ user: store.users.get(String(ownerAId)), params: { token: revokedRaw } }, resRev, (e) => { throw e; });
      assert.strictEqual(resRev.statusCode, 410);

      const importedRaw = tokenHelper.generateRawImportToken();
      await ServiceImportToken.create({
        tokenHash: tokenHelper.hashImportToken(importedRaw),
        invoiceId: validStructuredInvoiceId,
        vehicleId: vehicleAId,
        garageId: garageAId,
        status: 'imported',
        expiresAt: new Date(Date.now() + 600000),
      });
      const resImp = makeRes();
      await controller.previewServiceImport({ user: store.users.get(String(ownerAId)), params: { token: importedRaw } }, resImp, (e) => { throw e; });
      assert.strictEqual(resImp.statusCode, 409);

      const missingRaw = tokenHelper.generateRawImportToken();
      const resMiss = makeRes();
      await controller.previewServiceImport({ user: store.users.get(String(ownerAId)), params: { token: missingRaw } }, resMiss, (e) => { throw e; });
      assert.strictEqual(resMiss.statusCode, 404);

      record('F', 'Expired (410), revoked (410), imported (409), and missing (404) tokens rejected clearly', true);
    } catch (err) {
      record('F', 'Rejected token states', false, err.message);
    }

    // Test G: Confirm Case 1 (existing ServiceRecord already linked on invoice) -> no duplicate
    try {
      const existingSRId = new mongoose.Types.ObjectId();
      store.serviceRecords.set(String(existingSRId), {
        _id: existingSRId,
        vehicleId: vehicleAId,
        garageId: garageAId,
        garageName: 'Perera Auto Works',
        serviceDate: new Date('2026-09-01T00:00:00.000Z'),
        mileage: 51000,
        serviceType: 'Brake Service',
        workPerformed: 'Replaced front brake pads',
        partsReplaced: ['Brake Pads'],
        labourCost: 3000,
        partsCost: 8000,
        totalCost: 11000,
        recordSource: 'verified_garage',
        verificationStatus: 'verified',
      });
      const case1InvoiceId = new mongoose.Types.ObjectId();
      store.invoices.set(String(case1InvoiceId), {
        _id: case1InvoiceId,
        garageId: garageAId,
        vehicleId: vehicleAId,
        serviceRecordId: existingSRId,
        invoiceNumber: 'INV-2026-CASE1',
        labourCost: 3000,
        partsCost: 8000,
        totalAmount: 11000,
        issueDate: new Date('2026-09-01T00:00:00.000Z'),
      });

      const tokRes = makeRes();
      await controller.createServiceImportToken(
        { user: store.users.get(String(garageAId)), body: { invoiceId: String(case1InvoiceId) } },
        tokRes,
        (e) => { throw e; }
      );
      assert.strictEqual(tokRes.statusCode, 201);
      const case1RawToken = tokRes.body.data.token;

      const srCountBefore = store.serviceRecords.size;
      const expCountBefore = store.expenses.length;
      const confRes = makeRes();
      await controller.confirmServiceImport(
        { user: store.users.get(String(ownerAId)), body: { token: case1RawToken } },
        confRes,
        (e) => { throw e; }
      );
      assert.strictEqual(confRes.statusCode, 200);
      assert.strictEqual(confRes.body.success, true);
      assert.strictEqual(confRes.body.alreadyLinked, true);
      assert.strictEqual(String(confRes.body.serviceRecord._id), String(existingSRId));
      assert.strictEqual(store.serviceRecords.size, srCountBefore, 'Case 1 must not create duplicate ServiceRecord');
      assert.strictEqual(store.expenses.length, expCountBefore, 'Case 1 must not create duplicate Expense');

      const tokAfter = await ServiceImportToken.findOne({ tokenHash: tokenHelper.hashImportToken(case1RawToken) });
      assert.strictEqual(tokAfter.status, 'imported');
      assert.strictEqual(String(tokAfter.usedBy), String(ownerAId));
      assert.strictEqual(String(tokAfter.serviceRecordId), String(existingSRId));
      record('G', 'Confirm Case 1 links existing ServiceRecord without duplicate record or expense', true);
    } catch (err) {
      record('G', 'Confirm Case 1', false, err.message);
    }

    // Test H: Confirm Case 2 (no ServiceRecord) -> creates one verified ServiceRecord & links invoice
    try {
      const srCountBefore = store.serviceRecords.size;
      const expCountBefore = store.expenses.length;
      const confRes = makeRes();
      await controller.confirmServiceImport(
        { user: store.users.get(String(ownerAId)), body: { token: validRawToken } },
        confRes,
        (e) => { throw e; }
      );
      assert.strictEqual(confRes.statusCode, 201);
      assert.strictEqual(confRes.body.success, true);
      assert.strictEqual(confRes.body.alreadyLinked, false);
      assert.strictEqual(store.serviceRecords.size, srCountBefore + 1);
      assert.strictEqual(store.expenses.length, expCountBefore + 1);

      const createdSR = confRes.body.serviceRecord;
      assert.strictEqual(createdSR.recordSource, 'verified_garage');
      assert.strictEqual(createdSR.verificationStatus, 'verified');
      assert.strictEqual(String(createdSR.invoiceId), String(validStructuredInvoiceId));
      assert.strictEqual(createdSR.invoiceNumber, 'INV-2026-10001');
      assert.strictEqual(createdSR.totalCost, 21600);

      const updatedInv = store.invoices.get(String(validStructuredInvoiceId));
      assert.strictEqual(String(updatedInv.serviceRecordId), String(createdSR._id));

      const tokAfter = await ServiceImportToken.findOne({ tokenHash: tokenHelper.hashImportToken(validRawToken) });
      assert.strictEqual(tokAfter.status, 'imported');
      assert.strictEqual(String(tokAfter.serviceRecordId), String(createdSR._id));
      record('H', 'Confirm Case 2 creates one verified ServiceRecord, links invoice, and syncs single Expense', true);
    } catch (err) {
      record('H', 'Confirm Case 2', false, err.message);
    }

    // Test I: Re-scan / re-confirm same token -> 409, zero duplicate writes
    try {
      const srCountBefore = store.serviceRecords.size;
      const expCountBefore = store.expenses.length;
      const reRes = makeRes();
      await controller.confirmServiceImport(
        { user: store.users.get(String(ownerAId)), body: { token: validRawToken } },
        reRes,
        (e) => { throw e; }
      );
      assert.strictEqual(reRes.statusCode, 409);
      assert.strictEqual(store.serviceRecords.size, srCountBefore);
      assert.strictEqual(store.expenses.length, expCountBefore);
      record('I', 'Re-confirming imported token returns 409 with zero duplicate writes', true);
    } catch (err) {
      record('I', 'Re-confirm duplicate rejection', false, err.message);
    }

    // Test J: Duplicate race (E11000 on ServiceRecord.invoiceId) + partial unique index verification
    try {
      const raceInvoiceId = new mongoose.Types.ObjectId();
      store.invoices.set(String(raceInvoiceId), {
        _id: raceInvoiceId,
        garageId: garageAId,
        vehicleId: vehicleAId,
        serviceRecordId: null,
        invoiceNumber: 'INV-2026-RACE1',
        serviceDate: new Date('2026-11-01T00:00:00.000Z'),
        mileage: 55000,
        serviceType: 'Oil Change',
        workPerformed: 'Synthetic oil change',
        partsReplaced: ['Oil'],
        labourCost: 1500,
        partsCost: 5000,
        totalAmount: 6500,
        issueDate: new Date('2026-11-01T00:00:00.000Z'),
      });
      const tokRes = makeRes();
      await controller.createServiceImportToken(
        { user: store.users.get(String(garageAId)), body: { invoiceId: String(raceInvoiceId) } },
        tokRes,
        (e) => { throw e; }
      );
      const raceRawToken = tokRes.body.data.token;

      // Simulate E11000 race during confirm
      store.simulateDuplicateRaceOnNextCreate = true;
      const raceRes = makeRes();
      await controller.confirmServiceImport(
        { user: store.users.get(String(ownerAId)), body: { token: raceRawToken } },
        raceRes,
        (e) => { throw e; }
      );
      assert.strictEqual(raceRes.statusCode, 200);
      assert.strictEqual(raceRes.body.alreadyLinked, true);
      assert(raceRes.body.serviceRecord && raceRes.body.serviceRecord._id);

      // Verify schema partial unique indexes exist on both models
      const invIndexes = GarageInvoice.schema.indexes();
      const srIndexes = ServiceRecord.schema.indexes();
      assert(
        invIndexes.some(([keys, opts]) => keys.serviceRecordId === 1 && opts.unique && opts.partialFilterExpression),
        'Missing partial unique index on GarageInvoice.serviceRecordId'
      );
      assert(
        srIndexes.some(([keys, opts]) => keys.invoiceId === 1 && opts.unique && opts.partialFilterExpression),
        'Missing partial unique index on ServiceRecord.invoiceId'
      );
      record('J', 'E11000 duplicate race resolves cleanly without 500; partial unique indexes verified', true);
    } catch (err) {
      record('J', 'Duplicate race & partial unique indexes', false, err.message);
    }

    // Test K: Raw token never in schema/DB & tokenHash never returned
    try {
      assert(!ServiceImportToken.schema.path('token'), 'ServiceImportToken schema must not define raw token field');
      assert(ServiceImportToken.schema.path('tokenHash'), 'ServiceImportToken schema must define tokenHash');
      for (const tokDoc of store.tokens.values()) {
        assert.strictEqual(tokDoc.token, undefined);
        assert(/^[a-f0-9]{64}$/.test(tokDoc.tokenHash));
      }
      record('K', 'Raw token never stored in DB and tokenHash never exposed', true);
    } catch (err) {
      record('K', 'Token hash storage check', false, err.message);
    }

    // Test L: Vehicle mileage/date moves forward only (never decreases)
    try {
      // After Test H (mileage 54200, date 2026-10-15), vehicleA should have moved forward from 50000 / 2026-06-01
      assert.strictEqual(vehicleA.currentMileage, 54200);
      assert.strictEqual(new Date(vehicleA.lastServiceDate).toISOString(), '2026-10-15T00:00:00.000Z');

      // Now import an OLDER invoice (mileage 42000, date 2025-05-01) -> must NOT decrease mileage or date!
      const olderInvoiceId = new mongoose.Types.ObjectId();
      store.invoices.set(String(olderInvoiceId), {
        _id: olderInvoiceId,
        garageId: garageAId,
        vehicleId: vehicleAId,
        serviceRecordId: null,
        invoiceNumber: 'INV-2025-OLD',
        serviceDate: new Date('2025-05-01T00:00:00.000Z'),
        mileage: 42000,
        serviceType: 'Past Inspection',
        workPerformed: 'Historical safety inspection',
        partsReplaced: [],
        labourCost: 2000,
        partsCost: 0,
        totalAmount: 2000,
        issueDate: new Date('2025-05-01T00:00:00.000Z'),
      });
      const tokRes = makeRes();
      await controller.createServiceImportToken(
        { user: store.users.get(String(garageAId)), body: { invoiceId: String(olderInvoiceId) } },
        tokRes,
        (e) => { throw e; }
      );
      const olderConf = makeRes();
      await controller.confirmServiceImport(
        { user: store.users.get(String(ownerAId)), body: { token: tokRes.body.data.token } },
        olderConf,
        (e) => { throw e; }
      );
      assert.strictEqual(olderConf.statusCode, 201);
      assert.strictEqual(vehicleA.currentMileage, 54200, 'Vehicle mileage must never decrease');
      assert.strictEqual(
        new Date(vehicleA.lastServiceDate).toISOString(),
        '2026-10-15T00:00:00.000Z',
        'Vehicle lastServiceDate must never move backward'
      );
      record('L', 'Vehicle currentMileage and lastServiceDate advance monotonically and never decrease', true);
    } catch (err) {
      record('L', 'Monotonic vehicle mileage/date update', false, err.message);
    }
  } finally {
    User.findById = orig.UserFindById;
    Vehicle.findById = orig.VehicleFindById;
    GarageInvoice.findById = orig.InvoiceFindById;
    GarageInvoice.updateOne = orig.InvoiceUpdateOne;
    ServiceRecord.findById = orig.SRFindById;
    ServiceRecord.findOne = orig.SRFindOne;
    ServiceRecord.create = orig.SRCreate;
    ServiceRecord.updateOne = orig.SRUpdateOne;
    ServiceImportToken.create = orig.TokenCreate;
    ServiceImportToken.findOne = orig.TokenFindOne;
    ServiceImportToken.findOneAndUpdate = orig.TokenFindOneAndUpdate;
    ServiceImportToken.updateOne = orig.TokenUpdateOne;
    Expense.findOne = orig.ExpenseFindOne;
    Expense.create = orig.ExpenseCreate;
    AuditLog.create = orig.AuditCreate;
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nStep 14B Test Summary: ${passed}/${results.length} passed`);
  if (passed !== results.length) {
    process.exit(1);
  }
};

run();
