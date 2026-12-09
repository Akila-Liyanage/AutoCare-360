const assert = require('assert');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../..');
const frontendRoot = path.join(repoRoot, 'Frontend');

const ts = require(path.join(frontendRoot, 'node_modules/typescript'));

const run = async () => {
  const results = [];
  const record = (id, name, pass, detail = '') => {
    results.push({ id, name, pass, detail });
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Test ${id}: ${name}${detail ? ` (${detail})` : ''}`);
  };

  const readNorm = (rel) => fs.readFileSync(path.join(frontendRoot, rel), 'utf8').replace(/\r\n/g, '\n');
  const authSessionSrc = readNorm('src/utils/authSession.ts');
  const authContextSrc = readNorm('src/context/AuthContext.tsx');
  const appSrc = readNorm('src/App.tsx');
  const loginSrc = readNorm('src/pages/auth/LoginPage.tsx');
  const pendingPageSrc = readNorm('src/pages/garage/GarageVerificationPendingPage.tsx');
  const pendingGuardSrc = readNorm('src/components/auth/PendingGarageProtectedRoute.tsx');
  const garageGuardSrc = readNorm('src/components/auth/GarageProtectedRoute.tsx');
  const ownerGuardSrc = readNorm('src/components/auth/OwnerProtectedRoute.tsx');

  // Transpile authSession.ts to test exact runtime return-to / open-redirect / role-matching logic
  const transpiled = ts.transpileModule(authSessionSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', transpiled.outputText)(mod.exports, require, mod);
  const authSession = mod.exports;

  // Tests A-E: Cross-tab storage listener behavior in AuthContext + guard reactions
  try {
    assert(authContextSrc.includes("window.addEventListener('storage', handleStorageChange);"));
    assert(authContextSrc.includes("window.removeEventListener('storage', handleStorageChange);"));
    assert(authContextSrc.includes('event.key !== null &&'));
    assert(authContextSrc.includes('event.key !== AUTH_TOKEN_STORAGE_KEY &&'));
    assert(authContextSrc.includes('event.key !== AUTH_USER_STORAGE_KEY'));
    // Token switched -> clears stale user immediately, sets isLoading true, calls authService.getMe()
    assert(authContextSrc.includes('currentTokenRef.current = latestToken;'));
    assert(authContextSrc.includes('setIsLoading(true);'));
    assert(authContextSrc.includes('setUser(null);'));
    assert(authContextSrc.includes('authService\n        .getMe()'));
    // GarageProtectedRoute redirects owner -> /vehicles
    assert(garageGuardSrc.includes("if (user.role === 'owner') {\n    return <Navigate to=\"/vehicles\" replace />;"));
    record('A', 'Garage tab + Owner cross-tab login re-syncs AuthContext via /auth/me and redirects to /vehicles', true);

    // OwnerProtectedRoute redirects garage -> /garage/dashboard
    assert(ownerGuardSrc.includes("if (user.role === 'garage') {\n    return <Navigate to=\"/garage/dashboard\" replace />;"));
    record('B', 'Owner tab + Garage cross-tab login updates AuthContext and redirects off Owner page', true);

    // Token removed in another tab -> clears token/user without rewriting storage
    const removedIdx = authContextSrc.indexOf('if (!latestToken) {');
    const sameIdx = authContextSrc.indexOf('if (latestToken === currentTokenRef.current) {');
    const removedBlock = authContextSrc.slice(removedIdx, sameIdx);
    assert(removedBlock.includes('currentTokenRef.current = null;'));
    assert(removedBlock.includes('setToken(null);'));
    assert(removedBlock.includes('setUser(null);'));
    assert(!removedBlock.includes('localStorage.setItem'), 'Must not write back to localStorage on removal');
    record('C', 'Token removed in another tab clears AuthContext cleanly without storage loop', true);

    // Invalid token written in another tab -> catch clears auth safely
    const catchBlockIdx = authContextSrc.indexOf('Another tab wrote an invalid/expired token');
    assert(catchBlockIdx > 0);
    const catchSlice = authContextSrc.slice(catchBlockIdx, catchBlockIdx + 300);
    assert(catchSlice.includes('clearStoredAuthSession();'));
    assert(catchSlice.includes('setUser(null);'));
    assert(catchSlice.includes('setToken(null);'));
    record('D', 'Invalid token written in another tab clears stale user/token safely on /auth/me failure', true);

    // Same token storage event -> no /auth/me call, no storage write loop
    const nextBlockIdx = authContextSrc.indexOf('// Token added or switched');
    const sameBlock = authContextSrc.slice(sameIdx, nextBlockIdx);
    assert(!sameBlock.includes('getMe('), 'Same-token event must not call /auth/me');
    assert(!sameBlock.includes('localStorage.setItem'), 'Same-token event must not write localStorage');
    record('E', 'Same-token storage event is a safe no-op with zero /auth/me storm or storage loop', true);
  } catch (err) {
    record('A-E', 'Cross-tab AuthContext sync', false, err.message);
  }

  // Tests F-I: PendingGarageProtectedRoute & App.tsx mounting
  try {
    assert(appSrc.includes('<Route element={<PendingGarageProtectedRoute />}>'));
    assert(appSrc.includes('<Route path="/garage/verification-pending" element={<GarageVerificationPendingPage />} />'));

    assert(pendingGuardSrc.includes("if (user.status !== 'pending')"));
    assert(pendingGuardSrc.includes('return children ? <>{children}</> : <Outlet />;'));
    record('F', 'Pending Garage allowed into /garage/verification-pending via PendingGarageProtectedRoute', true);

    assert(pendingGuardSrc.includes('if (!isAuthenticated || !user) {\n    return <Navigate to="/login" state={{ from: location }} replace />;'));
    record('G', 'Unauthenticated visitor on /garage/verification-pending redirected to /login', true);

    assert(pendingGuardSrc.includes("if (user.role === 'owner') {\n    return <Navigate to=\"/vehicles\" replace />;"));
    record('H', 'Owner on /garage/verification-pending redirected to /vehicles', true);

    assert(pendingGuardSrc.includes("if (user.status === 'active') {\n    return <Navigate to=\"/garage/dashboard\" replace />;"));
    assert(pendingGuardSrc.includes("if (user.role === 'admin') {\n    return <Navigate to=\"/admin/dashboard\" replace />;"));
    record('I', 'Active Garage (and Admin/Suspended) redirected appropriately off /garage/verification-pending', true);
  } catch (err) {
    record('F-I', 'Pending garage route guard', false, err.message);
  }

  // Test J: Pending Garage Sign Out calls centralized logout() + navigate('/login', { replace: true })
  try {
    assert(pendingPageSrc.includes('const handleSignOut = () => {'));
    assert(pendingPageSrc.includes('logout();'));
    assert(pendingPageSrc.includes("navigate('/login', { replace: true });"));
    assert(pendingPageSrc.includes('onClick={handleSignOut}'));
    assert(!pendingPageSrc.includes('localStorage.removeItem'));
    record('J', 'Pending Garage Sign Out uses centralized logout() and replaces history to /login', true);
  } catch (err) {
    record('J', 'Pending Garage Sign Out', false, err.message);
  }

  // Test K: Owner QR deep-link unauthenticated preserves /service-history?importToken=<token>
  try {
    const sampleToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';
    const fromLoc = {
      pathname: '/service-history',
      search: `?importToken=${sampleToken}`,
      hash: '',
    };
    const dest = authSession.resolvePostLoginRedirect(fromLoc, 'owner', 'active');
    assert.strictEqual(dest, `/service-history?importToken=${sampleToken}`);
    assert(loginSrc.includes('useLocation'));
    assert(loginSrc.includes('resolvePostLoginRedirect('));
    assert(loginSrc.includes('navigate(targetRoute, { replace: true });'));
    assert(ownerGuardSrc.includes('<Navigate to="/login" state={{ from: location }} replace />'));
    record('K', 'Unauthenticated Owner QR deep-link preserves full /service-history?importToken=... across login', true);
  } catch (err) {
    record('K', 'Owner QR deep-link login return', false, err.message);
  }

  // Test L: Owner login with Garage or Admin return path -> rejected, /vehicles fallback
  try {
    assert.strictEqual(
      authSession.resolvePostLoginRedirect({ pathname: '/garage/invoices', search: '' }, 'owner', 'active'),
      '/vehicles'
    );
    assert.strictEqual(
      authSession.resolvePostLoginRedirect({ pathname: '/admin/users', search: '' }, 'owner', 'active'),
      '/vehicles'
    );
    assert.strictEqual(
      authSession.resolvePostLoginRedirect({ pathname: '/login', search: '' }, 'owner', 'active'),
      '/vehicles'
    );
    record('L', 'Owner login rejects Garage/Admin/auth return paths and falls back to /vehicles', true);
  } catch (err) {
    record('L', 'Owner role-incompatible return path rejection', false, err.message);
  }

  // Test M: Garage login with Owner/Admin return path -> rejected; valid Garage path allowed
  try {
    assert.strictEqual(
      authSession.resolvePostLoginRedirect({ pathname: '/vehicles', search: '' }, 'garage', 'active'),
      '/garage/dashboard'
    );
    assert.strictEqual(
      authSession.resolvePostLoginRedirect({ pathname: '/service-history', search: '?importToken=abc' }, 'garage', 'active'),
      '/garage/dashboard'
    );
    assert.strictEqual(
      authSession.resolvePostLoginRedirect({ pathname: '/garage/invoices', search: '' }, 'garage', 'active'),
      '/garage/invoices'
    );
    assert.strictEqual(
      authSession.resolvePostLoginRedirect({ pathname: '/garage/invoices', search: '' }, 'garage', 'pending'),
      '/garage/verification-pending'
    );
    assert.strictEqual(
      authSession.resolvePostLoginRedirect({ pathname: '/admin/users', search: '' }, 'admin', 'active'),
      '/admin/users'
    );
    assert.strictEqual(
      authSession.resolvePostLoginRedirect({ pathname: '/garage/invoices', search: '' }, 'admin', 'active'),
      '/admin/dashboard'
    );
    record('M', 'Garage and Admin logins allow same-role return paths and reject cross-role return paths', true);
  } catch (err) {
    record('M', 'Garage/Admin role-incompatible return path rejection', false, err.message);
  }

  // Test N: External / open redirect URLs rejected cleanly
  try {
    for (const evil of [
      'https://evil.attacker.com/vehicles',
      'http://evil.attacker.com/service-history',
      '//evil.attacker.com/vehicles',
      '/\\evil.attacker.com/vehicles',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      { pathname: '//evil.com', search: '' },
      { pathname: 'https://evil.com/vehicles', search: '' },
    ]) {
      assert.strictEqual(
        authSession.resolvePostLoginRedirect(evil, 'owner', 'active'),
        '/vehicles',
        `Expected rejection for open redirect: ${JSON.stringify(evil)}`
      );
    }
    record('N', 'External, protocol-relative, backslash, and scheme open-redirect payloads rejected', true);
  } catch (err) {
    record('N', 'Open redirect protection', false, err.message);
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nFix 3 Test Summary: ${passed}/${results.length} passed`);
  if (passed !== results.length) {
    process.exit(1);
  }
};

run();
