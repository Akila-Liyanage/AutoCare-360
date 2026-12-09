'use strict';

/**
 * Fix 8 Automated Verification Suite (Tests A–P)
 * - ZERO live database connections or mutations (in-memory mocks + static source checks).
 * - Verifies nodemailer installation, SMTP env documentation, forgot-password / resend-code
 *   response uniformity & production devCode suppression, Garage service-list tenant scoping,
 *   Owner service-history preservation, authenticated Blob attachment fetch & revocation,
 *   and QRCodeSharingPage fake-data cleanup & real-token enforcement.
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
  const EXPECTED_GENERIC_MSG =
    'If an account exists for this email, a reset code has been sent.';

  // TEST A: nodemailer declared in Backend/package.json & resolvable
  await runTest('A', 'nodemailer is declared in Backend/package.json and resolves cleanly', () => {
    const pkg = JSON.parse(readText('Backend/package.json'));
    assert(pkg.dependencies && pkg.dependencies.nodemailer, 'nodemailer must be in Backend/package.json dependencies');
    const nodemailer = require(path.join(BACKEND_ROOT, 'node_modules/nodemailer'));
    assert.strictEqual(typeof nodemailer.createTransport, 'function', 'nodemailer.createTransport must be a function');
  });

  // TEST B: SMTP env example uses SMTP_FROM / SMTP_SECURE and removes EMAIL_FROM
  await runTest('B', 'Backend/.env.example documents SMTP_FROM and SMTP_SECURE without obsolete EMAIL_FROM', () => {
    const envExample = readText('Backend/.env.example');
    assert(envExample.includes('SMTP_HOST='), 'Missing SMTP_HOST');
    assert(envExample.includes('SMTP_PORT='), 'Missing SMTP_PORT');
    assert(envExample.includes('SMTP_USER='), 'Missing SMTP_USER');
    assert(envExample.includes('SMTP_PASS='), 'Missing SMTP_PASS');
    assert(envExample.includes('SMTP_FROM='), 'Missing SMTP_FROM');
    assert(envExample.includes('SMTP_SECURE='), 'Missing SMTP_SECURE');
    assert(!envExample.includes('EMAIL_FROM='), 'Obsolete EMAIL_FROM must be removed');
  });

  // Setup mock authController for Tests C–F
  const USER_ID = new mongoose.Types.ObjectId();
  const KNOWN_EMAIL = 'owner.fix8@example.com';
  const UNKNOWN_EMAIL = 'nonexistent.fix8@example.com';
  const storedUser = {
    _id: USER_ID,
    fullName: 'Fix8 Owner',
    email: KNOWN_EMAIL,
    role: 'owner',
    status: 'active',
    tokenVersion: 0,
  };

  let resetDocs = [];
  let smtpMode = 'delivered';

  const authCtrl = loadWithMocks('Backend/src/controllers/authController.js', {
    '../models/User': {
      findOne: async ({ email }) => (email === KNOWN_EMAIL ? storedUser : null),
    },
    '../models/PasswordReset': {
      deleteMany: async ({ email }) => {
        resetDocs = resetDocs.filter((d) => d.email !== email);
      },
      create: async (doc) => {
        const rec = { _id: new mongoose.Types.ObjectId(), ...doc };
        resetDocs.push(rec);
        return rec;
      },
    },
    '../services/emailService': {
      sendResetCodeEmail: async (_email, _code) => {
        if (smtpMode === 'failed') {
          return {
            success: false,
            delivered: false,
            method: 'smtp',
            error: 'SMTP connection refused',
          };
        }
        return {
          success: true,
          delivered: true,
          method: 'smtp',
          messageId: 'mock-msg-id-001',
        };
      },
    },
    '../config/env': {
      getJwtSecret: () => 'fix8-unit-test-secret-key-0123456789abcdef0123456789abcdef',
    },
  });

  // TEST C: forgot-password unknown email -> generic 200 response
  await runTest('C', 'forgot-password unknown email returns generic HTTP 200 response', async () => {
    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const res = makeRes();
      await authCtrl.forgotPassword({ body: { email: UNKNOWN_EMAIL } }, res, (e) => { throw e; });
      assert.strictEqual(res.statusCode, 200);
      assert.deepStrictEqual(res.body, {
        success: true,
        message: EXPECTED_GENERIC_MSG,
      });
    } finally {
      process.env.NODE_ENV = origEnv;
    }
  });

  // TEST D: forgot-password known email + SMTP failure -> identical generic 200 response & cleans up reset record
  await runTest('D', 'forgot-password known email + SMTP failure returns identical generic 200 and removes unusable reset record', async () => {
    const origEnv = process.env.NODE_ENV;
    const origErr = console.error;
    const errorLogs = [];
    console.error = (...args) => errorLogs.push(args.join(' '));
    process.env.NODE_ENV = 'production';
    smtpMode = 'failed';
    resetDocs = [];
    try {
      const resUnknown = makeRes();
      await authCtrl.forgotPassword({ body: { email: UNKNOWN_EMAIL } }, resUnknown, (e) => { throw e; });

      const resKnownFail = makeRes();
      await authCtrl.forgotPassword({ body: { email: KNOWN_EMAIL } }, resKnownFail, (e) => { throw e; });

      assert.strictEqual(resKnownFail.statusCode, 200);
      assert.deepStrictEqual(resKnownFail.body, resUnknown.body);
      assert.strictEqual(resKnownFail.body.devCode, undefined);
      assert.strictEqual(resetDocs.length, 0, 'Failed SMTP delivery must not leave usable PasswordReset record');
      assert(errorLogs.length >= 1, 'Expected safe internal error log on SMTP failure');
      assert(!errorLogs.some((l) => /\b\d{6}\b/.test(l)), 'Internal error log must never contain 6-digit OTP');
    } finally {
      console.error = origErr;
      process.env.NODE_ENV = origEnv;
      smtpMode = 'delivered';
    }
  });

  // TEST E: resend-code unknown/known (+ SMTP failure) does not enumerate
  await runTest('E', 'resend-code returns identical generic 200 for unknown, known-success, and known-SMTP-failure', async () => {
    const origEnv = process.env.NODE_ENV;
    const origErr = console.error;
    console.error = () => {};
    process.env.NODE_ENV = 'production';
    try {
      smtpMode = 'delivered';
      const rUnknown = makeRes();
      await authCtrl.resendCode({ body: { email: UNKNOWN_EMAIL } }, rUnknown, (e) => { throw e; });

      const rKnownOk = makeRes();
      await authCtrl.resendCode({ body: { email: KNOWN_EMAIL } }, rKnownOk, (e) => { throw e; });

      smtpMode = 'failed';
      resetDocs = [];
      const rKnownFail = makeRes();
      await authCtrl.resendCode({ body: { email: KNOWN_EMAIL } }, rKnownFail, (e) => { throw e; });

      assert.strictEqual(rUnknown.statusCode, 200);
      assert.strictEqual(rKnownOk.statusCode, 200);
      assert.strictEqual(rKnownFail.statusCode, 200);
      assert.deepStrictEqual(rKnownOk.body, rUnknown.body);
      assert.deepStrictEqual(rKnownFail.body, rUnknown.body);
      assert.strictEqual(resetDocs.length, 0, 'Failed resend SMTP delivery must clear reset record');
    } finally {
      console.error = origErr;
      process.env.NODE_ENV = origEnv;
      smtpMode = 'delivered';
    }
  });

  // TEST F: Production never returns devCode & emailService sends via Nodemailer transport without logging OTP
  await runTest('F', 'Production never returns devCode and emailService uses Nodemailer transport cleanly', async () => {
    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    smtpMode = 'delivered';
    try {
      const rForgot = makeRes();
      await authCtrl.forgotPassword({ body: { email: KNOWN_EMAIL } }, rForgot, (e) => { throw e; });
      assert.strictEqual(rForgot.statusCode, 200);
      assert.strictEqual(rForgot.body.devCode, undefined);

      const rResend = makeRes();
      await authCtrl.resendCode({ body: { email: KNOWN_EMAIL } }, rResend, (e) => { throw e; });
      assert.strictEqual(rResend.statusCode, 200);
      assert.strictEqual(rResend.body.devCode, undefined);
    } finally {
      process.env.NODE_ENV = origEnv;
    }

    // Verify emailService creates Nodemailer transport and sends email truthfully when SMTP configured
    const emailServicePath = path.join(BACKEND_ROOT, 'src/services/emailService.js');
    delete require.cache[require.resolve(emailServicePath)];
    const emailService = require(emailServicePath);

    const savedVars = {
      NODE_ENV: process.env.NODE_ENV,
      SMTP_HOST: process.env.SMTP_HOST,
      SMTP_PORT: process.env.SMTP_PORT,
      SMTP_USER: process.env.SMTP_USER,
      SMTP_PASS: process.env.SMTP_PASS,
      SMTP_FROM: process.env.SMTP_FROM,
      SMTP_SECURE: process.env.SMTP_SECURE,
    };
    const logged = [];
    const origLog = console.log;
    console.log = (...a) => logged.push(a.join(' '));
    let sentMailPayload = null;
    let transportConfig = null;

    try {
      process.env.NODE_ENV = 'production';
      process.env.SMTP_HOST = 'smtp.test.local';
      process.env.SMTP_PORT = '587';
      process.env.SMTP_USER = 'smtp-user';
      process.env.SMTP_PASS = 'smtp-pass';
      process.env.SMTP_FROM = '"AutoCare 360" <noreply@test.local>';
      process.env.SMTP_SECURE = 'false';

      const fakeNodemailer = {
        createTransport: (cfg) => {
          transportConfig = cfg;
          return {
            sendMail: async (mail) => {
              sentMailPayload = mail;
              return { messageId: '<test-msg@test.local>' };
            },
          };
        },
      };

      const res = await emailService.sendResetCodeEmail(KNOWN_EMAIL, '739104', {
        nodemailer: fakeNodemailer,
      });
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.delivered, true);
      assert.strictEqual(res.method, 'smtp');
      assert.strictEqual(transportConfig.secure, false);
      assert.strictEqual(sentMailPayload.from, '"AutoCare 360" <noreply@test.local>');
      assert.strictEqual(sentMailPayload.to, KNOWN_EMAIL);
      assert(!logged.some((l) => l.includes('739104')), 'OTP must never be printed in production');
    } finally {
      console.log = origLog;
      for (const [k, v] of Object.entries(savedVars)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  authCtrl.__restore();

  // Setup mock serviceController for Tests G–K
  const OWNER_A_ID = new mongoose.Types.ObjectId();
  const OWNER_B_ID = new mongoose.Types.ObjectId();
  const GARAGE_A_ID = new mongoose.Types.ObjectId();
  const GARAGE_B_ID = new mongoose.Types.ObjectId();
  const VEHICLE_ID = new mongoose.Types.ObjectId();

  const vehicleDoc = {
    _id: VEHICLE_ID,
    ownerId: OWNER_A_ID,
    registrationNumber: 'WP FIX-8001',
  };

  const allRecordsForVehicle = [
    {
      _id: new mongoose.Types.ObjectId(),
      vehicleId: VEHICLE_ID,
      garageId: null,
      recordSource: 'self_reported',
      verificationStatus: 'self_reported',
      serviceType: 'Owner Oil Top-Up',
      totalCost: 3500,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      vehicleId: VEHICLE_ID,
      garageId: GARAGE_A_ID,
      garageName: 'Garage A Workshop',
      recordSource: 'verified_garage',
      verificationStatus: 'verified',
      serviceType: 'Brake Pad Replacement',
      totalCost: 18500,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      vehicleId: VEHICLE_ID,
      garageId: GARAGE_B_ID,
      garageName: 'Garage B Competitor',
      recordSource: 'verified_garage',
      verificationStatus: 'verified',
      serviceType: 'Timing Belt Replacement',
      totalCost: 62000,
      notes: 'Competitor private quote notes',
      invoiceUrl: '/api/documents/files/srv-competitor-inv.pdf',
    },
  ];

  let lastServiceFindQuery = null;
  const serviceCtrl = loadWithMocks('Backend/src/controllers/serviceController.js', {
    '../models/Vehicle': {
      findById: async (id) => (String(id) === String(VEHICLE_ID) ? vehicleDoc : null),
    },
    '../models/ServiceRecord': {
      find: (query) => {
        lastServiceFindQuery = query;
        const matched = allRecordsForVehicle.filter((rec) => {
          if (query.vehicleId && String(rec.vehicleId) !== String(query.vehicleId)) return false;
          if (query.garageId !== undefined) {
            return rec.garageId && String(rec.garageId) === String(query.garageId);
          }
          return true;
        });
        return {
          sort: async () => matched,
        };
      },
    },
    '../models/AuditLog': {},
    '../models/Expense': {},
    '../models/Notification': {},
    '../models/GarageInvoice': {},
  });

  // TEST G: Owner GET /services?vehicleId gets BOTH self_reported + verified records
  await runTest('G', 'Owner GET /services?vehicleId receives both own self_reported and verified Garage records', async () => {
    lastServiceFindQuery = null;
    const res = makeRes();
    await serviceCtrl.getVehicleServiceRecords(
      {
        params: {},
        query: { vehicleId: String(VEHICLE_ID) },
        user: { _id: OWNER_A_ID, role: 'owner', status: 'active' },
      },
      res,
      (e) => { throw e; }
    );
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(lastServiceFindQuery.garageId, undefined, 'Owner query must NOT apply garageId filter');
    assert.strictEqual(res.body.data.records.length, 3);
    assert(res.body.data.records.some((r) => r.recordSource === 'self_reported'));
    assert(res.body.data.records.some((r) => r.recordSource === 'verified_garage'));

    // Unrelated Owner B must still receive 403
    const resOtherOwner = makeRes();
    await serviceCtrl.getVehicleServiceRecords(
      {
        params: {},
        query: { vehicleId: String(VEHICLE_ID) },
        user: { _id: OWNER_B_ID, role: 'owner', status: 'active' },
      },
      resOtherOwner,
      (e) => { throw e; }
    );
    assert.strictEqual(resOtherOwner.statusCode, 403);
  });

  // TEST H: Garage A GET /services?vehicleId gets ONLY Garage A records
  let garageARecords = [];
  await runTest('H', 'Active Garage A GET /services?vehicleId receives ONLY Garage A records', async () => {
    lastServiceFindQuery = null;
    const res = makeRes();
    await serviceCtrl.getVehicleServiceRecords(
      {
        params: {},
        query: { vehicleId: String(VEHICLE_ID) },
        user: { _id: GARAGE_A_ID, role: 'garage', status: 'active' },
      },
      res,
      (e) => { throw e; }
    );
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(String(lastServiceFindQuery.garageId), String(GARAGE_A_ID));
    garageARecords = res.body.data.records;
    assert.strictEqual(garageARecords.length, 1);
    assert.strictEqual(String(garageARecords[0].garageId), String(GARAGE_A_ID));
  });

  // TEST I: Garage A cannot receive Garage B records
  await runTest('I', 'Garage A cannot receive Garage B records, pricing, notes, or attachments', () => {
    assert(
      !garageARecords.some((r) => String(r.garageId) === String(GARAGE_B_ID)),
      'Garage B records must never be returned to Garage A'
    );
  });

  // TEST J: Garage cannot receive Owner self_reported records
  await runTest('J', 'Garage cannot receive Owner self_reported records', () => {
    assert(
      !garageARecords.some((r) => r.recordSource === 'self_reported' || r.garageId === null),
      'Owner self_reported records must never be returned to Garage callers'
    );
  });

  // TEST K: Pending Garage remains blocked
  await runTest('K', 'Pending Garage remains blocked (403) on GET /services?vehicleId', async () => {
    const res = makeRes();
    await serviceCtrl.getVehicleServiceRecords(
      {
        params: {},
        query: { vehicleId: String(VEHICLE_ID) },
        user: { _id: GARAGE_A_ID, role: 'garage', status: 'pending' },
      },
      res,
      (e) => { throw e; }
    );
    assert.strictEqual(res.statusCode, 403);
  });

  serviceCtrl.__restore();

  // TEST L: ServiceRecordDetailsModal uses authenticated blob fetch
  await runTest('L', 'ServiceRecordDetailsModal uses authenticated Blob fetch without raw protected URLs', () => {
    const helperSrc = readText('Frontend/src/utils/authenticatedAttachment.ts');
    const modalSrc = readText('Frontend/src/components/modals/ServiceRecordDetailsModal.tsx');

    assert(helperSrc.includes("responseType: 'blob'"), 'Helper must fetch with responseType: blob');
    assert(helperSrc.includes('api.get<Blob>'), 'Helper must use authenticated api client');
    assert(helperSrc.includes('URL.createObjectURL('), 'Helper must create Blob object URL');
    assert(modalSrc.includes('fetchAuthenticatedAttachmentBlob'), 'Modal must load photos via authenticated blob helper');
    assert(modalSrc.includes('openOrDownloadAuthenticatedAttachment'), 'Modal must open invoice via authenticated blob helper');
    assert(!modalSrc.includes('resolveImageUrl'), 'Modal must not render raw resolveImageUrl links for protected attachments');
    assert(!modalSrc.includes('placehold.co'), 'Modal must not fall back to external placeholder image on error');
    assert(!/<img[^>]+documents\/files/i.test(modalSrc), 'Modal must not use raw <img src> for protected files');
    assert(!/href=.*documents\/files/i.test(modalSrc), 'Modal must not use raw href for protected files');
  });

  // TEST M: ServiceHistoryPage uses authenticated blob fetch
  await runTest('M', 'ServiceHistoryPage uses authenticated Blob fetch for invoices and service photos', () => {
    const histSrc = readText('Frontend/src/pages/services/ServiceHistoryPage.tsx');

    assert(histSrc.includes('fetchAuthenticatedAttachmentBlob'), 'ServiceHistoryPage must use authenticated blob fetch for photos');
    assert(histSrc.includes('openOrDownloadAuthenticatedAttachment'), 'ServiceHistoryPage must use authenticated blob fetch for invoices');
    assert(!histSrc.includes('resolveImageUrl'), 'ServiceHistoryPage must not pass raw resolveImageUrl to anchor/img');
    assert(!/<img[^>]+documents\/files/i.test(histSrc), 'ServiceHistoryPage must not use raw <img src> for protected files');
    assert(!/href=.*documents\/files/i.test(histSrc), 'ServiceHistoryPage must not use raw href for protected files');
  });

  // TEST N: Object URLs are revoked
  await runTest('N', 'Generated Blob object URLs are revoked on cleanup, close, and record change', () => {
    const helperSrc = readText('Frontend/src/utils/authenticatedAttachment.ts');
    const modalSrc = readText('Frontend/src/components/modals/ServiceRecordDetailsModal.tsx');
    const histSrc = readText('Frontend/src/pages/services/ServiceHistoryPage.tsx');

    assert(helperSrc.includes('URL.revokeObjectURL('), 'Helper must revoke Blob object URLs');
    assert(modalSrc.includes('URL.revokeObjectURL('), 'ServiceRecordDetailsModal must revoke object URLs in useEffect cleanup');
    assert(histSrc.includes('URL.revokeObjectURL('), 'ServiceHistoryPage must revoke object URLs in useEffect cleanup');
  });

  // TEST O: QRCodeSharingPage contains no hardcoded sample token/history
  await runTest('O', 'QRCodeSharingPage removes all hardcoded sample tokens, dates, plates, and demo QR entries', () => {
    const qrSrc = readText('Frontend/src/pages/sharing/QRCodeSharingPage.tsx');

    assert(!qrSrc.includes('AC360-SAMPLE-BUYER-QR'), 'Must remove AC360-SAMPLE-BUYER-QR');
    assert(!qrSrc.includes('19 Sep 2026'), 'Must remove fake date 19 Sep 2026');
    assert(!qrSrc.includes('08 Sep 2026'), 'Must remove fake date 08 Sep 2026');
    assert(!qrSrc.includes('WP CAA-1234'), 'Must remove hardcoded WP CAA-1234');
    assert(!qrSrc.includes('INITIAL_RECENT_QR_CODES'), 'Must remove INITIAL_RECENT_QR_CODES');
    assert(!qrSrc.includes('Demo QR code'), 'Must remove Demo QR fallback');
    assert(
      qrSrc.includes('No QR share links have been created yet.'),
      'Must render truthful empty QR history state'
    );
  });

  // TEST P: QR page requires real backend share token and real selected vehicle
  await runTest('P', 'QRCodeSharingPage requires real selected vehicle and real backend share token', () => {
    const qrSrc = readText('Frontend/src/pages/sharing/QRCodeSharingPage.tsx');

    assert(qrSrc.includes('useState<string | null>(null)'), 'qrToken must initialize to null until generated by backend');
    assert(qrSrc.includes('No vehicles available.'), 'Must display truthful empty vehicle state');
    assert(qrSrc.includes('createShareLink('), 'Must create share link via real backend service');
    assert(qrSrc.includes('res?.rawToken'), 'Must require real backend rawToken');
    assert(!qrSrc.includes('Math.random()'), 'Must not fabricate client-side fallback share tokens');
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nFix 8 Verification Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) {
    process.exit(1);
  }
})();
