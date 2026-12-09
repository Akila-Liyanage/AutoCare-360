'use strict';

/**
 * Fix 7 Automated Verification Suite (Tests A–P)
 * - ZERO live database connections or mutations (in-memory mocks + static checks).
 * - Verifies password reset token hashing, 5-attempt OTP lockout, single-use replay prevention,
 *   JWT tokenVersion invalidation, truthful SMTP / production OTP logging, login/forgot-password
 *   anti-enumeration, ObjectId & regex validation, repository regression runner, and tracked env safety.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const BACKEND_ROOT = path.join(REPO_ROOT, 'Backend');

const jwt = require(path.join(BACKEND_ROOT, 'node_modules/jsonwebtoken'));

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
  const TEST_SECRET = 'fix7-unit-test-jwt-secret-key-not-for-production-use-0123456789';
  const USER_ID = '507f1f77bcf86cd799439077';
  const USER_EMAIL = 'owner.fix7@example.com';

  // In-memory store for PasswordReset + User
  let storedUser = {
    _id: USER_ID,
    fullName: 'Fix7 Owner',
    email: USER_EMAIL,
    phone: '0771234567',
    password: 'OldPassword123',
    role: 'owner',
    status: 'active',
    tokenVersion: 0,
    async comparePassword(candidate) {
      return candidate === this.password;
    },
    async save() {
      return this;
    },
  };

  let resetDocs = [];
  let lastDeliveredEmail = null;
  let emailServiceMode = 'delivered';

  const makeMockAuthController = () =>
    loadWithMocks('Backend/src/controllers/authController.js', {
      '../models/User': {
        findOne: async ({ email }) => (email === storedUser.email ? storedUser : null),
        findById: async (id) => (String(id) === USER_ID ? storedUser : null),
        create: async (doc) => ({ _id: USER_ID, tokenVersion: 0, ...doc }),
      },
      '../models/PasswordReset': {
        deleteMany: async ({ email }) => {
          resetDocs = resetDocs.filter((d) => d.email !== email);
        },
        create: async (doc) => {
          const rec = {
            _id: '507f1f77bcf86cd799439088',
            tokenHash: null,
            attempts: 0,
            maxAttempts: 5,
            isVerified: false,
            lockedAt: null,
            usedAt: null,
            createdAt: new Date(),
            ...doc,
            async save() {
              return this;
            },
          };
          resetDocs.push(rec);
          return rec;
        },
        findOne: (query) => {
          const match = resetDocs.find((d) => {
            if (query.email && d.email !== query.email) return false;
            if (query.tokenHash && d.tokenHash !== query.tokenHash) return false;
            if (query.isVerified !== undefined && d.isVerified !== query.isVerified) return false;
            return true;
          }) || null;
          return {
            sort: async () => match,
            then: (resolve, reject) => Promise.resolve(match).then(resolve, reject),
          };
        },
      },
      '../services/emailService': {
        sendResetCodeEmail: async (email, code) => {
          lastDeliveredEmail = { email, code };
          if (emailServiceMode === 'unconfigured') {
            return { success: false, delivered: false, method: 'unconfigured', error: 'SMTP not configured' };
          }
          return { success: true, delivered: true, method: 'smtp' };
        },
      },
      '../config/env': {
        getJwtSecret: () => TEST_SECRET,
      },
    });

  const authCtrl = makeMockAuthController();

  // TEST A & B: Forgot-password generates code, correct OTP verifies, resetToken stored HASHED (not plaintext)
  let issuedResetToken = null;
  await runTest('A', 'Reset token is stored as SHA-256 tokenHash in DB, never plaintext', async () => {
    resetDocs = [];
    lastDeliveredEmail = null;
    emailServiceMode = 'delivered';
    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
      const rForgot = makeRes();
      await authCtrl.forgotPassword({ body: { email: USER_EMAIL } }, rForgot, (e) => { throw e; });
      assert.strictEqual(rForgot.statusCode, 200);
      assert(lastDeliveredEmail && lastDeliveredEmail.code, 'Expected reset code sent to emailService');
      assert.strictEqual(resetDocs.length, 1);
      assert.notStrictEqual(resetDocs[0].codeHash, lastDeliveredEmail.code, 'OTP must be stored hashed');

      const rVerify = makeRes();
      await authCtrl.verifyCode(
        { body: { email: USER_EMAIL, code: lastDeliveredEmail.code } },
        rVerify,
        (e) => { throw e; }
      );
      assert.strictEqual(rVerify.statusCode, 200);
      issuedResetToken = rVerify.body.data.resetToken;
      assert(issuedResetToken && issuedResetToken.length === 64, 'Expected 32-byte hex resetToken');
      assert.strictEqual(resetDocs[0].resetToken, undefined, 'Raw resetToken must NOT be stored on DB record');
      const expectedHash = crypto.createHash('sha256').update(issuedResetToken).digest('hex');
      assert.strictEqual(resetDocs[0].tokenHash, expectedHash, 'tokenHash must equal SHA-256(resetToken)');
    } finally {
      process.env.NODE_ENV = origEnv;
    }
  });

  await runTest('B', 'Correct OTP verifies and returns one-time reset token', () => {
    assert(issuedResetToken, 'Test A confirmed OTP verified and issued reset token');
    assert.strictEqual(resetDocs[0].isVerified, true);
  });

  // TEST C & D: Wrong OTP increments attempts; 5 failed attempts lock & invalidate reset request
  await runTest('C', 'Wrong OTP increments attempts counter without revealing account state', async () => {
    resetDocs = [];
    lastDeliveredEmail = null;
    const rForgot = makeRes();
    await authCtrl.forgotPassword({ body: { email: USER_EMAIL } }, rForgot, (e) => { throw e; });
    assert.strictEqual(resetDocs[0].attempts, 0);

    const rWrong = makeRes();
    await authCtrl.verifyCode({ body: { email: USER_EMAIL, code: '000000' } }, rWrong, (e) => { throw e; });
    assert.strictEqual(rWrong.statusCode, 400);
    assert.strictEqual(resetDocs[0].attempts, 1);
  });

  await runTest('D', '5 failed OTP attempts lock the reset request so even the real code is rejected', async () => {
    for (let i = 0; i < 4; i++) {
      const rWrong = makeRes();
      await authCtrl.verifyCode({ body: { email: USER_EMAIL, code: '000000' } }, rWrong, (e) => { throw e; });
      assert.strictEqual(rWrong.statusCode, 400);
    }
    assert.strictEqual(resetDocs[0].attempts, 5);
    assert(resetDocs[0].lockedAt instanceof Date, 'Reset record must be locked after 5 failed attempts');

    const rRealAfterLock = makeRes();
    await authCtrl.verifyCode(
      { body: { email: USER_EMAIL, code: lastDeliveredEmail.code } },
      rRealAfterLock,
      (e) => { throw e; }
    );
    assert.strictEqual(rRealAfterLock.statusCode, 400);
  });

  // TEST E: Expired token rejected
  await runTest('E', 'Expired OTP and expired resetToken are rejected cleanly (400)', async () => {
    resetDocs = [];
    const expiredCode = '654321';
    const rawExpiredToken = crypto.randomBytes(32).toString('hex');
    resetDocs.push({
      _id: '507f1f77bcf86cd799439089',
      email: USER_EMAIL,
      codeHash: crypto.createHash('sha256').update(expiredCode).digest('hex'),
      tokenHash: crypto.createHash('sha256').update(rawExpiredToken).digest('hex'),
      attempts: 0,
      maxAttempts: 5,
      isVerified: true,
      lockedAt: null,
      usedAt: null,
      expiresAt: new Date(Date.now() - 60000),
      async save() { return this; },
    });

    const rReset = makeRes();
    await authCtrl.resetPassword(
      { body: { email: USER_EMAIL, resetToken: rawExpiredToken, newPassword: 'NewPassword123!' } },
      rReset,
      (e) => { throw e; }
    );
    assert.strictEqual(rReset.statusCode, 400);

    const rVerify = makeRes();
    await authCtrl.verifyCode({ body: { email: USER_EMAIL, code: expiredCode } }, rVerify, (e) => { throw e; });
    assert.strictEqual(rVerify.statusCode, 400);
  });

  // TEST F, G, H: Used token cannot replay; password reset invalidates old JWT; new login JWT works
  let oldJwt = null;
  let newJwt = null;

  await runTest('F', 'Password reset succeeds once and replay of same resetToken is rejected (400)', async () => {
    storedUser.password = 'OldPassword123';
    storedUser.tokenVersion = 0;
    resetDocs = [];

    // Sign in before reset to capture old JWT
    const rLoginOld = makeRes();
    await authCtrl.login(
      { body: { email: USER_EMAIL, password: 'OldPassword123' } },
      rLoginOld,
      (e) => { throw e; }
    );
    assert.strictEqual(rLoginOld.statusCode, 200);
    oldJwt = rLoginOld.body.data.token;

    // Issue + verify reset flow
    const rForgot = makeRes();
    await authCtrl.forgotPassword({ body: { email: USER_EMAIL } }, rForgot, (e) => { throw e; });
    const rVerify = makeRes();
    await authCtrl.verifyCode(
      { body: { email: USER_EMAIL, code: lastDeliveredEmail.code } },
      rVerify,
      (e) => { throw e; }
    );
    const oneTimeToken = rVerify.body.data.resetToken;

    const rReset1 = makeRes();
    await authCtrl.resetPassword(
      { body: { email: USER_EMAIL, resetToken: oneTimeToken, newPassword: 'BrandNewPassword123!' } },
      rReset1,
      (e) => { throw e; }
    );
    assert.strictEqual(rReset1.statusCode, 200);
    assert.strictEqual(storedUser.tokenVersion, 1, 'tokenVersion must increment on password reset');
    assert.strictEqual(resetDocs.length, 0, 'All reset records for user must be cleared');

    // Attempt replay
    const rReplay = makeRes();
    await authCtrl.resetPassword(
      { body: { email: USER_EMAIL, resetToken: oneTimeToken, newPassword: 'AnotherPassword123!' } },
      rReplay,
      (e) => { throw e; }
    );
    assert.strictEqual(rReplay.statusCode, 400);
  });

  const authMiddleware = loadWithMocks('Backend/src/middlewares/authMiddleware.js', {
    '../models/User': {
      findById: () => ({
        select: async () => storedUser,
      }),
    },
    '../config/env': {
      getJwtSecret: () => TEST_SECRET,
    },
  });

  await runTest('G', 'Old JWT issued before password reset is rejected (401) by authMiddleware', async () => {
    let nextCalled = false;
    const resOld = makeRes();
    await authMiddleware.protect(
      { headers: { authorization: `Bearer ${oldJwt}` } },
      resOld,
      () => { nextCalled = true; }
    );
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(resOld.statusCode, 401);
  });

  await runTest('H', 'New login after password reset issues fresh JWT that passes authMiddleware', async () => {
    const rLoginNew = makeRes();
    await authCtrl.login(
      { body: { email: USER_EMAIL, password: 'BrandNewPassword123!' } },
      rLoginNew,
      (e) => { throw e; }
    );
    assert.strictEqual(rLoginNew.statusCode, 200);
    newJwt = rLoginNew.body.data.token;
    const decoded = jwt.verify(newJwt, TEST_SECRET);
    assert.strictEqual(decoded.tokenVersion, 1);

    let nextCalled = false;
    const resNew = makeRes();
    await authMiddleware.protect(
      { headers: { authorization: `Bearer ${newJwt}` } },
      resNew,
      () => { nextCalled = true; }
    );
    assert.strictEqual(nextCalled, true);
  });

  authMiddleware.__restore();

  // TEST I & J: Production mode never logs raw OTP & missing SMTP never fakes delivery
  await runTest('I', 'Production mode never logs raw OTP when SMTP is missing', async () => {
    const emailServicePath = path.join(BACKEND_ROOT, 'src/services/emailService.js');
    delete require.cache[require.resolve(emailServicePath)];
    const emailService = require(emailServicePath);

    const origEnv = {
      NODE_ENV: process.env.NODE_ENV,
      SMTP_HOST: process.env.SMTP_HOST,
      SMTP_PORT: process.env.SMTP_PORT,
      SMTP_USER: process.env.SMTP_USER,
      SMTP_PASS: process.env.SMTP_PASS,
    };
    const logged = [];
    const origLog = console.log;
    console.log = (...args) => logged.push(args.join(' '));

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_PORT;
      delete process.env.SMTP_USER;
      delete process.env.SMTP_PASS;

      const secretOtp = '948271';
      const result = await emailService.sendResetCodeEmail('prod@example.com', secretOtp);
      assert.strictEqual(result.delivered, false);
      assert.strictEqual(result.success, false);
      assert(
        !logged.some((line) => line.includes(secretOtp)),
        'Raw OTP must NEVER be logged in production mode'
      );
    } finally {
      console.log = origLog;
      for (const [k, v] of Object.entries(origEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  await runTest('J', 'Missing SMTP in production returns uniform generic 200 without devCode and deletes unusable reset record', async () => {
    const origEnv = process.env.NODE_ENV;
    const origErr = console.error;
    console.error = () => {};
    process.env.NODE_ENV = 'production';
    emailServiceMode = 'unconfigured';
    resetDocs = [];
    try {
      const rProd = makeRes();
      await authCtrl.forgotPassword({ body: { email: USER_EMAIL } }, rProd, (e) => { throw e; });
      assert.strictEqual(rProd.statusCode, 200);
      assert.strictEqual(rProd.body.success, true);
      assert.strictEqual(rProd.body.devCode, undefined);
      assert.strictEqual(resetDocs.length, 0, 'Undelivered reset record must be deleted');
    } finally {
      console.error = origErr;
      process.env.NODE_ENV = origEnv;
      emailServiceMode = 'delivered';
    }
  });

  // TEST K: Forgot-password response does not enumerate users
  await runTest('K', 'Forgot-password returns identical generic 200 message for known and unknown emails', async () => {
    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
      const rKnown = makeRes();
      await authCtrl.forgotPassword({ body: { email: USER_EMAIL } }, rKnown, (e) => { throw e; });
      const rUnknown = makeRes();
      await authCtrl.forgotPassword({ body: { email: 'does.not.exist@example.com' } }, rUnknown, (e) => { throw e; });
      assert.strictEqual(rKnown.statusCode, 200);
      assert.strictEqual(rUnknown.statusCode, 200);
      assert.strictEqual(rKnown.body.message, rUnknown.body.message);
      assert.strictEqual(rKnown.body.devCode, undefined);
    } finally {
      process.env.NODE_ENV = origEnv;
    }
  });

  // TEST L: Login response does not distinguish unknown email vs wrong password
  await runTest('L', 'Login returns identical 401 message for unknown email and wrong password', async () => {
    const rNoUser = makeRes();
    await authCtrl.login(
      { body: { email: 'unknown.user@example.com', password: 'SomePassword123' } },
      rNoUser,
      (e) => { throw e; }
    );
    const rBadPass = makeRes();
    await authCtrl.login(
      { body: { email: USER_EMAIL, password: 'WrongPassword999' } },
      rBadPass,
      (e) => { throw e; }
    );
    assert.strictEqual(rNoUser.statusCode, 401);
    assert.strictEqual(rBadPass.statusCode, 401);
    assert.strictEqual(rNoUser.body.message, 'Invalid email or password.');
    assert.strictEqual(rBadPass.body.message, rNoUser.body.message);
  });

  authCtrl.__restore();

  // TEST M & N: Invalid ObjectId returns 400 and user-controlled regex is escaped
  let capturedGarageFilter = null;
  const adminCtrl = loadWithMocks('Backend/src/controllers/adminController.js', {
    '../models/User': {
      find: (filter) => {
        capturedGarageFilter = filter;
        return {
          select() { return this; },
          sort: async () => [],
        };
      },
    },
    '../models/Vehicle': {},
    '../models/ServiceRecord': {},
    '../models/AuditLog': {
      find: () => ({ populate() { return this; }, sort() { return this; }, skip() { return this; }, limit: async () => [] }),
      countDocuments: async () => 0,
    },
    '../models/Expense': {},
  });

  await runTest('M', 'Invalid ObjectId returns 400 on touched admin audit-logs endpoint', async () => {
    const rBadId = makeRes();
    await adminCtrl.getAuditLogs(
      { query: { vehicleId: 'not-an-objectid' } },
      rBadId,
      (e) => { throw e; }
    );
    assert.strictEqual(rBadId.statusCode, 400);
  });

  await runTest('N', 'User-controlled search regex in admin getGarages is safely escaped', async () => {
    capturedGarageFilter = null;
    const tricky = 'Auto(Care)+.*$';
    const rSearch = makeRes();
    await adminCtrl.getGarages({ query: { search: tricky } }, rSearch, (e) => { throw e; });
    assert.strictEqual(rSearch.statusCode, 200);
    const rx = capturedGarageFilter.$or[0].fullName;
    assert(rx instanceof RegExp);
    assert.strictEqual(rx.test(tricky), true);
    assert.strictEqual(rx.test('AutoCareXXXX'), false);
  });

  adminCtrl.__restore();

  // TEST O: Committed regression test runner & package.json script exist safely
  await runTest('O', 'Repository regression runner and Backend package.json test:regression script are wired safely', () => {
    const pkg = JSON.parse(readText('Backend/package.json'));
    assert(pkg.scripts['test:regression'], 'Backend/package.json must define test:regression');
    assert(
      fs.existsSync(path.join(BACKEND_ROOT, 'tests/regression/run_regression.js')),
      'Backend/tests/regression/run_regression.js must exist'
    );
  });

  // TEST P: Tracked .env files remain absent
  await runTest('P', 'Backend/.env and Frontend/.env remain untracked in Git', () => {
    const tracked = execSync('git ls-files Backend/.env Frontend/.env', {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    assert.strictEqual(tracked, '', `Env files must not be tracked in Git: ${tracked}`);
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nFix 7 Verification Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
  if (failed > 0) {
    process.exit(1);
  }
})();
