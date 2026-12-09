const assert = require('assert');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../..');
const backendRoot = path.join(repoRoot, 'Backend');
const frontendRoot = path.join(repoRoot, 'Frontend');

const security = require(path.join(backendRoot, 'src/config/security'));
const rateLimits = require(path.join(backendRoot, 'src/middlewares/rateLimitMiddleware'));

const makeRes = () => ({
  statusCode: 200,
  body: null,
  headers: {},
  setHeader(k, v) {
    this.headers[k.toLowerCase()] = v;
  },
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
});

const evalCorsOrigin = (corsOpts, origin) =>
  new Promise((resolve) => {
    corsOpts.origin(origin, (err, allowed) => resolve({ err, allowed }));
  });

const run = async () => {
  const results = [];
  const record = (id, name, pass, detail = '') => {
    results.push({ id, name, pass, detail });
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Test ${id}: ${name}${detail ? ` (${detail})` : ''}`);
  };

  const origNodeEnv = process.env.NODE_ENV;

  try {
    // Test A: Allowed development origin
    try {
      const devCors = security.createCorsOptions({
        nodeEnv: 'development',
        frontendUrl: 'http://localhost:5173',
      });
      const r1 = await evalCorsOrigin(devCors, 'http://localhost:5173');
      const r2 = await evalCorsOrigin(devCors, 'http://127.0.0.1:5174');
      const rNoOrigin = await evalCorsOrigin(devCors, undefined);
      assert.strictEqual(r1.err, null);
      assert.strictEqual(r1.allowed, true);
      assert.strictEqual(r2.err, null);
      assert.strictEqual(r2.allowed, true);
      assert.strictEqual(rNoOrigin.err, null);
      assert.strictEqual(rNoOrigin.allowed, true);
      record('A', 'Allowed development origins (and server-to-server no-Origin) permitted', true);
    } catch (err) {
      record('A', 'Allowed development origin', false, err.message);
    }

    // Test B: Allowed production origin (multi-origin FRONTEND_URLS + trim + trailing slash)
    try {
      const prodCors = security.createCorsOptions({
        nodeEnv: 'production',
        frontendUrls: ' https://app.autocare360.lk/ , https://admin.autocare360.lk ',
        frontendUrl: 'https://portal.autocare360.lk/',
      });
      const r1 = await evalCorsOrigin(prodCors, 'https://app.autocare360.lk');
      const r2 = await evalCorsOrigin(prodCors, 'https://admin.autocare360.lk');
      const r3 = await evalCorsOrigin(prodCors, 'https://portal.autocare360.lk');
      assert.strictEqual(r1.err, null);
      assert.strictEqual(r1.allowed, true);
      assert.strictEqual(r2.err, null);
      assert.strictEqual(r2.allowed, true);
      assert.strictEqual(r3.err, null);
      assert.strictEqual(r3.allowed, true);
      record('B', 'Explicit production origins from FRONTEND_URLS / FRONTEND_URL allowed', true);
    } catch (err) {
      record('B', 'Allowed production origin', false, err.message);
    }

    // Test C: Unknown production origin, localhost in prod, and wildcard '*' blocked
    try {
      const prodCors = security.createCorsOptions({
        nodeEnv: 'production',
        frontendUrls: 'https://app.autocare360.lk, *',
      });
      assert(!prodCors.allowedOrigins.includes('*'), 'Wildcard * must never be in allowedOrigins');
      assert(!prodCors.allowedOrigins.includes('http://localhost:5173'), 'Localhost must not be allowed in prod');

      const rEvil = await evalCorsOrigin(prodCors, 'https://evil.attacker.com');
      const rLocal = await evalCorsOrigin(prodCors, 'http://localhost:5173');
      assert(rEvil.err && rEvil.err.statusCode === 403 && rEvil.err.isCorsError);
      assert(rLocal.err && rLocal.err.statusCode === 403 && rLocal.err.isCorsError);
      record('C', 'Unknown origins, localhost in production, and wildcard * blocked with 403', true);
    } catch (err) {
      record('C', 'Unknown production origin', false, err.message);
    }

    // Test D: Auth endpoint repeated abuse -> 429 after threshold
    try {
      process.env.NODE_ENV = 'production';
      rateLimits.authLoginRateLimiter.reset();
      rateLimits.passwordRecoveryRateLimiter.reset();
      rateLimits.publicEndpointRateLimiter.reset();

      // Hit auth login limiter 15 times (allowed) then 16th (429)
      for (let i = 1; i <= 15; i += 1) {
        const res = makeRes();
        let calledNext = false;
        rateLimits.authLoginRateLimiter({ ip: '203.0.113.10', method: 'POST' }, res, () => {
          calledNext = true;
        });
        assert.strictEqual(calledNext, true, `Auth request #${i} should pass`);
      }
      const resAuthBlocked = makeRes();
      let authBlockedNext = false;
      rateLimits.authLoginRateLimiter({ ip: '203.0.113.10', method: 'POST' }, resAuthBlocked, () => {
        authBlockedNext = true;
      });
      assert.strictEqual(authBlockedNext, false);
      assert.strictEqual(resAuthBlocked.statusCode, 429);
      assert.strictEqual(resAuthBlocked.body.success, false);
      assert(resAuthBlocked.headers['retry-after']);

      // Hit password recovery limiter 10 times then 11th -> 429
      for (let i = 1; i <= 10; i += 1) {
        rateLimits.passwordRecoveryRateLimiter({ ip: '203.0.113.11', method: 'POST' }, makeRes(), () => {});
      }
      const resRecBlocked = makeRes();
      rateLimits.passwordRecoveryRateLimiter({ ip: '203.0.113.11', method: 'POST' }, resRecBlocked, () => {});
      assert.strictEqual(resRecBlocked.statusCode, 429);

      // Verify routes attach the limiters
      const authRtSrc = fs.readFileSync(path.join(backendRoot, 'src/routes/authRoutes.js'), 'utf8');
      const shareRtSrc = fs.readFileSync(path.join(backendRoot, 'src/routes/shareLinkRoutes.js'), 'utf8');
      const vehRtSrc = fs.readFileSync(path.join(backendRoot, 'src/routes/vehicleRoutes.js'), 'utf8');
      assert(authRtSrc.includes("router.post('/login', authLoginRateLimiter"));
      assert(authRtSrc.includes("router.post('/forgot-password', passwordRecoveryRateLimiter"));
      assert(authRtSrc.includes("router.post('/verify-code', passwordRecoveryRateLimiter"));
      assert(authRtSrc.includes("router.post('/reset-password', passwordRecoveryRateLimiter"));
      assert(shareRtSrc.includes("router.get('/public/:token', publicEndpointRateLimiter"));
      assert(vehRtSrc.includes("router.get('/public-search', publicEndpointRateLimiter"));

      record('D', 'Repeated auth/recovery abuse returns clean HTTP 429 JSON with Retry-After', true);
    } catch (err) {
      record('D', 'Auth endpoint repeated abuse', false, err.message);
    }

    // Test E: Normal request volume not blocked (both prod and dev)
    try {
      process.env.NODE_ENV = 'production';
      rateLimits.generalApiRateLimiter.reset();
      for (let i = 1; i <= 25; i += 1) {
        const res = makeRes();
        let passed = false;
        rateLimits.generalApiRateLimiter({ ip: '198.51.100.5', method: 'GET' }, res, () => {
          passed = true;
        });
        assert.strictEqual(passed, true);
        assert.strictEqual(res.statusCode, 200);
      }
      // Different IP is unaffected by IP in Test D
      const resCleanAuth = makeRes();
      let cleanAuthPassed = false;
      rateLimits.authLoginRateLimiter({ ip: '198.51.100.6', method: 'POST' }, resCleanAuth, () => {
        cleanAuthPassed = true;
      });
      assert.strictEqual(cleanAuthPassed, true);
      record('E', 'Normal request volume and distinct clients are not blocked', true);
    } catch (err) {
      record('E', 'Normal request volume', false, err.message);
    }

    // Test F: Production DNS â€” no forced public DNS override
    try {
      let setServersCalled = false;
      const origLookup = () => {};
      const fakeDns = {
        setServers: () => {
          setServersCalled = true;
        },
        lookup: origLookup,
        resolve4: () => {},
      };

      const prodRes = security.configureOptionalDevDnsFallback({
        nodeEnv: 'production',
        enableDevDnsFallback: 'true', // even if accidentally enabled in prod, must NOT apply
        dnsModule: fakeDns,
      });
      assert.strictEqual(prodRes.applied, false);
      assert.strictEqual(setServersCalled, false);
      assert.strictEqual(fakeDns.lookup, origLookup);

      const defaultDevRes = security.configureOptionalDevDnsFallback({
        nodeEnv: 'development',
        enableDevDnsFallback: 'false',
        dnsModule: fakeDns,
      });
      assert.strictEqual(defaultDevRes.applied, false);
      assert.strictEqual(setServersCalled, false);

      const serverSrc = fs.readFileSync(path.join(backendRoot, 'src/server.js'), 'utf8');
      assert(!serverSrc.includes('dns.setServers('), 'server.js must not directly call dns.setServers');
      record('F', 'Production uses system DNS untouched (no forced 8.8.8.8 / 1.1.1.1 override)', true);
    } catch (err) {
      record('F', 'Production DNS', false, err.message);
    }

    // Test G & H: Frontend 401 session expiry vs 403 no-logout (static + runtime verification of compiled TS logic)
    try {
      const authSessionSrc = fs.readFileSync(path.join(frontendRoot, 'src/utils/authSession.ts'), 'utf8');
      const apiSrc = fs.readFileSync(path.join(frontendRoot, 'src/services/api.ts'), 'utf8');
      const authCtxSrc = fs.readFileSync(path.join(frontendRoot, 'src/context/AuthContext.tsx'), 'utf8');

      // Transpile authSession.ts using TypeScript compiler API to test exact runtime logic!
      const ts = require(path.join(frontendRoot, 'node_modules/typescript'));
      const transpiled = ts.transpileModule(authSessionSrc, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
      });
      const mod = { exports: {} };
      new Function('exports', 'require', 'module', transpiled.outputText)(mod.exports, require, mod);
      const authSession = mod.exports;

      // Test G assertions: 401 on authenticated API triggers session expiry
      assert.strictEqual(
        authSession.shouldTriggerSessionExpiration({ status: 401, requestUrl: '/vehicles', hadAuthToken: true }),
        true
      );
      assert.strictEqual(
        authSession.shouldTriggerSessionExpiration({ status: 401, requestUrl: '/garage/dashboard', hadAuthToken: true }),
        true
      );
      // Public auth/recovery/share endpoints must NOT trigger forced session-expiry redirect
      for (const pubUrl of [
        '/auth/login',
        '/auth/register',
        '/auth/forgot-password',
        '/auth/verify-code',
        '/auth/resend-code',
        '/auth/reset-password',
        '/share-links/public/abc123',
        '/vehicles/public-search?query=ABC',
      ]) {
        assert.strictEqual(
          authSession.shouldTriggerSessionExpiration({ status: 401, requestUrl: pubUrl, hadAuthToken: true }),
          false,
          `Public endpoint ${pubUrl} must not trigger session expiry`
        );
      }
      // Loop prevention & public route preservation
      assert.strictEqual(authSession.shouldRedirectToLoginOnExpiry('/vehicles'), true);
      assert.strictEqual(authSession.shouldRedirectToLoginOnExpiry('/garage/documents'), true);
      assert.strictEqual(authSession.shouldRedirectToLoginOnExpiry('/login'), false);
      assert.strictEqual(authSession.shouldRedirectToLoginOnExpiry('/'), false);
      assert.strictEqual(authSession.shouldRedirectToLoginOnExpiry('/forgot-password'), false);
      assert.strictEqual(authSession.shouldRedirectToLoginOnExpiry('/verify-code'), false);
      assert.strictEqual(authSession.shouldRedirectToLoginOnExpiry('/reset-password'), false);
      assert.strictEqual(authSession.shouldRedirectToLoginOnExpiry('/shared/token-xyz'), false);

      assert(apiSrc.includes('shouldTriggerSessionExpiration'));
      assert(apiSrc.includes('clearStoredAuthSession()'));
      assert(apiSrc.includes('dispatchSessionExpiredEvent()'));
      assert(authCtxSrc.includes('AUTH_SESSION_EXPIRED_EVENT'));
      record('G', 'API 401 clears stale session & redirects protected routes without loops or breaking public flows', true);

      // Test H assertions: HTTP 403 MUST NOT trigger logout/session expiration
      assert.strictEqual(
        authSession.shouldTriggerSessionExpiration({ status: 403, requestUrl: '/vehicles/123', hadAuthToken: true }),
        false
      );
      assert.strictEqual(
        authSession.shouldTriggerSessionExpiration({ status: 403, requestUrl: '/documents/123/file', hadAuthToken: true }),
        false
      );
      assert.strictEqual(
        authSession.shouldTriggerSessionExpiration({ status: 500, requestUrl: '/vehicles', hadAuthToken: true }),
        false
      );
      record('H', 'API 403 does not trigger session expiration or forced logout', true);
    } catch (err) {
      record('G/H', 'Frontend 401 vs 403 handling', false, err.message);
    }

    // Test I: Production 500 error safety + baseline security headers
    try {
      process.env.NODE_ENV = 'production';
      const origConsoleError = console.error;
      console.error = () => {};
      try {
        const res500 = makeRes();
        const leakyErr = new Error(
          'MongoServerError: failed connecting to mongodb+srv://admin:secret@cluster0.mongodb.net at D:\\SLT Auto Care\\AutoCare-360\\Backend\\src\\config\\db.js'
        );
        leakyErr.stack = 'Error: leak\n    at Object.<anonymous> (D:\\SLT Auto Care\\secret.js:10:5)';

        security.globalErrorHandler(
          leakyErr,
          { method: 'GET', originalUrl: '/api/vehicles' },
          res500,
          () => {}
        );
        assert.strictEqual(res500.statusCode, 500);
        assert.strictEqual(res500.body.success, false);
        assert.strictEqual(res500.body.stack, undefined, 'Production 500 must not include stack');
        const serialized = JSON.stringify(res500.body);
        assert(!serialized.includes('mongodb+srv://'), 'Mongo URI leaked');
        assert(!serialized.includes('D:\\'), 'Filesystem path leaked');
        assert(!serialized.includes('secret'), 'Secret leaked');

        // Also test 400 with leaked OS path in production -> sanitized
        const res400 = makeRes();
        const pathErr = new Error('ENOENT: no such file D:\\SLT Auto Care\\AutoCare-360\\Backend\\.env');
        pathErr.statusCode = 400;
        security.globalErrorHandler(pathErr, { method: 'GET', originalUrl: '/api/test' }, res400, () => {});
        assert.strictEqual(res400.statusCode, 400);
        assert(!JSON.stringify(res400.body).includes('D:\\'));

        // Verify security headers middleware
        const resHdr = makeRes();
        let hdrNext = false;
        security.securityHeadersMiddleware(
          { secure: true, headers: {} },
          resHdr,
          () => {
            hdrNext = true;
          }
        );
        assert.strictEqual(hdrNext, true);
        assert.strictEqual(resHdr.headers['x-content-type-options'], 'nosniff');
        assert.strictEqual(resHdr.headers['x-frame-options'], 'DENY');
        assert.strictEqual(resHdr.headers['referrer-policy'], 'no-referrer');
        assert(resHdr.headers['strict-transport-security']);
      } finally {
        console.error = origConsoleError;
      }
      record('I', 'Production 500/4xx hides stacks, paths, Mongo URIs, and secrets; security headers active', true);
    } catch (err) {
      record('I', 'Production error response safety', false, err.message);
    }

    // Test J: Step 12B private file endpoints still protected + safe middleware ordering in server.js
    try {
      const serverSrc = fs.readFileSync(path.join(backendRoot, 'src/server.js'), 'utf8');
      const docRtSrc = fs.readFileSync(path.join(backendRoot, 'src/routes/documentRoutes.js'), 'utf8');

      // Middleware ordering verification
      const idxEnv = serverSrc.indexOf('validateRequiredEnv()');
      const idxHeaders = serverSrc.indexOf('app.use(securityHeadersMiddleware)');
      const idxCors = serverSrc.indexOf('app.use(cors(createCorsOptions()))');
      const idxBody = serverSrc.indexOf("app.use(express.json({ limit: '1mb' }))");
      const idxRate = serverSrc.indexOf("app.use('/api', generalApiRateLimiter)");
      const idxRoutes = serverSrc.indexOf("app.use('/api/auth', authRoutes)");
      const idx404 = serverSrc.indexOf('Resource not found:');
      const idxErr = serverSrc.indexOf('app.use(globalErrorHandler)');

      assert(
        idxEnv > 0 &&
          idxHeaders > idxEnv &&
          idxCors > idxHeaders &&
          idxBody > idxCors &&
          idxRate > idxBody &&
          idxRoutes > idxRate &&
          idx404 > idxRoutes &&
          idxErr > idx404,
        'Middleware ordering out of sequence'
      );

      // Step 12B private documents remain non-static and protected
      assert(!serverSrc.includes("app.use('/uploads/documents'"));
      assert(!serverSrc.includes("app.use('/uploads',"));
      const protectIdx = docRtSrc.indexOf('router.use(protect)');
      assert(protectIdx > 0 && docRtSrc.indexOf("router.get('/:id/file'") > protectIdx);
      assert(docRtSrc.indexOf("router.get('/files/:filename'") > protectIdx);

      record('J', 'Middleware order verified and Step 12B private document routes remain protected', true);
    } catch (err) {
      record('J', 'Step 12B preservation & middleware order', false, err.message);
    }
  } finally {
    if (origNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = origNodeEnv;
    }
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nStep 12C Test Summary: ${passed}/${results.length} passed`);
  if (passed !== results.length) {
    process.exit(1);
  }
};

run();
