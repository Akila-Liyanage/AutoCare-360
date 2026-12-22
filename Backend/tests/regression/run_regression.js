'use strict';

/**
 * AutoCare 360 — Safe Mocked / Static Regression Test Runner
 * Runs ONLY committed, offline-safe, non-destructive regression suites (zero live DB writes).
 */

const path = require('path');
const { spawnSync } = require('child_process');

const SUITES = [
  'test_step12b_upload_security.js',
  'test_step12c_production_hardening.js',
  'test_step14b_service_import.js',
  'test_step14c_garage_invoice_qr.js',
  'test_step14e_owner_confirm_sync.js',
  'test_fix2_document_service_authorization.js',
  'test_fix3_cross_tab_auth_routing.js',
  'test_fix4_garage_admin_flows.js',
  'test_fix5_truthful_ui_cleanup.js',
  'test_fix6_tenant_transfer_integrity.js',
  'test_fix7_auth_release_hardening.js',
  'test_fix8_final_release_patch.js',
  'test_fix9_p2_cleanup.js',
  'test_email_notifications_integration.js',
  'test_vehicle_lookup_sync.js',
];

let passed = 0;
let failed = 0;
const skipped = 0;

console.log(`Running ${SUITES.length} safe regression suites...\n`);

for (const file of SUITES) {
  const fullPath = path.join(__dirname, file);
  const start = Date.now();
  const proc = spawnSync(process.execPath, [fullPath], {
    encoding: 'utf8',
    env: { ...process.env },
  });
  const elapsed = Date.now() - start;

  if (proc.status === 0) {
    passed += 1;
    console.log(`[PASS] ${file} (${elapsed}ms)`);
  } else {
    failed += 1;
    console.error(`[FAIL] ${file} (exit=${proc.status}, ${elapsed}ms)`);
    if (proc.stdout) console.error(proc.stdout.trim());
    if (proc.stderr) console.error(proc.stderr.trim());
  }
}

console.log('\n==================================================');
console.log(`REGRESSION SUMMARY: PASS=${passed}  FAIL=${failed}  SKIP=${skipped}  TOTAL=${SUITES.length}`);
console.log('==================================================');

if (failed > 0) {
  process.exit(1);
}
