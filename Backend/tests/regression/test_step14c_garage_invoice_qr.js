const assert = require('assert');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../..');
const backendRoot = path.join(repoRoot, 'Backend');
const frontendRoot = path.join(repoRoot, 'Frontend');

const mongoose = require(path.join(backendRoot, 'node_modules/mongoose'));
const Vehicle = require(path.join(backendRoot, 'src/models/Vehicle'));
const ServiceRecord = require(path.join(backendRoot, 'src/models/ServiceRecord'));
const GarageInvoice = require(path.join(backendRoot, 'src/models/GarageInvoice'));
const AuditLog = require(path.join(backendRoot, 'src/models/AuditLog'));
const Notification = require(path.join(backendRoot, 'src/models/Notification'));
const garageController = require(path.join(backendRoot, 'src/controllers/garageController'));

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

  const invoicePageSrc = fs.readFileSync(
    path.join(frontendRoot, 'src/pages/garage/InvoiceGeneratorPage.tsx'),
    'utf8'
  );

  // Mock Mongoose models in memory (ZERO live DB mutation)
  const orig = {
    VehicleFindById: Vehicle.findById,
    SRFindById: ServiceRecord.findById,
    InvCreate: GarageInvoice.create,
    AuditCreate: AuditLog.create,
    NotifCreate: Notification.create,
  };

  const garageAId = new mongoose.Types.ObjectId();
  const garageBId = new mongoose.Types.ObjectId();
  const ownerId = new mongoose.Types.ObjectId();
  const vehicleAId = new mongoose.Types.ObjectId();
  const vehicleBId = new mongoose.Types.ObjectId();
  const validSRId = new mongoose.Types.ObjectId();
  const crossGarageSRId = new mongoose.Types.ObjectId();
  const crossVehicleSRId = new mongoose.Types.ObjectId();

  const createdInvoices = [];

  Vehicle.findById = async (id) => {
    if (String(id) === String(vehicleAId)) {
      return {
        _id: vehicleAId,
        ownerId,
        registrationNumber: 'WP CAS-9988',
        manufacturer: 'Toyota',
        model: 'Corolla',
      };
    }
    return null;
  };
  ServiceRecord.findById = async (id) => {
    if (String(id) === String(validSRId)) {
      return {
        _id: validSRId,
        vehicleId: vehicleAId,
        garageId: garageAId,
        recordSource: 'verified_garage',
        serviceDate: new Date('2026-10-10T00:00:00.000Z'),
        mileage: 45000,
        serviceType: 'Routine Maintenance',
        workPerformed: 'Oil change and inspection',
        partsReplaced: ['Oil Filter'],
        technicianName: 'Kamal',
      };
    }
    if (String(id) === String(crossGarageSRId)) {
      return {
        _id: crossGarageSRId,
        vehicleId: vehicleAId,
        garageId: garageBId,
        recordSource: 'verified_garage',
      };
    }
    if (String(id) === String(crossVehicleSRId)) {
      return {
        _id: crossVehicleSRId,
        vehicleId: vehicleBId,
        garageId: garageAId,
        recordSource: 'verified_garage',
      };
    }
    return null;
  };
  GarageInvoice.create = async (doc) => {
    const saved = { _id: new mongoose.Types.ObjectId(), ...doc };
    createdInvoices.push(saved);
    return saved;
  };
  AuditLog.create = async (doc) => doc;
  Notification.create = async (doc) => doc;

  const garageAUser = {
    _id: garageAId,
    role: 'garage',
    status: 'active',
    displayName: 'Perera Auto Works',
    fullName: 'Perera Auto Works',
  };

  try {
    // Test A: Required Service Type (backend 400 + frontend check)
    try {
      const res = makeRes();
      await garageController.createInvoice(
        {
          user: garageAUser,
          body: {
            vehicleId: String(vehicleAId),
            serviceDate: '2026-10-20',
            mileage: 45500,
            serviceType: '',
            workPerformed: 'Full brake check',
            partsCost: 5000,
            labourCost: 3000,
            taxAmount: 640,
            totalAmount: 8640,
          },
        },
        res,
        (e) => { throw e; }
      );
      assert.strictEqual(res.statusCode, 400);
      assert(res.body.message.toLowerCase().includes('service type'));
      assert(invoicePageSrc.includes('Select a service type before issuing a QR-importable invoice.'));
      record('A', 'Missing Service Type rejected on both backend (400) and frontend form validation', true);
    } catch (err) {
      record('A', 'Required Service Type', false, err.message);
    }

    // Test B: Mileage validation (negative and missing rejected with 400)
    try {
      const resNeg = makeRes();
      await garageController.createInvoice(
        {
          user: garageAUser,
          body: {
            vehicleId: String(vehicleAId),
            serviceDate: '2026-10-20',
            mileage: -15,
            serviceType: 'Oil & Filter Change',
            workPerformed: 'Oil change',
            partsCost: 5000,
            labourCost: 2000,
            totalAmount: 7000,
          },
        },
        resNeg,
        (e) => { throw e; }
      );
      assert.strictEqual(resNeg.statusCode, 400);

      const resMissing = makeRes();
      await garageController.createInvoice(
        {
          user: garageAUser,
          body: {
            vehicleId: String(vehicleAId),
            serviceDate: '2026-10-20',
            serviceType: 'Oil & Filter Change',
            workPerformed: 'Oil change',
            partsCost: 5000,
            labourCost: 2000,
            totalAmount: 7000,
          },
        },
        resMissing,
        (e) => { throw e; }
      );
      assert.strictEqual(resMissing.statusCode, 400);
      record('B', 'Negative and missing mileage rejected with HTTP 400', true);
    } catch (err) {
      record('B', 'Mileage validation', false, err.message);
    }

    // Test C: Structured payload fields sent by InvoiceGeneratorPage.tsx
    try {
      for (const field of [
        'serviceDate: completionDate',
        'mileage: parsedMileage',
        'serviceType: trimmedServiceType',
        'technicianName: trimmedTechnician',
        'workPerformed: trimmedWorkPerformed',
        'partsReplaced,',
      ]) {
        assert(invoicePageSrc.includes(field), `Missing payload field: ${field}`);
      }
      assert(invoicePageSrc.includes('.split(/[\\n,]+/)') && invoicePageSrc.includes('.filter(Boolean)'));
      record('C', 'Frontend POST /garage/invoices sends all structured fields and sanitized partsReplaced array', true);
    } catch (err) {
      record('C', 'Structured payload', false, err.message);
    }

    // Test D: Backend persistence of structured fields + spoofed client garageId ignored
    try {
      const res = makeRes();
      await garageController.createInvoice(
        {
          user: garageAUser,
          body: {
            garageId: String(garageBId), // spoofed â€” must be ignored
            vehicleId: String(vehicleAId),
            serviceDate: '2026-10-20',
            mileage: 45800,
            serviceType: 'Braking System',
            technicianName: 'Nimal Tech',
            workPerformed: 'Replaced front pads and skimmed rotors',
            partsReplaced: ['  Front Brake Pads ', '', ' Brake Fluid DOT4  '],
            partsCost: 12000,
            labourCost: 4500,
            taxAmount: 1320,
            totalAmount: 17820,
            notes: 'Structured test invoice',
          },
        },
        res,
        (e) => { throw e; }
      );
      assert.strictEqual(res.statusCode, 201);
      const saved = res.body.data.invoice;
      assert.strictEqual(String(saved.garageId), String(garageAId), 'Must use req.user._id, never client garageId');
      assert.strictEqual(saved.mileage, 45800);
      assert.strictEqual(saved.serviceType, 'Braking System');
      assert.strictEqual(saved.technicianName, 'Nimal Tech');
      assert.strictEqual(saved.workPerformed, 'Replaced front pads and skimmed rotors');
      assert.deepStrictEqual(saved.partsReplaced, ['Front Brake Pads', 'Brake Fluid DOT4']);
      assert(saved.serviceDate instanceof Date);
      assert(saved.invoiceNumber.startsWith('INV-'));
      record('D', 'Backend persists structured fields, strips empty parts, and enforces req.user._id garageId', true);
    } catch (err) {
      record('D', 'Backend persistence', false, err.message);
    }

    // Test E: Existing valid serviceRecordId accepted (same vehicle + same garage + verified_garage)
    try {
      const res = makeRes();
      await garageController.createInvoice(
        {
          user: garageAUser,
          body: {
            vehicleId: String(vehicleAId),
            serviceRecordId: String(validSRId),
            partsCost: 5000,
            labourCost: 2000,
            taxAmount: 560,
            totalAmount: 7560,
          },
        },
        res,
        (e) => { throw e; }
      );
      assert.strictEqual(res.statusCode, 201);
      assert.strictEqual(String(res.body.data.invoice.serviceRecordId), String(validSRId));
      record('E', 'Valid same-vehicle/same-garage verified serviceRecordId accepted', true);
    } catch (err) {
      record('E', 'Valid serviceRecordId linking', false, err.message);
    }

    // Test F: Invalid / cross-garage / cross-vehicle serviceRecordId rejected (400 / 403)
    try {
      const resCrossGarage = makeRes();
      await garageController.createInvoice(
        {
          user: garageAUser,
          body: {
            vehicleId: String(vehicleAId),
            serviceRecordId: String(crossGarageSRId),
            serviceDate: '2026-10-20',
            mileage: 45800,
            serviceType: 'Routine Maintenance',
            workPerformed: 'Check',
            totalAmount: 5000,
          },
        },
        resCrossGarage,
        (e) => { throw e; }
      );
      assert.strictEqual(resCrossGarage.statusCode, 403);

      const resCrossVehicle = makeRes();
      await garageController.createInvoice(
        {
          user: garageAUser,
          body: {
            vehicleId: String(vehicleAId),
            serviceRecordId: String(crossVehicleSRId),
            serviceDate: '2026-10-20',
            mileage: 45800,
            serviceType: 'Routine Maintenance',
            workPerformed: 'Check',
            totalAmount: 5000,
          },
        },
        resCrossVehicle,
        (e) => { throw e; }
      );
      assert.strictEqual(resCrossVehicle.statusCode, 400);

      const resMalformed = makeRes();
      await garageController.createInvoice(
        {
          user: garageAUser,
          body: {
            vehicleId: String(vehicleAId),
            serviceRecordId: 'not-an-objectid',
            serviceDate: '2026-10-20',
            mileage: 45800,
            serviceType: 'Routine Maintenance',
            workPerformed: 'Check',
            totalAmount: 5000,
          },
        },
        resMalformed,
        (e) => { throw e; }
      );
      assert.strictEqual(resMalformed.statusCode, 400);
      record('F', 'Cross-garage (403), cross-vehicle (400), and malformed (400) serviceRecordId rejected', true);
    } catch (err) {
      record('F', 'Invalid/cross-garage serviceRecordId', false, err.message);
    }

    // Tests G, H, I, J, K, L: Static behavioral verification of InvoiceGeneratorPage.tsx
    try {
      assert(invoicePageSrc.includes("import { QRCodeSVG } from 'qrcode.react';"));
      assert(invoicePageSrc.includes("api.post<CreateImportTokenResponse>('/service-import/tokens'"));
      assert(invoicePageSrc.includes('<QRCodeSVG') && invoicePageSrc.includes('value={qrImportUrl}'));
      assert(invoicePageSrc.includes('formatExpiryDisplay(qrTokenData.expiresAt)'));
      assert(invoicePageSrc.includes('Owner can scan this QR to add this verified service to their AutoCare service history.'));
      record('G', 'Invoice success + token success renders QRCodeSVG panel with backend expiresAt', true);

      assert(invoicePageSrc.includes('Invoice created, but the Service QR could not be generated.'));
      assert(invoicePageSrc.includes('Retry QR Generation'));
      assert(invoicePageSrc.includes('qrTokenData && qrImportUrl ?'));
      record('H', 'Invoice success + token failure preserves invoice, shows truthful warning and Retry without fake QR', true);

      assert(invoicePageSrc.includes('onClick={() => void requestImportToken(issuedInvoice._id)}'));
      // Verify requestImportToken posts ONLY to /service-import/tokens and never /garage/invoices
      const fnStart = invoicePageSrc.indexOf('const requestImportToken = async');
      const fnEnd = invoicePageSrc.indexOf('const loadMatchingGarageRecords');
      const fnBody = invoicePageSrc.slice(fnStart, fnEnd);
      assert(fnBody.includes("'/service-import/tokens'") && !fnBody.includes('/garage/invoices'));
      record('I', 'Retry QR Generation calls ONLY /service-import/tokens without duplicating invoice', true);

      assert(
        invoicePageSrc.includes(
          '`${window.location.origin}/service-history?importToken=${encodeURIComponent(qrTokenData.token)}`'
        )
      );
      assert(!invoicePageSrc.includes('http://localhost') && !invoicePageSrc.includes('https://localhost'));
      record('J', 'QR URL contains ONLY window.location.origin + /service-history?importToken=<token> (no localhost/PII)', true);

      assert(!invoicePageSrc.includes('localStorage'));
      assert(!invoicePageSrc.includes('sessionStorage'));
      assert(!invoicePageSrc.includes('indexedDB'));
      assert(!invoicePageSrc.includes('console.log'));
      record('K', 'Raw token kept strictly in React memory (no localStorage/sessionStorage/indexedDB/console.log)', true);

      assert(!invoicePageSrc.includes('redirectTimerRef'));
      assert(!invoicePageSrc.includes('setTimeout(() => {\n        navigate('));
      assert(invoicePageSrc.includes('Done / Back to Dashboard'));
      record('L', '1500ms auto-redirect removed; explicit Done / Back to Dashboard action present', true);
    } catch (err) {
      record('G-L', 'Frontend QR panel & security checks', false, err.message);
    }
  } finally {
    Vehicle.findById = orig.VehicleFindById;
    ServiceRecord.findById = orig.SRFindById;
    GarageInvoice.create = orig.InvCreate;
    AuditLog.create = orig.AuditCreate;
    Notification.create = orig.NotifCreate;
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nStep 14C Test Summary: ${passed}/${results.length} passed`);
  if (passed !== results.length) {
    process.exit(1);
  }
};

run();
