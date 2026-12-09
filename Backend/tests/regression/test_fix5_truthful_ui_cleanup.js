'use strict';

/**
 * Fix 5 Automated Verification Suite (Tests Aâ€“P)
 * - ZERO live database connections or mutations.
 * - Verifies removal/downgrade of fake OCR, mock user-facing data, Figma disclaimers,
 *   and hardcoded demo fallbacks across Garage, Owner, and Home views.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '../../..');

const readText = (relPath) =>
  fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8').replace(/\r\n/g, '\n');

const results = [];

function runTest(id, name, fn) {
  try {
    fn();
    results.push({ id, name, status: 'PASS' });
    console.log(`[PASS] Test ${id}: ${name}`);
  } catch (err) {
    results.push({ id, name, status: 'FAIL', error: err.message });
    console.error(`[FAIL] Test ${id}: ${name}\n  -> ${err.message}`);
  }
}

const invoiceSrc = readText('Frontend/src/pages/garage/InvoiceGeneratorPage.tsx');
const maintenanceSrc = readText('Frontend/src/pages/garage/AddMaintenanceRecordPage.tsx');
const dashboardSrc = readText('Frontend/src/pages/garage/GarageDashboardPage.tsx');
const garageDataSrc = readText('Frontend/src/pages/garage/garageData.ts');
const homeSrc = readText('Frontend/src/pages/home/HomePage.tsx');
const auditSrc = readText('Frontend/src/pages/garage/GarageAuditTrailPage.tsx');
const expensesSrc = readText('Frontend/src/pages/expenses/ExpenseTrackingPage.tsx');
const garageProfileSrc = readText('Frontend/src/pages/garage/GarageProfilePage.tsx');
const garageAddExpenseSrc = readText('Frontend/src/pages/garage/GarageAddExpensePage.tsx');
const myVehiclesSrc = readText('Frontend/src/pages/vehicles/MyVehiclesPage.tsx');
const viewVehicleSrc = readText('Frontend/src/pages/vehicles/ViewVehiclePage.tsx');
const garageRecordsSrc = readText('Frontend/src/pages/garage/GarageServiceRecordsPage.tsx');
const garageLayoutSrc = readText('Frontend/src/components/layout/GarageLayout.tsx');
const garageVehiclesSrc = readText('Frontend/src/pages/garage/GarageVehiclesPage.tsx');
const serviceModalSrc = readText('Frontend/src/components/modals/ServiceRecordDetailsModal.tsx');

// Test A: Invoice Generator contains no fake OCR timer/extraction/confidence
runTest('A', 'Invoice Generator contains no fake OCR timer, scanning state, or confidence', () => {
  for (const token of ['ocrScanning', 'handleOcrUpload', 'Scanning document...', 'setOcrScanning', 'CONFIDENCE']) {
    assert(!invoiceSrc.includes(token), `Forbidden OCR token still in InvoiceGeneratorPage.tsx: ${token}`);
  }
});

// Test B: Invoice Generator does not claim OCR functionality
runTest('B', 'Invoice Generator reframes card truthfully without claiming OCR', () => {
  assert(!/AI invoice scanner\s*\(OCR\)/i.test(invoiceSrc), 'Must not claim AI invoice scanner (OCR)');
  assert(invoiceSrc.includes('Reference Invoice Upload'), 'Must display truthful Reference Invoice Upload heading');
  assert(
    invoiceSrc.includes('Automatic extraction is not enabled') ||
      invoiceSrc.includes('Automatic data extraction is not enabled'),
    'Must clearly state automatic extraction is not enabled'
  );
});

// Test C: Maintenance page contains no fake OCR timer/confidence/default invoice
runTest('C', 'Add Maintenance Record removes fake OCR timer, confidence, and default invoice', () => {
  const forbidden = [
    'INVOICE_COPY_045812.PDF',
    '98.4',
    '98.8',
    '85,240 km',
    'LKR 18,500',
    'AI Invoice Scanner (OCR)',
    'ocrScanning',
    'ocrConfidence',
    'Extracted Values Review',
    'Processing document...',
  ];
  for (const token of forbidden) {
    assert(!maintenanceSrc.includes(token), `Forbidden fake OCR token in AddMaintenanceRecordPage.tsx: ${token}`);
  }
});

// Test D: Real maintenance attachment behavior remains wired
runTest('D', 'Add Maintenance Record preserves real /services/upload attachment wiring', () => {
  assert(maintenanceSrc.includes('Service Document Attachment'), 'Must render truthful Service Document Attachment card');
  assert(
    maintenanceSrc.includes("formData.append('invoice', invoiceAttachment)"),
    'Must preserve real FormData invoice field upload'
  );
  assert(maintenanceSrc.includes("api.post('/services/upload'"), 'Must preserve /services/upload POST');
});

// Test E: Garage Dashboard contains no static OCR queue
runTest('E', 'Garage Dashboard and garageData remove static FIGMA_OCR_QUEUE and FIGMA_OCR_WARNING', () => {
  for (const token of ['FIGMA_OCR_QUEUE', 'FIGMA_OCR_WARNING', 'Document Processing Queue', 'WP CAR-8282', '#0492', 'Processing 88%']) {
    assert(!dashboardSrc.includes(token), `Forbidden OCR queue token in GarageDashboardPage.tsx: ${token}`);
    assert(!garageDataSrc.includes(token), `Forbidden OCR queue token in garageData.ts: ${token}`);
  }
});

// Test F: Home page contains no unsupported OCR marketing claim
runTest('F', 'HomePage removes unsupported OCR Scanning and 98% Confidence claims', () => {
  assert(!homeSrc.includes('OCR Scanning'), 'HomePage must not advertise OCR Scanning');
  assert(!homeSrc.includes('Automated invoice data extraction'), 'HomePage must not claim automated invoice extraction');
  assert(!homeSrc.includes('98% Confidence'), 'HomePage must not display fake 98% Confidence badge');
  assert(homeSrc.includes('Service Documents'), 'HomePage must use truthful Service Documents feature label');
});

// Test G: Audit Trail uses backend records only
runTest('G', 'Garage Audit Trail uses backend records only without hardcoded fake events or metrics', () => {
  const forbidden = [
    'Ceylinco Insurance',
    'Frankfurt, Germany',
    'Perera Auto Works',
    'EVT-9482',
    '192.168.1.12',
    'Dell XPS 13',
    "events.length > 0 ? '98%'",
    'events.length > 0 ? 3 : 0',
    'keep pre-seeded realistic audit trail',
  ];
  for (const token of forbidden) {
    assert(!auditSrc.includes(token), `Forbidden fake audit content in GarageAuditTrailPage.tsx: ${token}`);
  }
  assert(auditSrc.includes('useState<AuditEvent[]>([])'), 'Audit Trail must initialize events to []');
});

// Test H: Empty Audit Trail shows truthful empty state
runTest('H', 'Garage Audit Trail renders truthful empty state and real timeFilter logic', () => {
  assert(auditSrc.includes('No audit events recorded yet.'), 'Must render truthful empty state message');
  assert(auditSrc.includes('createdAtMs'), 'Must filter timeFilter locally using real event timestamps');
});

// Test I: Owner Expenses has no MOCK_RECURRING_UPCOMING
runTest('I', 'Owner Expenses removes MOCK_RECURRING_UPCOMING', () => {
  assert(!expensesSrc.includes('MOCK_RECURRING_UPCOMING'), 'ExpenseTrackingPage must not use MOCK_RECURRING_UPCOMING');
  assert(
    expensesSrc.includes('No recurring bills configured'),
    'ExpenseTrackingPage must show truthful recurring bills status'
  );
});

// Test J: Owner Expenses has no hardcoded 240000 budget
runTest('J', 'Owner Expenses removes hardcoded 240000 budget', () => {
  assert(!expensesSrc.includes('240000'), 'ExpenseTrackingPage must not hardcode budgetTotal = 240000');
  assert(!expensesSrc.includes('budgetTotal'), 'ExpenseTrackingPage must not fabricate budgetTotal');
  assert(expensesSrc.includes('Budget not configured'), 'ExpenseTrackingPage must state Budget not configured');
});

// Test K: Garage Profile contains no Figma/dev disclaimers or fake contacts
runTest('K', 'Garage Profile removes Figma disclaimers, fake contacts/BRN, and misleading password button', () => {
  const forbidden = [
    'Figma Image 4',
    'Design sample contact details',
    'illustrative design content',
    '+94 77 000 1234',
    'workshop@autocare360.lk',
    'PV-PAW-2024-0318',
    '31 Dec 2026',
    'Colombo 05, Western Province',
    'Manage your password securely from Edit Profile',
  ];
  for (const token of forbidden) {
    assert(!garageProfileSrc.includes(token), `Forbidden content in GarageProfilePage.tsx: ${token}`);
  }
  assert(
    garageProfileSrc.includes('Password update unavailable here'),
    'Must disable/reframe Update password truthfully when no direct password-change API exists'
  );
});

// Test L: Garage Add Expense contains no hardcoded +32000 or Perera Auto Works
runTest('L', 'Garage Add Expense removes hardcoded +32000 monthly impact and Perera Auto Works', () => {
  assert(!garageAddExpenseSrc.includes('32000'), 'GarageAddExpensePage must not hardcode + 32000');
  assert(!garageAddExpenseSrc.includes('Perera Auto Works'), 'GarageAddExpensePage must not hardcode Perera Auto Works');
  assert(!garageAddExpenseSrc.includes('On track for workshop budget'), 'Must not fabricate budget tracking claim');
});

// Test M: My Vehicles contains no fake 92/78 trust formula
runTest('M', 'My Vehicles removes fake 92%/78% trust score formula', () => {
  for (const token of ['getDisplayTrustScore', 'seed % 2 === 0 ? 92 : 78', '92%', '78%']) {
    assert(!myVehiclesSrc.includes(token), `Forbidden fake trust formula in MyVehiclesPage.tsx: ${token}`);
  }
});

// Test N: Vehicle Details contains no fabricated fallback dates or fake compliance providers
runTest('N', 'ViewVehiclePage removes fabricated fallback dates, compliance providers, and Perera Auto Works', () => {
  const forbidden = [
    '15 May 2026',
    '2026-11-15',
    '2026-11-20',
    '2026-11-10',
    "|| 'Ceylinco General Insurance'",
    "|| 'DriveGreen (CleanCo)",
    'Perera Auto Works',
  ];
  for (const token of forbidden) {
    assert(!viewVehicleSrc.includes(token), `Forbidden fake fallback in ViewVehiclePage.tsx: ${token}`);
  }
});

// Test O: Garage Service Records contains no dummy/dev copy
runTest('O', 'Garage Service Records removes developer-facing dummy records copy', () => {
  assert(
    !garageRecordsSrc.includes('All dummy service records have been removed'),
    'GarageServiceRecordsPage must not contain developer dummy copy'
  );
  assert(garageRecordsSrc.includes('No service records found.'), 'Must show standard empty state message');
});

// Test P: No remaining Perera Auto Works / Chathura Perera in shared Garage components
runTest('P', 'Shared GarageLayout, GarageVehiclesPage, and ServiceRecordDetailsModal remove fake identity fallbacks', () => {
  assert(!garageLayoutSrc.includes('Perera Auto Works'), 'GarageLayout must not hardcode Perera Auto Works');
  assert(!garageLayoutSrc.includes('Colombo 05 Â· BR-03'), 'GarageLayout must not hardcode Colombo 05 Â· BR-03');
  assert(!garageVehiclesSrc.includes('Perera Auto Works'), 'GarageVehiclesPage must not hardcode Perera Auto Works');
  assert(!serviceModalSrc.includes('Perera Auto Works'), 'ServiceRecordDetailsModal must not hardcode Perera Auto Works');
  assert(!serviceModalSrc.includes('Chathura Perera'), 'ServiceRecordDetailsModal must not hardcode Chathura Perera');
  assert(!serviceModalSrc.includes('45,600 km'), 'ServiceRecordDetailsModal must not hardcode 45,600 km');
});

const passed = results.filter((r) => r.status === 'PASS').length;
const failed = results.filter((r) => r.status === 'FAIL').length;
console.log(`\nFix 5 Verification Summary: ${passed}/${results.length} PASS, ${failed} FAIL`);
if (failed > 0) {
  process.exit(1);
}
