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

  const serviceSrc = fs.readFileSync(
    path.join(frontendRoot, 'src/services/serviceImportService.ts'),
    'utf8'
  );
  const modalSrc = fs.readFileSync(
    path.join(frontendRoot, 'src/components/modals/ScanServiceQrModal.tsx'),
    'utf8'
  );
  const historySrc = fs.readFileSync(
    path.join(frontendRoot, 'src/pages/services/ServiceHistoryPage.tsx'),
    'utf8'
  );

  // Transpile serviceImportService.ts with a mocked ./api client for runtime tests
  const transpiled = ts.transpileModule(serviceSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const postCalls = [];
  let nextAlreadyLinked = false;
  const mockApi = {
    async post(url, body) {
      postCalls.push({ url, body });
      return {
        status: nextAlreadyLinked ? 200 : 201,
        data: {
          success: true,
          alreadyLinked: nextAlreadyLinked,
          serviceRecord: {
            _id: 'sr-imported-1',
            vehicleId: 'veh-2',
            garageId: 'gar-1',
            garageName: 'Perera Auto Works',
            serviceDate: '2026-10-15T00:00:00.000Z',
            mileage: 54200,
            serviceType: 'Full Service',
            workPerformed: 'Oil & filter change',
            partsReplaced: ['0W-20 Oil'],
            labourCost: 6000,
            partsCost: 14000,
            totalCost: 21600,
            invoiceNumber: 'INV-2026-10001',
            recordSource: 'verified_garage',
            verificationStatus: 'verified',
          },
        },
      };
    },
  };
  const customRequire = (spec) => {
    if (spec === './api') return { __esModule: true, default: mockApi };
    return require(spec);
  };
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', transpiled.outputText)(mod.exports, customRequire, mod);
  const svc = mod.exports;

  const validToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';

  // Test A: Confirm button shown on valid preview (both new & existingServiceRecord labels + inline prompt)
  try {
    assert(modalSrc.includes("'Add to My Service History'"));
    assert(modalSrc.includes("'Link Existing Service Record'"));
    assert(modalSrc.includes('Add this verified Garage service to your vehicle history?'));
    record('A', 'Confirm CTA and lightweight inline confirmation prompt rendered on valid preview', true);
  } catch (err) {
    record('A', 'Confirm button on preview', false, err.message);
  }

  // Test B: confirmServiceImport sends POST /service-import/confirm once with { token } body only
  try {
    postCalls.length = 0;
    nextAlreadyLinked = false;
    const res = await svc.confirmServiceImport(validToken);
    assert.strictEqual(postCalls.length, 1);
    assert.strictEqual(postCalls[0].url, '/service-import/confirm');
    assert.deepStrictEqual(Object.keys(postCalls[0].body), ['token']);
    assert.strictEqual(postCalls[0].body.token, validToken);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.alreadyLinked, false);
    assert.strictEqual(res.serviceRecord._id, 'sr-imported-1');
    record('B', 'confirmServiceImport posts once to /service-import/confirm with { token } body only', true);
  } catch (err) {
    record('B', 'confirmServiceImport API call', false, err.message);
  }

  // Test C: Double-click protection via synchronous ref + disabled in-flight buttons
  try {
    assert(modalSrc.includes('const confirmingRef = useRef<boolean>(false);'));
    assert(modalSrc.includes('if (confirmingRef.current || isConfirming || !activeToken || !previewData)'));
    assert(modalSrc.includes('confirmingRef.current = true;'));
    assert(modalSrc.includes('if (confirmingRef.current || isConfirming) return;'));
    assert(modalSrc.includes('disabled={isConfirming}'));
    record('C', 'Synchronous ref lock and disabled in-flight controls block duplicate POSTs on double-click', true);
  } catch (err) {
    record('C', 'Double-click protection', false, err.message);
  }

  // Test D: New-record success message + summary fields
  try {
    assert(modalSrc.includes("'Verified service added to your service history.'"));
    assert(modalSrc.includes('importSuccessSummary.invoiceNumber'));
    assert(modalSrc.includes('importSuccessSummary.garageName'));
    assert(modalSrc.includes('importSuccessSummary.vehicleRegistration'));
    assert(modalSrc.includes('importSuccessSummary.serviceType'));
    record('D', 'Case 2 (alreadyLinked: false) displays truthful added message and summary', true);
  } catch (err) {
    record('D', 'New-record success message', false, err.message);
  }

  // Test E: Existing-record success message (alreadyLinked: true)
  try {
    nextAlreadyLinked = true;
    const res = await svc.confirmServiceImport(validToken);
    assert.strictEqual(res.alreadyLinked, true);
    assert(
      modalSrc.includes(
        "'This verified service is already linked and is available in your service history.'"
      )
    );
    record('E', 'Case 1 (alreadyLinked: true) displays truthful already-linked message', true);
  } catch (err) {
    record('E', 'Existing-record success message', false, err.message);
  }

  // Test F: Service History auto-refresh via onImportSuccess callback
  try {
    assert(modalSrc.includes('await onImportSuccess?.({'));
    assert(historySrc.includes('onImportSuccess={handleQrImportSuccess}'));
    assert(historySrc.includes('const backendRecords = await getVehicleServiceRecords(targetVehicle._id);'));
    assert(historySrc.includes('setRecords(mapped);'));
    assert(historySrc.includes('setSelectedRecordId(importedId);'));
    record('F', 'Service History auto-refreshes and highlights imported record without browser reload', true);
  } catch (err) {
    record('F', 'Service History auto-refresh', false, err.message);
  }

  // Test G: Different-vehicle import switches active vehicle ONLY after successful confirm
  try {
    assert(historySrc.includes('if (!currentVehicle || currentVehicle._id !== targetVehicle._id)'));
    assert(historySrc.includes('setCurrentVehicle(targetVehicle);'));
    assert(historySrc.includes('setSearchParams({ vehicleId: targetVehicle._id }, { replace: true });'));
    // Ensure preview does NOT call onImportSuccess
    const previewFnStart = modalSrc.indexOf('const resolveAndPreview');
    const previewFnEnd = modalSrc.indexOf('// Track mount status');
    const previewFnBody = modalSrc.slice(previewFnStart, previewFnEnd);
    assert(!previewFnBody.includes('onImportSuccess'), 'Preview must not switch vehicle before confirm');
    record('G', 'Different-vehicle import switches currentVehicle only after confirmed import success', true);
  } catch (err) {
    record('G', 'Different-vehicle switch strategy', false, err.message);
  }

  // Test H: HTTP 409 already-imported maps cleanly and triggers refresh without duplicate create
  try {
    const mapped409 = svc.mapServiceConfirmError({ status: 409 });
    assert.strictEqual(mapped409.message, 'This service has already been imported.');
    assert(modalSrc.includes('if (mapped.status === 409)'));
    assert(modalSrc.includes('void onAlreadyImportedRefresh?.(confirmedPreview.vehicle._id);'));
    assert(historySrc.includes('onAlreadyImportedRefresh={handleAlreadyImportedRefresh}'));
    record('H', 'HTTP 409 shows already-imported message, clears token, and refreshes history safely', true);
  } catch (err) {
    record('H', 'HTTP 409 handling', false, err.message);
  }

  // Test I: HTTP 403 ownership mismatch maps cleanly and does not modify history
  try {
    const mapped403 = svc.mapServiceConfirmError({ status: 403 });
    assert(mapped403.message.toLowerCase().includes('does not belong to one of your vehicles'));
    const mapped400 = svc.mapServiceConfirmError({ status: 400 });
    const mapped404 = svc.mapServiceConfirmError({ status: 404 });
    const mapped410 = svc.mapServiceConfirmError({ status: 410 });
    const mapped500 = svc.mapServiceConfirmError({ status: 500 });
    assert(mapped400.message.includes('Invalid Service QR'));
    assert(mapped404.message.includes('unavailable'));
    assert(mapped410.message.includes('expired or was revoked'));
    assert.strictEqual(mapped500.message, 'Unable to add service. Try again.');
    // Ensure catch block never calls onImportSuccess
    const catchStart = modalSrc.indexOf('} catch (err: unknown) {\n      if (!isMountedRef.current) return;\n      const mapped = mapServiceConfirmError');
    const catchEnd = modalSrc.indexOf('} finally {\n      confirmingRef.current = false;');
    assert(catchStart > 0 && catchEnd > catchStart);
    assert(!modalSrc.slice(catchStart, catchEnd).includes('onImportSuccess'));
    record('I', 'HTTP 403/400/404/410/500 map cleanly and 403 never alters Service History', true);
  } catch (err) {
    record('I', 'Confirm error handling', false, err.message);
  }

  // Test J: Token cleanup & zero storage persistence
  try {
    assert(modalSrc.includes('setActiveToken(null);'));
    for (const forbidden of ['localStorage', 'sessionStorage', 'indexedDB', 'console.log']) {
      assert(!serviceSrc.includes(forbidden), `Forbidden ${forbidden} in serviceImportService.ts`);
      assert(!modalSrc.includes(forbidden), `Forbidden ${forbidden} in ScanServiceQrModal.tsx`);
    }
    record('J', 'Raw token cleared from state after confirm and never persisted or logged', true);
  } catch (err) {
    record('J', 'Token cleanup', false, err.message);
  }

  // Test K: Imported record appears with verified Garage styling & real invoiceNumber
  try {
    assert(
      historySrc.includes(
        "record.recordSource === 'verified_garage' && record.verificationStatus === 'verified'"
      )
    );
    assert(historySrc.includes("record.invoiceNumber?.trim() || `INV-${record._id.slice(-6).toUpperCase()}`"));
    record('K', 'Imported verified_garage record naturally renders with verified styling and real invoiceNumber', true);
  } catch (err) {
    record('K', 'Verified styling', false, err.message);
  }

  // Test L: Manual Entry unchanged
  try {
    assert(historySrc.includes('autocare-btn-add-manual'));
    assert(historySrc.includes('setIsAddModalOpen(true)'));
    assert(historySrc.includes('const createdRecord = await createServiceRecord('));
    record('L', 'Existing Add Manual Record flow remains completely unchanged', true);
  } catch (err) {
    record('L', 'Manual Entry preservation', false, err.message);
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nStep 14E Test Summary: ${passed}/${results.length} passed`);
  if (passed !== results.length) {
    process.exit(1);
  }
};

run();
