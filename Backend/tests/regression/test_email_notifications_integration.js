'use strict';

/**
 * AutoCare 360 — Email + In-App Notification Integration Test Suite (15 Cases)
 * - ZERO live database connections or mutations.
 * - ZERO real outbound emails (uses mocked Nodemailer transporter).
 * - Covers Garage verification, Account status, Verified Service Record, Quotation send & decision,
 *   Invoice issue, Service QR Import confirm, Ownership Transfers (request/accept/reject/cancel),
 *   Document Expiry deduplication, User Preferences + Critical override, SMTP failure isolation,
 *   HTML escaping & branding, and Frontend/env truthfulness checks.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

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

function loadWithMocks(targetRelPath, mocks, extraResetRelPaths = []) {
  const fullPath = path.join(REPO_ROOT, targetRelPath);
  const baseDir = path.dirname(fullPath);
  const saved = [];

  for (const [relReq, mockExports] of Object.entries(mocks)) {
    const resolved = require.resolve(path.resolve(baseDir, relReq));
    saved.push([resolved, require.cache[resolved]]);
    require.cache[resolved] = {
      id: resolved,
      filename: resolved,
      loaded: true,
      exports: mockExports,
    };
  }

  for (const rel of extraResetRelPaths) {
    const resolved = require.resolve(path.join(REPO_ROOT, rel));
    saved.push([resolved, require.cache[resolved]]);
    delete require.cache[resolved];
  }

  const targetResolved = require.resolve(fullPath);
  saved.push([targetResolved, require.cache[targetResolved]]);
  delete require.cache[targetResolved];

  const loaded = require(fullPath);

  loaded.__restore = () => {
    for (let i = saved.length - 1; i >= 0; i -= 1) {
      const [resolved, prev] = saved[i];
      if (prev) require.cache[resolved] = prev;
      else delete require.cache[resolved];
    }
  };
  return loaded;
}

const results = [];
async function runTest(num, name, fn) {
  try {
    await fn();
    results.push({ num, name, status: 'PASS' });
    console.log(`[PASS] Test ${num}: ${name}`);
  } catch (err) {
    results.push({ num, name, status: 'FAIL', error: err.message });
    console.error(`[FAIL] Test ${num}: ${name}\n  -> ${err.message}`);
  }
}

// Configure fake SMTP env for mocked Nodemailer tests (never connects to network)
const savedEnv = {
  NODE_ENV: process.env.NODE_ENV,
  SMTP_HOST: process.env.SMTP_HOST,
  SMTP_PORT: process.env.SMTP_PORT,
  SMTP_USER: process.env.SMTP_USER,
  SMTP_PASS: process.env.SMTP_PASS,
  SMTP_FROM: process.env.SMTP_FROM,
  SMTP_SECURE: process.env.SMTP_SECURE,
  FRONTEND_URL: process.env.FRONTEND_URL,
};

process.env.NODE_ENV = 'test';
process.env.SMTP_HOST = 'smtp.mock.local';
process.env.SMTP_PORT = '587';
process.env.SMTP_USER = 'mock-sender@autocare360.test';
process.env.SMTP_PASS = 'mock-only-not-a-real-secret';
process.env.SMTP_FROM = '"AutoCare 360" <noreply@autocare360.test>';
process.env.SMTP_SECURE = 'false';
process.env.FRONTEND_URL = 'https://autocare360.example';

(async () => {
  const sentEmails = [];
  let failNextSmtp = false;

  const mockNodemailer = {
    createTransport: () => ({
      sendMail: async (mailOptions) => {
        if (failNextSmtp) {
          throw new Error('Mock SMTP ECONNREFUSED');
        }
        sentEmails.push(mailOptions);
        return { messageId: `mock-msg-${sentEmails.length}` };
      },
    }),
  };

  // Inject mocked nodemailer into require.cache so ALL emailService calls use it safely
  const nodemailerResolved = require.resolve(path.join(BACKEND_ROOT, 'node_modules/nodemailer'));
  const origNodemailerCache = require.cache[nodemailerResolved];
  require.cache[nodemailerResolved] = {
    id: nodemailerResolved,
    filename: nodemailerResolved,
    loaded: true,
    exports: mockNodemailer,
  };

  const resetEmails = () => {
    sentEmails.length = 0;
    failNextSmtp = false;
  };

  const ADMIN_ID = new mongoose.Types.ObjectId();
  const GARAGE_ID = new mongoose.Types.ObjectId();
  const OWNER_A_ID = new mongoose.Types.ObjectId();
  const OWNER_B_ID = new mongoose.Types.ObjectId();
  const VEHICLE_ID = new mongoose.Types.ObjectId();
  const INVOICE_ID = new mongoose.Types.ObjectId();
  const QUOTATION_ID = new mongoose.Types.ObjectId();
  const TRANSFER_ID = new mongoose.Types.ObjectId();

  try {
    // =========================================================================
    // TEST 1: Garage Verification Approval (in-app + email)
    // =========================================================================
    await runTest(1, 'Admin garage approval creates "Garage account approved" notification and sends email', async () => {
      resetEmails();
      const createdNotifs = [];
      const garageDoc = {
        _id: GARAGE_ID,
        fullName: 'Nimal Fernando',
        displayName: 'Lanka Precision Motors',
        workshopName: 'Lanka Precision Motors',
        email: 'workshop@lankaprecision.test',
        role: 'garage',
        status: 'pending',
        rejectionReason: '',
        verifiedAt: null,
        async save() { return this; },
      };

      const adminCtrl = loadWithMocks(
        'Backend/src/controllers/adminController.js',
        {
          '../models/User': {
            findOne: async () => garageDoc,
            findById: async () => garageDoc,
          },
          '../models/Vehicle': {},
          '../models/ServiceRecord': {},
          '../models/AuditLog': { create: async () => ({}) },
          '../models/Expense': {},
          '../models/Notification': {
            create: async (doc) => {
              createdNotifs.push(doc);
              return { _id: new mongoose.Types.ObjectId(), ...doc };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        const res = makeRes();
        await adminCtrl.verifyGarage(
          {
            params: { id: GARAGE_ID.toString() },
            user: { _id: ADMIN_ID, fullName: 'Platform Admin', role: 'admin' },
          },
          res,
          (e) => { throw e; }
        );
        assert.strictEqual(res.statusCode, 200);
        assert.strictEqual(createdNotifs.length, 1);
        assert.strictEqual(createdNotifs[0].title, 'Garage account approved');
        assert(createdNotifs[0].message.includes('Lanka Precision Motors'));
        assert.strictEqual(sentEmails.length, 1);
        assert.strictEqual(sentEmails[0].to, 'workshop@lankaprecision.test');
        assert(sentEmails[0].subject.includes('Garage Account Approved'));
        assert(sentEmails[0].html.includes('Lanka Precision Motors'));
        assert(sentEmails[0].html.includes('This is an automated notification from AutoCare 360.'));
      } finally {
        adminCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 2: Garage Rejection/Suspension with real rejectionReason (never invented)
    // =========================================================================
    await runTest(2, 'Admin garage rejection/suspension creates notification & email with real reason only', async () => {
      resetEmails();
      const createdNotifs = [];
      const garageDoc = {
        _id: GARAGE_ID,
        fullName: 'Kasun Silva',
        workshopName: 'Metro Auto Care',
        email: 'metro@garage.test',
        role: 'garage',
        status: 'pending',
        rejectionReason: '',
        async save() { return this; },
      };

      const adminCtrl = loadWithMocks(
        'Backend/src/controllers/adminController.js',
        {
          '../models/User': {
            findOne: async () => garageDoc,
            findById: async () => garageDoc,
          },
          '../models/Vehicle': {},
          '../models/ServiceRecord': {},
          '../models/AuditLog': { create: async () => ({}) },
          '../models/Expense': {},
          '../models/Notification': {
            create: async (doc) => {
              createdNotifs.push(doc);
              return { _id: new mongoose.Types.ObjectId(), ...doc };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        const res = makeRes();
        await adminCtrl.updateGarageStatus(
          {
            params: { id: GARAGE_ID.toString() },
            body: { status: 'suspended', rejectionReason: 'Business registration document expired' },
            user: { _id: ADMIN_ID, fullName: 'Platform Admin', role: 'admin' },
          },
          res,
          (e) => { throw e; }
        );
        assert.strictEqual(res.statusCode, 200);
        assert.strictEqual(createdNotifs.length, 1);
        assert(createdNotifs[0].message.includes('Metro Auto Care'));
        assert(createdNotifs[0].message.includes('Business registration document expired'));
        assert.strictEqual(sentEmails.length, 1);
        assert.strictEqual(sentEmails[0].to, 'metro@garage.test');
        assert(sentEmails[0].html.includes('Business registration document expired'));
      } finally {
        adminCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 3: Account status change (suspend & reactivate) cannot be muted
    // =========================================================================
    await runTest(3, 'Account status suspension/reactivation sends critical notification & email even if optional alerts disabled', async () => {
      resetEmails();
      const createdNotifs = [];
      const ownerDoc = {
        _id: OWNER_A_ID,
        fullName: 'Dilshan Perera',
        email: 'dilshan@owner.test',
        role: 'owner',
        status: 'active',
        notificationPreferences: {
          inAppNotifications: false,
          emailNotifications: false,
          serviceEmails: false,
        },
        async save() { return this; },
      };

      const adminCtrl = loadWithMocks(
        'Backend/src/controllers/adminController.js',
        {
          '../models/User': { findById: async () => ownerDoc },
          '../models/Vehicle': {},
          '../models/ServiceRecord': {},
          '../models/AuditLog': { create: async () => ({}) },
          '../models/Expense': {},
          '../models/Notification': {
            create: async (doc) => {
              createdNotifs.push(doc);
              return { _id: new mongoose.Types.ObjectId(), ...doc };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        const resSuspend = makeRes();
        await adminCtrl.updateUserStatus(
          {
            params: { id: OWNER_A_ID.toString() },
            body: { status: 'suspended', reason: 'Policy review' },
            user: { _id: ADMIN_ID, fullName: 'Platform Admin', role: 'admin' },
          },
          resSuspend,
          (e) => { throw e; }
        );
        assert.strictEqual(resSuspend.statusCode, 200);
        assert.strictEqual(createdNotifs.length, 1);
        assert.strictEqual(sentEmails.length, 1);
        assert.strictEqual(sentEmails[0].to, 'dilshan@owner.test');
        assert(sentEmails[0].subject.includes('Suspended'));

        const resReactivate = makeRes();
        await adminCtrl.updateUserStatus(
          {
            params: { id: OWNER_A_ID.toString() },
            body: { status: 'active' },
            user: { _id: ADMIN_ID, fullName: 'Platform Admin', role: 'admin' },
          },
          resReactivate,
          (e) => { throw e; }
        );
        assert.strictEqual(resReactivate.statusCode, 200);
        assert.strictEqual(createdNotifs.length, 2);
        assert.strictEqual(sentEmails.length, 2);
        assert(sentEmails[1].subject.includes('Active'));
      } finally {
        adminCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 4: Verified Service Record created by Garage -> Owner notification + email
    // =========================================================================
    await runTest(4, 'Garage verified service record notifies & emails owner without leaking attachment URLs', async () => {
      resetEmails();
      const createdNotifs = [];
      const ownerDoc = {
        _id: OWNER_A_ID,
        fullName: 'Saman Kumara',
        email: 'saman@owner.test',
        notificationPreferences: { inAppNotifications: true, serviceReminders: true, emailNotifications: true, serviceEmails: true },
      };
      const vehicleDoc = {
        _id: VEHICLE_ID,
        ownerId: OWNER_A_ID,
        registrationNumber: 'WP CAB-4590',
        manufacturer: 'Toyota',
        model: 'Aqua',
        currentMileage: 42000,
        async save() { return this; },
      };

      const serviceCtrl = loadWithMocks(
        'Backend/src/controllers/serviceController.js',
        {
          '../models/User': { findById: async () => ownerDoc },
          '../models/Vehicle': { findById: async () => vehicleDoc },
          '../models/ServiceRecord': {
            create: async (doc) => ({ _id: new mongoose.Types.ObjectId(), ...doc }),
          },
          '../models/VehicleDocument': { create: async (doc) => doc },
          '../models/AuditLog': { create: async () => ({}) },
          '../models/Expense': { create: async () => ({}) },
          '../models/GarageInvoice': {
            countDocuments: async () => 5,
            create: async (doc) => doc,
          },
          '../models/Notification': {
            create: async (doc) => {
              createdNotifs.push(doc);
              return { _id: new mongoose.Types.ObjectId(), ...doc };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        const res = makeRes();
        await serviceCtrl.createServiceRecord(
          {
            params: {},
            user: {
              _id: GARAGE_ID,
              role: 'garage',
              status: 'active',
              workshopName: 'Kandy Hybrid Care',
              fullName: 'Kandy Hybrid Care',
            },
            body: {
              vehicleId: VEHICLE_ID.toString(),
              serviceDate: '2026-12-10',
              mileage: 45500,
              serviceType: 'Full Hybrid Service',
              workPerformed: 'Engine oil, filter, brake inspection',
              labourCost: 6500,
              partsCost: 12000,
            },
          },
          res,
          (e) => { throw e; }
        );
        assert.strictEqual(res.statusCode, 201);
        assert.strictEqual(createdNotifs.length, 1);
        assert.strictEqual(sentEmails.length, 1);
        assert.strictEqual(sentEmails[0].to, 'saman@owner.test');
        assert(sentEmails[0].html.includes('WP CAB-4590'));
        assert(sentEmails[0].html.includes('Kandy Hybrid Care'));
        assert(sentEmails[0].html.includes('Full Hybrid Service'));
        assert(!sentEmails[0].html.includes('/api/documents/files/'));
      } finally {
        serviceCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 5: Quotation sent by Garage -> Owner notification + email (draft skipped)
    // =========================================================================
    await runTest(5, 'Garage sent quotation notifies & emails owner; draft quotation does not email owner', async () => {
      resetEmails();
      const createdNotifs = [];
      const ownerDoc = {
        _id: OWNER_A_ID,
        fullName: 'Nadeesha Jayasinghe',
        email: 'nadeesha@owner.test',
        notificationPreferences: { inAppNotifications: true, serviceReminders: true, emailNotifications: true, quotationEmails: true },
      };
      const vehicleDoc = {
        _id: VEHICLE_ID,
        ownerId: OWNER_A_ID,
        registrationNumber: 'WP KQ-7712',
        manufacturer: 'Honda',
        model: 'Fit',
      };

      const garageCtrl = loadWithMocks(
        'Backend/src/controllers/garageController.js',
        {
          '../models/User': { findById: async () => ownerDoc },
          '../models/Vehicle': { findById: async () => vehicleDoc },
          '../models/ServiceRecord': {},
          '../models/Quotation': {
            create: async (doc) => ({ _id: QUOTATION_ID, ...doc }),
          },
          '../models/GarageInvoice': {},
          '../models/AuditLog': { create: async () => ({}) },
          '../models/Expense': {},
          '../models/VehicleDocument': {},
          '../models/ShareLink': {},
          '../models/Notification': {
            create: async (doc) => {
              createdNotifs.push(doc);
              return { _id: new mongoose.Types.ObjectId(), ...doc };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        // Draft should NOT send owner notification or email
        const resDraft = makeRes();
        await garageCtrl.createQuotation(
          {
            user: { _id: GARAGE_ID, role: 'garage', status: 'active', workshopName: 'Colombo Auto Hub' },
            body: {
              vehicleId: VEHICLE_ID.toString(),
              items: [{ description: 'Brake Pads', quantity: 1, unitPrice: 14500 }],
              status: 'draft',
            },
          },
          resDraft,
          (e) => { throw e; }
        );
        assert.strictEqual(resDraft.statusCode, 201);
        assert.strictEqual(createdNotifs.length, 0);
        assert.strictEqual(sentEmails.length, 0);

        // Sent quotation SHOULD create notification + send email
        const resSent = makeRes();
        await garageCtrl.createQuotation(
          {
            user: { _id: GARAGE_ID, role: 'garage', status: 'active', workshopName: 'Colombo Auto Hub' },
            body: {
              vehicleId: VEHICLE_ID.toString(),
              items: [{ description: 'Brake Pads', quantity: 1, unitPrice: 14500 }],
              status: 'sent',
            },
          },
          resSent,
          (e) => { throw e; }
        );
        assert.strictEqual(resSent.statusCode, 201);
        assert.strictEqual(createdNotifs.length, 1);
        assert.strictEqual(sentEmails.length, 1);
        assert.strictEqual(sentEmails[0].to, 'nadeesha@owner.test');
        assert(sentEmails[0].html.includes('WP KQ-7712'));
        assert(sentEmails[0].html.includes('Colombo Auto Hub'));
        assert(sentEmails[0].html.includes('14,500.00'));
      } finally {
        garageCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 6: Quotation accepted & declined by Owner -> Garage notification + email
    // =========================================================================
    await runTest(6, 'Owner accepting and declining quotation notifies & emails Garage for both statuses', async () => {
      resetEmails();
      const createdNotifs = [];
      const garageUser = {
        _id: GARAGE_ID,
        fullName: 'Galle Auto Care',
        workshopName: 'Galle Auto Care',
        email: 'service@galleauto.test',
        notificationPreferences: { inAppNotifications: true, serviceReminders: true, emailNotifications: true, quotationEmails: true },
      };
      const quotationDoc = {
        _id: QUOTATION_ID,
        garageId: GARAGE_ID,
        vehicleId: VEHICLE_ID,
        quotationNumber: 'QT-881201',
        totalAmount: 22500,
        status: 'sent',
        async save() { return this; },
      };
      const vehicleDoc = {
        _id: VEHICLE_ID,
        ownerId: OWNER_A_ID,
        registrationNumber: 'SP CAE-3310',
        manufacturer: 'Suzuki',
        model: 'Wagon R',
      };

      const vehicleCtrl = loadWithMocks(
        'Backend/src/controllers/vehicleController.js',
        {
          '../models/User': { findById: async () => garageUser },
          '../models/Vehicle': { findById: async () => vehicleDoc },
          '../models/Quotation': { findById: async () => quotationDoc },
          '../models/AuditLog': { create: async () => ({}) },
          '../models/Notification': {
            create: async (doc) => {
              createdNotifs.push(doc);
              return { _id: new mongoose.Types.ObjectId(), ...doc };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        const resAccept = makeRes();
        await vehicleCtrl.updateQuotationStatus(
          {
            params: { id: QUOTATION_ID.toString() },
            body: { status: 'accepted' },
            user: { _id: OWNER_A_ID, role: 'owner', fullName: 'Ruwan Bandara' },
          },
          resAccept,
          (e) => { throw e; }
        );
        assert.strictEqual(resAccept.statusCode, 200);
        assert.strictEqual(createdNotifs.length, 1);
        assert.strictEqual(sentEmails.length, 1);
        assert.strictEqual(sentEmails[0].to, 'service@galleauto.test');
        assert(sentEmails[0].subject.includes('Accepted'));

        const resDecline = makeRes();
        await vehicleCtrl.updateQuotationStatus(
          {
            params: { id: QUOTATION_ID.toString() },
            body: { status: 'declined' },
            user: { _id: OWNER_A_ID, role: 'owner', fullName: 'Ruwan Bandara' },
          },
          resDecline,
          (e) => { throw e; }
        );
        assert.strictEqual(resDecline.statusCode, 200);
        assert.strictEqual(createdNotifs.length, 2);
        assert.strictEqual(sentEmails.length, 2);
        assert(sentEmails[1].subject.includes('Declined'));
      } finally {
        vehicleCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 7: Invoice issued by Garage -> Owner notification + email (no raw QR token)
    // =========================================================================
    await runTest(7, 'Garage invoice creation notifies & emails Owner without exposing raw tokens or private URLs', async () => {
      resetEmails();
      const createdNotifs = [];
      const ownerDoc = {
        _id: OWNER_A_ID,
        fullName: 'Chamara Wijesinghe',
        email: 'chamara@owner.test',
        notificationPreferences: { inAppNotifications: true, serviceReminders: true, emailNotifications: true, serviceEmails: true },
      };
      const vehicleDoc = {
        _id: VEHICLE_ID,
        ownerId: OWNER_A_ID,
        registrationNumber: 'WP CBJ-9021',
        manufacturer: 'Toyota',
        model: 'Vitz',
      };

      const garageCtrl = loadWithMocks(
        'Backend/src/controllers/garageController.js',
        {
          '../models/User': { findById: async () => ownerDoc },
          '../models/Vehicle': { findById: async () => vehicleDoc },
          '../models/ServiceRecord': {},
          '../models/Quotation': {},
          '../models/GarageInvoice': {
            create: async (doc) => ({ _id: INVOICE_ID, createdAt: new Date(), ...doc }),
          },
          '../models/AuditLog': { create: async () => ({}) },
          '../models/Expense': {},
          '../models/VehicleDocument': {},
          '../models/ShareLink': {},
          '../models/Notification': {
            create: async (doc) => {
              createdNotifs.push(doc);
              return { _id: new mongoose.Types.ObjectId(), ...doc };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        const res = makeRes();
        await garageCtrl.createInvoice(
          {
            user: { _id: GARAGE_ID, role: 'garage', status: 'active', workshopName: 'Negombo Service Point' },
            body: {
              vehicleId: VEHICLE_ID.toString(),
              serviceDate: '2026-12-15',
              mileage: 61200,
              serviceType: 'Transmission Fluid Change',
              workPerformed: 'ATF flush and strainer clean',
              labourCost: 5000,
              partsCost: 13500,
            },
          },
          res,
          (e) => { throw e; }
        );
        assert.strictEqual(res.statusCode, 201);
        assert.strictEqual(createdNotifs.length, 1);
        assert.strictEqual(sentEmails.length, 1);
        assert.strictEqual(sentEmails[0].to, 'chamara@owner.test');
        assert(sentEmails[0].html.includes('WP CBJ-9021'));
        assert(sentEmails[0].html.includes('Negombo Service Point'));
        assert(sentEmails[0].html.includes('18,500.00'));
        assert(!sentEmails[0].html.includes('/api/documents/files/'));
        assert(!sentEmails[0].html.includes('importToken='));
      } finally {
        garageCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 8: Service QR Import Confirmation -> Garage notification + email (no raw token)
    // =========================================================================
    await runTest(8, 'Owner confirming Service QR import notifies & emails Garage without leaking raw token', async () => {
      resetEmails();
      const createdNotifs = [];
      const tokenHelper = require(path.join(BACKEND_ROOT, 'src/utils/serviceImportToken'));
      const rawToken = tokenHelper.generateRawImportToken();
      const tokenHash = tokenHelper.hashImportToken(rawToken);

      const garageDoc = {
        _id: GARAGE_ID,
        role: 'garage',
        status: 'active',
        fullName: 'Matara Motor Works',
        workshopName: 'Matara Motor Works',
        email: 'billing@mataramotors.test',
        notificationPreferences: { inAppNotifications: true, serviceReminders: true, emailNotifications: true, serviceEmails: true },
      };
      const vehicleDoc = {
        _id: VEHICLE_ID,
        ownerId: OWNER_A_ID,
        registrationNumber: 'SP CAB-6120',
        manufacturer: 'Mazda',
        model: 'Demio',
        currentMileage: 50000,
        async save() { return this; },
      };
      const invoiceDoc = {
        _id: INVOICE_ID,
        garageId: GARAGE_ID,
        vehicleId: VEHICLE_ID,
        serviceRecordId: null,
        invoiceNumber: 'INV-2026-88412',
        serviceDate: new Date('2026-12-18'),
        mileage: 54000,
        serviceType: 'Periodic Service',
        workPerformed: 'Oil and filter replacement',
        labourCost: 4000,
        partsCost: 9000,
        totalAmount: 13000,
      };
      const tokenDoc = {
        _id: new mongoose.Types.ObjectId(),
        tokenHash,
        invoiceId: INVOICE_ID,
        garageId: GARAGE_ID,
        vehicleId: VEHICLE_ID,
        status: 'active',
        expiresAt: new Date(Date.now() + 3600000),
      };

      const importCtrl = loadWithMocks(
        'Backend/src/controllers/serviceImportController.js',
        {
          '../models/User': { findById: async () => garageDoc },
          '../models/Vehicle': { findById: async () => vehicleDoc },
          '../models/GarageInvoice': {
            findById: async () => invoiceDoc,
            updateOne: async () => ({ modifiedCount: 1 }),
          },
          '../models/ServiceRecord': {
            findById: async () => null,
            findOne: async () => null,
            create: async (doc) => ({ _id: new mongoose.Types.ObjectId(), ...doc }),
            updateOne: async () => ({ modifiedCount: 1 }),
          },
          '../models/ServiceImportToken': {
            findOne: async () => tokenDoc,
            findOneAndUpdate: async () => ({ ...tokenDoc, status: 'imported' }),
            updateOne: async () => ({ modifiedCount: 1 }),
          },
          '../models/Expense': {
            findOne: async () => null,
            create: async (doc) => doc,
          },
          '../models/AuditLog': { create: async () => ({}) },
          '../models/Notification': {
            create: async (doc) => {
              createdNotifs.push(doc);
              return { _id: new mongoose.Types.ObjectId(), ...doc };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        const res = makeRes();
        await importCtrl.confirmServiceImport(
          {
            user: { _id: OWNER_A_ID, role: 'owner', fullName: 'Tharindu Silva' },
            body: { token: rawToken },
          },
          res,
          (e) => { throw e; }
        );
        assert.strictEqual(res.statusCode, 201);
        assert.strictEqual(createdNotifs.length, 1);
        assert.strictEqual(createdNotifs[0].userId.toString(), GARAGE_ID.toString());
        assert.strictEqual(sentEmails.length, 1);
        assert.strictEqual(sentEmails[0].to, 'billing@mataramotors.test');
        assert(sentEmails[0].html.includes('INV-2026-88412'));
        assert(!sentEmails[0].html.includes(rawToken), 'Raw QR token must NEVER appear in email HTML');
        assert(!sentEmails[0].text.includes(rawToken), 'Raw QR token must NEVER appear in email text');
      } finally {
        importCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 9: Ownership Transfer Requested -> Receiver notification + email (privacy safe)
    // =========================================================================
    await runTest(9, 'Transfer request notifies & emails recipient without leaking sender phone', async () => {
      resetEmails();
      const createdNotifs = [];
      const recipientUser = {
        _id: OWNER_B_ID,
        fullName: 'Amaya Fernando',
        email: 'amaya@buyer.test',
        role: 'owner',
        status: 'active',
        notificationPreferences: { inAppNotifications: true, emailNotifications: true, transferEmails: true },
      };
      const vehicleDoc = {
        _id: VEHICLE_ID,
        ownerId: OWNER_A_ID,
        registrationNumber: 'WP CAT-2190',
        manufacturer: 'Nissan',
        model: 'Leaf',
      };

      const transferCtrl = loadWithMocks(
        'Backend/src/controllers/transferController.js',
        {
          '../models/User': {
            findOne: async () => recipientUser,
            findById: async () => recipientUser,
          },
          '../models/Vehicle': { findById: async () => vehicleDoc },
          '../models/TransferRequest': {
            findOne: async () => null,
            create: async (doc) => ({ _id: TRANSFER_ID, ...doc }),
          },
          '../models/AuditLog': { create: async () => ({}) },
          '../models/ShareLink': {},
          '../models/VehicleDocument': {},
          '../models/Expense': {},
          '../models/Notification': {
            create: async (doc) => {
              createdNotifs.push(doc);
              return { _id: new mongoose.Types.ObjectId(), ...doc };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        const res = makeRes();
        await transferCtrl.createTransferRequest(
          {
            params: {},
            user: {
              _id: OWNER_A_ID,
              role: 'owner',
              fullName: 'Ishara Mendis',
              email: 'ishara@seller.test',
              phone: '+94 77 999 0000',
            },
            body: {
              vehicleId: VEHICLE_ID.toString(),
              recipientEmail: 'amaya@buyer.test',
              recipientName: 'Amaya',
              transferReason: 'Private vehicle sale',
            },
          },
          res,
          (e) => { throw e; }
        );
        assert.strictEqual(res.statusCode, 201);
        assert.strictEqual(createdNotifs.length, 1);
        assert.strictEqual(createdNotifs[0].userId.toString(), OWNER_B_ID.toString());
        assert.strictEqual(sentEmails.length, 1);
        assert.strictEqual(sentEmails[0].to, 'amaya@buyer.test');
        assert(sentEmails[0].html.includes('WP CAT-2190'));
        assert(!sentEmails[0].html.includes('+94 77 999 0000'), 'Sender phone must not be leaked in transfer request email');
      } finally {
        transferCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 10: Ownership Transfer Accepted, Rejected & Cancelled
    // =========================================================================
    await runTest(10, 'Transfer accept/reject notifies & emails sender; cancel notifies & emails receiver', async () => {
      resetEmails();
      const createdNotifs = [];
      const senderUser = {
        _id: OWNER_A_ID,
        fullName: 'Ishara Mendis',
        email: 'ishara@seller.test',
        role: 'owner',
        status: 'active',
        notificationPreferences: { inAppNotifications: true, emailNotifications: true, transferEmails: true },
      };
      const receiverUser = {
        _id: OWNER_B_ID,
        fullName: 'Amaya Fernando',
        email: 'amaya@buyer.test',
        role: 'owner',
        status: 'active',
        notificationPreferences: { inAppNotifications: true, emailNotifications: true, transferEmails: true },
      };
      const vehicleDoc = {
        _id: VEHICLE_ID,
        ownerId: OWNER_A_ID,
        registrationNumber: 'WP CAT-2190',
        manufacturer: 'Nissan',
        model: 'Leaf',
        async save() { return this; },
      };

      const makeTransferDoc = () => ({
        _id: TRANSFER_ID,
        vehicleId: VEHICLE_ID,
        fromOwnerId: OWNER_A_ID,
        toOwnerId: OWNER_B_ID,
        recipientEmail: 'amaya@buyer.test',
        recipientName: 'Amaya',
        status: 'pending',
        notes: '',
        async save() { return this; },
      });

      let currentTransfer = makeTransferDoc();

      const transferCtrl = loadWithMocks(
        'Backend/src/controllers/transferController.js',
        {
          '../models/User': {
            findById: async (id) =>
              String(id) === OWNER_A_ID.toString() ? senderUser : receiverUser,
          },
          '../models/Vehicle': { findById: async () => vehicleDoc },
          '../models/TransferRequest': { findById: async () => currentTransfer },
          '../models/AuditLog': { create: async () => ({}) },
          '../models/ShareLink': { updateMany: async () => ({}) },
          '../models/VehicleDocument': { updateMany: async () => ({}) },
          '../models/Expense': { updateMany: async () => ({}) },
          '../models/Notification': {
            create: async (doc) => {
              createdNotifs.push(doc);
              return { _id: new mongoose.Types.ObjectId(), ...doc };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      // Stub mongoose.startSession to fall back cleanly to sequential update without live Mongo
      const origStartSession = mongoose.startSession;
      mongoose.startSession = async () => ({
        startTransaction() {},
        async commitTransaction() { throw new Error('Transactions are not supported'); },
        async abortTransaction() {},
        endSession() {},
      });

      try {
        // 1) Accept
        currentTransfer = makeTransferDoc();
        const resAccept = makeRes();
        await transferCtrl.acceptTransferRequest(
          { params: { id: TRANSFER_ID.toString() }, user: receiverUser },
          resAccept,
          (e) => { throw e; }
        );
        assert.strictEqual(resAccept.statusCode, 200);
        assert.strictEqual(sentEmails[0].to, 'ishara@seller.test');
        assert(sentEmails[0].subject.includes('Accepted'));

        // 2) Reject
        currentTransfer = makeTransferDoc();
        const resReject = makeRes();
        await transferCtrl.rejectTransferRequest(
          { params: { id: TRANSFER_ID.toString() }, body: { notes: 'Wrong vehicle plate' }, user: receiverUser },
          resReject,
          (e) => { throw e; }
        );
        assert.strictEqual(resReject.statusCode, 200);
        assert.strictEqual(sentEmails[1].to, 'ishara@seller.test');
        assert(sentEmails[1].subject.includes('Declined'));

        // 3) Cancel
        currentTransfer = makeTransferDoc();
        const resCancel = makeRes();
        await transferCtrl.cancelTransferRequest(
          { params: { id: TRANSFER_ID.toString() }, user: senderUser },
          resCancel,
          (e) => { throw e; }
        );
        assert.strictEqual(resCancel.statusCode, 200);
        assert.strictEqual(sentEmails[2].to, 'amaya@buyer.test');
        assert(sentEmails[2].subject.includes('Cancelled'));
        assert.strictEqual(createdNotifs.length, 3);
      } finally {
        mongoose.startSession = origStartSession;
        transferCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 11: Document Expiry Notifications + Deduplicated Emails
    // =========================================================================
    await runTest(11, 'Document expiry sends real notifications & emails once per reminder window (no duplicates on re-check)', async () => {
      resetEmails();
      const storedNotifs = [];
      const ownerDoc = {
        _id: OWNER_A_ID,
        fullName: 'Harsha Fernando',
        email: 'harsha@owner.test',
        notificationPreferences: {
          inAppNotifications: true,
          documentExpiryAlerts: true,
          emailNotifications: true,
          documentExpiryEmails: true,
        },
      };
      const soonDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
      const vehicleDoc = {
        _id: VEHICLE_ID,
        ownerId: OWNER_A_ID,
        registrationNumber: 'WP CBK-5501',
        manufacturer: 'Toyota',
        model: 'Corolla',
        status: 'Active',
        insuranceExpiryDate: soonDate,
        revenueLicenseExpiryDate: soonDate,
        emissionTestExpiryDate: soonDate,
      };

      const notifCtrl = loadWithMocks(
        'Backend/src/controllers/notificationController.js',
        {
          '../models/User': { findById: async () => ownerDoc },
          '../models/Vehicle': { find: async () => [vehicleDoc] },
          '../models/Notification': {
            findOne: async (query) => {
              if (query.dedupKey) {
                return storedNotifs.find((n) => n.dedupKey === query.dedupKey) || null;
              }
              return (
                storedNotifs.find(
                  (n) =>
                    String(n.vehicleId) === String(query.vehicleId) &&
                    n.type === query.type
                ) || null
              );
            },
            create: async (doc) => {
              const rec = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...doc };
              storedNotifs.push(rec);
              return rec;
            },
            updateOne: async (filter, update) => {
              const item = storedNotifs.find((n) => String(n._id) === String(filter._id));
              if (item && update.$set) Object.assign(item, update.$set);
              return { modifiedCount: item ? 1 : 0 };
            },
          },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        // First run: generates 3 notifications + 3 emails
        await notifCtrl.checkAndGenerateExpiryNotifications(OWNER_A_ID);
        assert.strictEqual(storedNotifs.length, 3);
        assert.strictEqual(sentEmails.length, 3);
        for (const n of storedNotifs) {
          assert(!n.message.includes('Ceylinco General Insurance'), 'Must not contain hardcoded insurer fallback');
          assert(!n.message.includes('DriveGreen / Laugfs Eco'), 'Must not contain hardcoded VET fallback');
          assert(n.emailSentAt instanceof Date, 'emailSentAt should be stamped after email delivery');
        }

        // Second run immediately after: MUST produce 0 duplicate notifications and 0 duplicate emails!
        await notifCtrl.checkAndGenerateExpiryNotifications(OWNER_A_ID);
        assert.strictEqual(storedNotifs.length, 3, 'Repeated expiry check must not create duplicate notifications');
        assert.strictEqual(sentEmails.length, 3, 'Repeated expiry check must not send duplicate emails');
      } finally {
        notifCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 12: User Notification Preferences + Settings API Validation
    // =========================================================================
    await runTest(12, 'Notification settings API persists all 8 real preferences, rejects fake SMS/Push, and suppresses disabled optional emails', async () => {
      resetEmails();
      const ownerDoc = {
        _id: OWNER_A_ID,
        notificationPreferences: {
          inAppNotifications: true,
          serviceReminders: true,
          documentExpiryAlerts: true,
          emailNotifications: true,
          serviceEmails: true,
          documentExpiryEmails: true,
          quotationEmails: true,
          transferEmails: true,
        },
        async save() { return this; },
      };

      const notifCtrl = loadWithMocks(
        'Backend/src/controllers/notificationController.js',
        {
          '../models/User': {
            findById: () => ({
              select: async () => ownerDoc,
              then: (res, rej) => Promise.resolve(ownerDoc).then(res, rej),
            }),
          },
          '../models/Vehicle': {},
          '../models/Notification': {},
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      const notifSvc = require(path.join(BACKEND_ROOT, 'src/services/notificationService'));

      try {
        // Reject fake SMS channel
        const resInvalid = makeRes();
        await notifCtrl.updateNotificationSettings(
          { user: { _id: OWNER_A_ID }, body: { smsNotifications: true } },
          resInvalid,
          (e) => { throw e; }
        );
        assert.strictEqual(resInvalid.statusCode, 400);

        // Disable quotationEmails & serviceEmails
        const resPatch = makeRes();
        await notifCtrl.updateNotificationSettings(
          { user: { _id: OWNER_A_ID }, body: { quotationEmails: false, serviceEmails: false } },
          resPatch,
          (e) => { throw e; }
        );
        assert.strictEqual(resPatch.statusCode, 200);
        assert.strictEqual(resPatch.body.data.settings.quotationEmails, false);
        assert.strictEqual(resPatch.body.data.settings.serviceEmails, false);
        assert.strictEqual(resPatch.body.data.settings.transferEmails, true);

        // Verify preference evaluator respects disabled optional email categories but NEVER disables critical
        assert.strictEqual(await notifSvc.shouldSendEmailNotification(OWNER_A_ID, 'quotationEmails', ownerDoc), false);
        assert.strictEqual(await notifSvc.shouldSendEmailNotification(OWNER_A_ID, 'transferEmails', ownerDoc), true);
        assert.strictEqual(await notifSvc.shouldSendEmailNotification(OWNER_A_ID, 'critical', ownerDoc), true);
      } finally {
        notifCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 13: SMTP Failure Isolation (business op succeeds cleanly, no secret logged)
    // =========================================================================
    await runTest(13, 'SMTP outage never crashes or rolls back primary business operation and logs no secrets', async () => {
      resetEmails();
      failNextSmtp = true;
      const warnLogs = [];
      const origWarn = console.warn;
      console.warn = (...args) => warnLogs.push(args.join(' '));

      const garageDoc = {
        _id: GARAGE_ID,
        fullName: 'Gampaha Workshop',
        workshopName: 'Gampaha Workshop',
        email: 'owner@gampaha.test',
        role: 'garage',
        status: 'pending',
        async save() { return this; },
      };

      const adminCtrl = loadWithMocks(
        'Backend/src/controllers/adminController.js',
        {
          '../models/User': { findOne: async () => garageDoc, findById: async () => garageDoc },
          '../models/Vehicle': {},
          '../models/ServiceRecord': {},
          '../models/AuditLog': { create: async () => ({}) },
          '../models/Expense': {},
          '../models/Notification': { create: async (doc) => ({ _id: new mongoose.Types.ObjectId(), ...doc }) },
        },
        ['Backend/src/services/notificationService.js', 'Backend/src/services/emailService.js']
      );

      try {
        const res = makeRes();
        await adminCtrl.verifyGarage(
          {
            params: { id: GARAGE_ID.toString() },
            user: { _id: ADMIN_ID, fullName: 'Platform Admin', role: 'admin' },
          },
          res,
          (e) => { throw e; }
        );
        assert.strictEqual(res.statusCode, 200, 'Business action MUST still succeed when SMTP fails');
        assert.strictEqual(garageDoc.status, 'active');
        assert(!warnLogs.some((l) => l.includes(process.env.SMTP_PASS)), 'SMTP password must never be logged');
      } finally {
        console.warn = origWarn;
        adminCtrl.__restore();
      }
    });

    // =========================================================================
    // TEST 14: HTML Escaping, AutoCare 360 Branding & Password Reset Preservation
    // =========================================================================
    await runTest(14, 'Email templates escape XSS payloads, include AutoCare 360 branding/footer without tracking pixels, and preserve password reset', async () => {
      resetEmails();
      delete require.cache[require.resolve(path.join(BACKEND_ROOT, 'src/services/emailService.js'))];
      const emailService = require(path.join(BACKEND_ROOT, 'src/services/emailService.js'));

      const xssName = '<script>alert("xss")</script> & "Workshop"';
      const result = await emailService.sendGarageApprovedEmail({
        to: 'partner@workshop.test',
        workshopName: xssName,
        fullName: 'Owner',
        verifiedAt: new Date('2026-12-20'),
      });
      assert.strictEqual(result.delivered, true);
      const html = sentEmails[0].html;
      assert(!html.includes('<script>'), 'Raw <script> tag must be HTML-escaped');
      assert(html.includes('&lt;script&gt;'), 'Escaped script tag expected');
      assert(html.includes('#0056A2') && html.includes('#50B748') && html.includes('#00B4EB'), 'Brand palette expected');
      assert(html.includes('This is an automated notification from AutoCare 360.'), 'Required footer missing');
      assert(!/<img\b/i.test(html), 'Email HTML must not include external tracking pixels/images');

      // Password reset email remains functional
      const resetRes = await emailService.sendResetCodeEmail('reset@user.test', '738291');
      assert.strictEqual(resetRes.delivered, true);
      assert(sentEmails[1].text.includes('738291'));
    });

    // =========================================================================
    // TEST 15: Frontend Preferences & Static Truthfulness / Hygiene Checks
    // =========================================================================
    await runTest(15, 'Frontend NotificationSettingsPage exposes real email preferences (no SMS/Push) and env example has placeholders only', () => {
      const settingsPage = readText('Frontend/src/pages/notifications/NotificationSettingsPage.tsx');
      const envExample = readText('Backend/.env.example');
      const notifCtrlSrc = readText('Backend/src/controllers/notificationController.js');

      for (const key of [
        'emailNotifications',
        'serviceEmails',
        'quotationEmails',
        'transferEmails',
        'documentExpiryEmails',
      ]) {
        assert(settingsPage.includes(key), `NotificationSettingsPage missing real preference: ${key}`);
      }
      assert(!/smsNotifications|pushNotifications/i.test(settingsPage), 'Must not include fake SMS or Push toggles');
      assert(!settingsPage.includes('delivers in-app notifications only'), 'Outdated in-app-only banner must be updated');

      assert(envExample.includes('SMTP_HOST='), 'Backend/.env.example must define SMTP_HOST');
      assert(envExample.includes('SMTP_PASS=<your-smtp-password>'), 'Backend/.env.example must keep SMTP_PASS placeholder');
      assert(!notifCtrlSrc.includes('Ceylinco General Insurance'), 'Removed hardcoded insurer fallback');
      assert(!notifCtrlSrc.includes('DriveGreen / Laugfs Eco'), 'Removed hardcoded VET center fallback');

      // Verify email CTA paths match real React routes (no broken /transfer-ownership or /documents links)
      const emailSvcSrc = readText('Backend/src/services/emailService.js');
      assert(!emailSvcSrc.includes("'/transfer-ownership'"), 'Transfer email CTA must point to real /vehicles/transfer route');
      assert(!emailSvcSrc.includes("ctaPath: '/documents'"), 'Expiry email CTA must point to real /vehicles/:id/documents or /vehicles route');

      // Verify db.js uses Atlas-safe timeout & bounded retry without credential logging
      const dbJsSrc = readText('Backend/src/config/db.js');
      assert(dbJsSrc.includes('serverSelectionTimeoutMS: 20000'), 'db.js must use 20s serverSelectionTimeoutMS for Atlas');
      assert(dbJsSrc.includes('maxAttempts = 3'), 'db.js must implement bounded retry on transient connection failure');
      assert(!dbJsSrc.includes('console.log(uri') && !dbJsSrc.includes('process.env.MONGO_URI)'), 'db.js must never log MONGO_URI');

      // Verify documentController syncs compliance expiry dates to Vehicle
      const docCtrlSrc = readText('Backend/src/controllers/documentController.js');
      assert(docCtrlSrc.includes('vehicle.insuranceExpiryDate = parsedExpiryDate'), 'documentController must sync insurance expiry date');
      assert(docCtrlSrc.includes('vehicle.revenueLicenseExpiryDate = parsedExpiryDate'), 'documentController must sync revenue licence expiry date');
      assert(docCtrlSrc.includes('vehicle.emissionTestExpiryDate = parsedExpiryDate'), 'documentController must sync emission test expiry date');
    });
  } finally {
    // Restore mocked nodemailer & env vars cleanly
    if (origNodemailerCache) require.cache[nodemailerResolved] = origNodemailerCache;
    else delete require.cache[nodemailerResolved];

    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nEMAIL + NOTIFICATIONS INTEGRATION SUMMARY: PASS=${passed} FAIL=${failed} TOTAL=${results.length}`);
  if (failed > 0) {
    process.exit(1);
  }
})();
