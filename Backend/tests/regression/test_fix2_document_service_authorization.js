const assert = require('assert');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../..');
const backendRoot = path.join(repoRoot, 'Backend');

const mongoose = require(path.join(backendRoot, 'node_modules/mongoose'));
const Vehicle = require(path.join(backendRoot, 'src/models/Vehicle'));
const VehicleDocument = require(path.join(backendRoot, 'src/models/VehicleDocument'));
const ServiceRecord = require(path.join(backendRoot, 'src/models/ServiceRecord'));
const AuditLog = require(path.join(backendRoot, 'src/models/AuditLog'));
const Expense = require(path.join(backendRoot, 'src/models/Expense'));
const Notification = require(path.join(backendRoot, 'src/models/Notification'));
const GarageInvoice = require(path.join(backendRoot, 'src/models/GarageInvoice'));
const { documentUploadDir } = require(path.join(backendRoot, 'src/middlewares/documentUpload'));
const documentController = require(path.join(backendRoot, 'src/controllers/documentController'));
const serviceController = require(path.join(backendRoot, 'src/controllers/serviceController'));

const makeRes = () => ({
  statusCode: 200,
  body: null,
  headers: {},
  sentFile: null,
  headersSent: false,
  setHeader(k, v) {
    this.headers[k.toLowerCase()] = v;
  },
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    this.headersSent = true;
    return this;
  },
  sendFile(filePath, cb) {
    this.sentFile = filePath;
    this.headersSent = true;
    if (cb) cb(null);
    return this;
  },
});

const run = async () => {
  const results = [];
  const record = (id, name, pass, detail = '') => {
    results.push({ id, name, pass, detail });
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Test ${id}: ${name}${detail ? ` (${detail})` : ''}`);
  };

  // Fixture IDs
  const ownerAId = new mongoose.Types.ObjectId();
  const ownerBId = new mongoose.Types.ObjectId();
  const garageAId = new mongoose.Types.ObjectId();
  const garageBId = new mongoose.Types.ObjectId();
  const vehicleAId = new mongoose.Types.ObjectId();
  const vehicleBId = new mongoose.Types.ObjectId();

  // Temp files inside documentUploadDir (strictly cleaned up in finally)
  const ts = Date.now();
  const ownerADocFile = `doc-fix2-ownerA-${ts}.pdf`;
  const ownerADocFilePath = path.join(documentUploadDir, ownerADocFile);
  const victimDocFile = `doc-fix2-victim-${ts}.pdf`;
  const victimDocFilePath = path.join(documentUploadDir, victimDocFile);
  const garageASrvImg = `srv-${String(garageAId)}-${ts}-img.jpg`;
  const garageASrvImgPath = path.join(documentUploadDir, garageASrvImg);
  const garageASrvInv = `srv-${String(garageAId)}-${ts}-inv.pdf`;
  const garageASrvInvPath = path.join(documentUploadDir, garageASrvInv);
  const garageBSrvInv = `srv-${String(garageBId)}-${ts}-inv.pdf`;
  const garageBSrvInvPath = path.join(documentUploadDir, garageBSrvInv);

  const createdFiles = [
    ownerADocFilePath,
    victimDocFilePath,
    garageASrvImgPath,
    garageASrvInvPath,
    garageBSrvInvPath,
  ];

  // Save original Mongoose methods
  const orig = {
    VehFindById: Vehicle.findById,
    DocFindById: VehicleDocument.findById,
    DocFindOne: VehicleDocument.findOne,
    DocCreate: VehicleDocument.create,
    SRFindById: ServiceRecord.findById,
    SRFindOne: ServiceRecord.findOne,
    SRCreate: ServiceRecord.create,
    AuditCreate: AuditLog.create,
    ExpCreate: Expense.create,
    NotifCreate: Notification.create,
    InvCreate: GarageInvoice.create,
    InvCount: GarageInvoice.countDocuments,
  };

  try {
    fs.writeFileSync(ownerADocFilePath, Buffer.from('%PDF-1.4\n%ownerA'));
    fs.writeFileSync(victimDocFilePath, Buffer.from('%PDF-1.4\n%victim'));
    fs.writeFileSync(garageASrvImgPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    fs.writeFileSync(garageASrvInvPath, Buffer.from('%PDF-1.4\n%garageA-inv'));
    fs.writeFileSync(garageBSrvInvPath, Buffer.from('%PDF-1.4\n%garageB-inv'));

    const ownerA = { _id: ownerAId, role: 'owner', status: 'active', fullName: 'Owner A' };
    const ownerB = { _id: ownerBId, role: 'owner', status: 'active', fullName: 'Owner B' };
    const garageA = { _id: garageAId, role: 'garage', status: 'active', fullName: 'Garage A', displayName: 'Garage A' };
    const pendingGarageA = { _id: garageAId, role: 'garage', status: 'pending', fullName: 'Garage A' };
    const garageB = { _id: garageBId, role: 'garage', status: 'active', fullName: 'Garage B' };

    const vehicleA = {
      _id: vehicleAId,
      ownerId: ownerAId,
      registrationNumber: 'WP FIX-0001',
      manufacturer: 'Toyota',
      model: 'Aqua',
      currentMileage: 40000,
      async save() { return this; },
    };
    const vehicleB = {
      _id: vehicleBId,
      ownerId: ownerBId,
      registrationNumber: 'WP FIX-0002',
      manufacturer: 'Honda',
      model: 'Fit',
      currentMileage: 30000,
      async save() { return this; },
    };

    const docAId = new mongoose.Types.ObjectId();
    const docA = {
      _id: docAId,
      vehicleId: vehicleAId,
      ownerId: ownerAId,
      uploadedBy: ownerAId,
      source: 'owner_upload',
      verificationStatus: 'self_reported',
      documentType: 'Insurance',
      title: 'Original Policy',
      description: 'Initial desc',
      notes: '',
      fileName: ownerADocFile,
      originalName: 'policy.pdf',
      fileUrl: `/api/documents/${docAId}/file`,
      issueDate: new Date('2026-01-01T00:00:00.000Z'),
      expiryDate: new Date('2027-01-01T00:00:00.000Z'),
      deleted: false,
      async save() { return this; },
      async deleteOne() { this.deleted = true; return this; },
    };

    const docBId = new mongoose.Types.ObjectId();
    const docB = {
      _id: docBId,
      vehicleId: vehicleBId,
      ownerId: ownerBId,
      uploadedBy: ownerBId,
      source: 'owner_upload',
      verificationStatus: 'self_reported',
      documentType: 'Insurance',
      title: 'Victim Policy',
      fileName: victimDocFile,
      fileUrl: `/api/documents/${docBId}/file`,
      async save() { return this; },
      async deleteOne() { return this; },
    };

    const ownerSelfSRId = new mongoose.Types.ObjectId();
    const ownerSelfSR = {
      _id: ownerSelfSRId,
      vehicleId: vehicleAId,
      garageId: null,
      recordSource: 'self_reported',
      verificationStatus: 'self_reported',
      serviceDate: new Date('2026-06-01T00:00:00.000Z'),
      mileage: 40500,
      serviceType: 'Oil Change',
      workPerformed: 'Owner DIY oil change',
      invoiceUrl: '',
      serviceImages: [],
      async save() { return this; },
    };

    const garageASRId = new mongoose.Types.ObjectId();
    const garageASR = {
      _id: garageASRId,
      vehicleId: vehicleAId,
      garageId: garageAId,
      recordSource: 'verified_garage',
      verificationStatus: 'verified',
      serviceDate: new Date('2026-07-01T00:00:00.000Z'),
      mileage: 41000,
      serviceType: 'Brake Service',
      workPerformed: 'Replaced front brake pads',
      invoiceUrl: `/api/documents/files/${garageASrvInv}`,
      serviceImages: [`/api/documents/files/${garageASrvImg}`],
      async save() { return this; },
    };

    const garageBSRId = new mongoose.Types.ObjectId();
    const garageBSR = {
      _id: garageBSRId,
      vehicleId: vehicleAId,
      garageId: garageBId,
      recordSource: 'verified_garage',
      verificationStatus: 'verified',
      serviceDate: new Date('2026-07-10T00:00:00.000Z'),
      mileage: 41500,
      serviceType: 'Inspection',
      workPerformed: 'Garage B work',
      invoiceUrl: '',
      serviceImages: [],
      async save() { return this; },
    };

    const srList = [ownerSelfSR, garageASR, garageBSR];

    Vehicle.findById = async (id) => {
      if (String(id) === String(vehicleAId)) return vehicleA;
      if (String(id) === String(vehicleBId)) return vehicleB;
      return null;
    };
    VehicleDocument.findById = async (id) => {
      if (String(id) === String(docAId)) return docA;
      if (String(id) === String(docBId)) return docB;
      return null;
    };
    VehicleDocument.findOne = async (query) => {
      if (query.fileName) {
        if (query.fileName === victimDocFile) return docB;
        if (query.fileName === ownerADocFile) return docA;
      }
      if (query.$or) {
        for (const cond of query.$or) {
          if (cond.fileName === victimDocFile) return docB;
          if (cond.fileName === ownerADocFile) return docA;
        }
      }
      return null;
    };
    VehicleDocument.create = async (d) => ({ _id: new mongoose.Types.ObjectId(), ...d, async save() { return this; } });

    ServiceRecord.findById = async (id) => srList.find((r) => String(r._id) === String(id)) || null;
    ServiceRecord.findOne = async (query) => {
      // Strictly evaluate real schema fields ONLY (invoiceUrl, serviceImages â€” NEVER non-existent photos!)
      const orList = query.$or || [];
      for (const r of srList) {
        for (const cond of orList) {
          if (cond.invoiceUrl && cond.invoiceUrl instanceof RegExp && cond.invoiceUrl.test(r.invoiceUrl || '')) {
            return r;
          }
          if (cond.serviceImages && cond.serviceImages instanceof RegExp) {
            if ((r.serviceImages || []).some((img) => cond.serviceImages.test(img))) {
              return r;
            }
          }
        }
      }
      return null;
    };
    ServiceRecord.create = async (d) => ({ _id: new mongoose.Types.ObjectId(), ...d });
    AuditLog.create = async (d) => d;
    Expense.create = async (d) => d;
    Notification.create = async (d) => d;
    GarageInvoice.create = async (d) => d;
    GarageInvoice.countDocuments = async () => 1;

    // Test A: Owner patches own document metadata -> allowed
    try {
      const res = makeRes();
      await documentController.updateVehicleDocument(
        {
          user: ownerA,
          params: { id: String(docAId) },
          body: { title: 'Updated Policy Title', description: 'Renewed', notes: 'Safe metadata' },
        },
        res,
        (e) => { throw e; }
      );
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(docA.title, 'Updated Policy Title');
      assert.strictEqual(docA.notes, 'Safe metadata');
      record('A', 'Owner patches own document metadata safely (200)', true);
    } catch (err) {
      record('A', 'Owner metadata patch', false, err.message);
    }

    // Test B: Owner attempts to patch document fileName/fileUrl -> rejected (400), unchanged
    try {
      const resFn = makeRes();
      await documentController.updateVehicleDocument(
        {
          user: ownerA,
          params: { id: String(docAId) },
          body: { fileName: victimDocFile },
        },
        resFn,
        (e) => { throw e; }
      );
      assert.strictEqual(resFn.statusCode, 400);
      assert.strictEqual(docA.fileName, ownerADocFile);

      const resUrl = makeRes();
      await documentController.updateVehicleDocument(
        {
          user: ownerA,
          params: { id: String(docAId) },
          body: { fileUrl: `/api/documents/files/${victimDocFile}` },
        },
        resUrl,
        (e) => { throw e; }
      );
      assert.strictEqual(resUrl.statusCode, 400);
      assert.strictEqual(docA.fileUrl, `/api/documents/${docAId}/file`);
      record('B', 'Document PATCH rejects fileName and fileUrl mutation (400)', true);
    } catch (err) {
      record('B', 'Document PATCH fileName/fileUrl block', false, err.message);
    }

    // Test C: Owner A attempts Owner B document mutation -> 403
    try {
      const resPatch = makeRes();
      await documentController.updateVehicleDocument(
        { user: ownerA, params: { id: String(docBId) }, body: { title: 'Hijacked' } },
        resPatch,
        (e) => { throw e; }
      );
      assert.strictEqual(resPatch.statusCode, 403);

      const resDel = makeRes();
      await documentController.deleteVehicleDocument(
        { user: ownerA, params: { id: String(docBId) }, body: {} },
        resDel,
        (e) => { throw e; }
      );
      assert.strictEqual(resDel.statusCode, 403);
      assert.strictEqual(fs.existsSync(victimDocFilePath), true);
      record('C', 'Cross-owner document patch & delete blocked (403)', true);
    } catch (err) {
      record('C', 'Cross-owner document mutation', false, err.message);
    }

    // Tests D & E: Authorized delete with forged body/query filename deletes ONLY DB-linked file, leaving victim untouched
    try {
      const resDel = makeRes();
      await documentController.deleteVehicleDocument(
        {
          user: ownerA,
          params: { id: String(docAId) },
          body: { fileName: victimDocFile, filePath: victimDocFilePath },
          query: { fileName: victimDocFile },
        },
        resDel,
        (e) => { throw e; }
      );
      assert.strictEqual(resDel.statusCode, 200);
      assert.strictEqual(docA.deleted, true);
      assert.strictEqual(fs.existsSync(ownerADocFilePath), false, 'Authorized DB-linked file should be deleted');
      assert.strictEqual(fs.existsSync(victimDocFilePath), true, 'Forged body/query victim file must remain untouched');
      record('D', 'Authorized document delete unlinks only DB-linked authorized file', true);
      record('E', 'Forged body/query filename on DELETE cannot affect another file', true);
    } catch (err) {
      record('D/E', 'Safe document delete', false, err.message);
    }

    // Test F: Metadata-only POST /api/documents with arbitrary private fileName -> 400
    try {
      const res = makeRes();
      await documentController.createVehicleDocument(
        {
          user: ownerA,
          params: { vehicleId: String(vehicleAId) },
          body: {
            documentType: 'Insurance',
            title: 'Forged Link',
            fileName: victimDocFile,
            fileUrl: `/api/documents/files/${victimDocFile}`,
          },
        },
        res,
        (e) => { throw e; }
      );
      assert.strictEqual(res.statusCode, 400);
      record('F', 'Metadata-only POST /documents with client fileName/fileUrl rejected (400)', true);
    } catch (err) {
      record('F', 'Metadata-only POST lockdown', false, err.message);
    }

    // Test G: Active Garage A edits own verified service record -> allowed (200); pending garage -> 403
    try {
      const resOwn = makeRes();
      await serviceController.updateServiceRecord(
        {
          user: garageA,
          params: { id: String(garageASRId) },
          body: { notes: 'Updated workshop notes' },
        },
        resOwn,
        (e) => { throw e; }
      );
      assert.strictEqual(resOwn.statusCode, 200);

      const resPend = makeRes();
      await serviceController.updateServiceRecord(
        {
          user: pendingGarageA,
          params: { id: String(garageASRId) },
          body: { notes: 'Pending edit' },
        },
        resPend,
        (e) => { throw e; }
      );
      assert.strictEqual(resPend.statusCode, 403);
      record('G', 'Active Garage edits own verified service record (200); pending Garage blocked (403)', true);
    } catch (err) {
      record('G', 'Garage own service record edit', false, err.message);
    }

    // Test H: Active Garage attempts to edit Owner self_reported record (garageId === null) -> 403
    try {
      const res = makeRes();
      await serviceController.updateServiceRecord(
        {
          user: garageA,
          params: { id: String(ownerSelfSRId) },
          body: { workPerformed: 'Tampered by garage' },
        },
        res,
        (e) => { throw e; }
      );
      assert.strictEqual(res.statusCode, 403);
      assert.strictEqual(ownerSelfSR.workPerformed, 'Owner DIY oil change');
      record('H', 'Garage blocked (403) from editing Owner self_reported record with garageId === null', true);
    } catch (err) {
      record('H', 'Null garageId IDOR fix', false, err.message);
    }

    // Test I: Garage A attempts to edit Garage B service record -> 403
    try {
      const res = makeRes();
      await serviceController.updateServiceRecord(
        {
          user: garageA,
          params: { id: String(garageBSRId) },
          body: { workPerformed: 'Cross-garage edit' },
        },
        res,
        (e) => { throw e; }
      );
      assert.strictEqual(res.statusCode, 403);
      record('I', 'Garage A blocked (403) from editing Garage B service record', true);
    } catch (err) {
      record('I', 'Cross-garage service edit', false, err.message);
    }

    // Test J: Owner attempts to edit verified_garage record OR elevate self_reported provenance -> 403
    try {
      const resVer = makeRes();
      await serviceController.updateServiceRecord(
        {
          user: ownerA,
          params: { id: String(garageASRId) },
          body: { notes: 'Owner trying to edit verified' },
        },
        resVer,
        (e) => { throw e; }
      );
      assert.strictEqual(resVer.statusCode, 403);

      const resEsc = makeRes();
      await serviceController.updateServiceRecord(
        {
          user: ownerA,
          params: { id: String(ownerSelfSRId) },
          body: { recordSource: 'verified_garage', verificationStatus: 'verified' },
        },
        resEsc,
        (e) => { throw e; }
      );
      assert.strictEqual(resEsc.statusCode, 403);
      assert.strictEqual(ownerSelfSR.recordSource, 'self_reported');
      record('J', 'Owner blocked (403) from modifying verified records or escalating provenance', true);
    } catch (err) {
      record('J', 'Owner provenance protection', false, err.message);
    }

    // Test K: Service invoiceUrl arbitrary private filename link rejected; uploader's own srv-<id>- accepted
    try {
      const resVictimDoc = makeRes();
      await serviceController.createServiceRecord(
        {
          user: ownerA,
          params: { vehicleId: String(vehicleAId) },
          body: {
            serviceDate: '2026-08-01',
            mileage: 42000,
            serviceType: 'Inspection',
            workPerformed: 'Check',
            invoiceUrl: `/api/documents/files/${victimDocFile}`,
          },
        },
        resVictimDoc,
        (e) => { throw e; }
      );
      assert.strictEqual(resVictimDoc.statusCode, 403);

      const resOtherGarageFile = makeRes();
      await serviceController.createServiceRecord(
        {
          user: garageA,
          params: { vehicleId: String(vehicleAId) },
          body: {
            serviceDate: '2026-08-01',
            mileage: 42000,
            serviceType: 'Inspection',
            workPerformed: 'Check',
            invoiceUrl: `/api/documents/files/${garageBSrvInv}`,
          },
        },
        resOtherGarageFile,
        (e) => { throw e; }
      );
      assert.strictEqual(resOtherGarageFile.statusCode, 403);

      const resOwnUpload = makeRes();
      await serviceController.createServiceRecord(
        {
          user: garageA,
          params: { vehicleId: String(vehicleAId) },
          body: {
            serviceDate: '2026-08-01',
            mileage: 42000,
            serviceType: 'Inspection',
            workPerformed: 'Valid uploaded invoice',
            invoiceUrl: `/api/documents/files/${garageASrvInv}`,
            serviceImages: [`/api/documents/files/${garageASrvImg}`],
          },
        },
        resOwnUpload,
        (e) => { throw e; }
      );
      assert.strictEqual(resOwnUpload.statusCode, 201);
      record('K', 'Arbitrary/cross-user invoiceUrl rejected (403); uploader-owned service file accepted (201)', true);
    } catch (err) {
      record('K', 'Service invoiceUrl linkage validation', false, err.message);
    }

    // Test L: Service image retrieval uses real ServiceRecord.serviceImages field -> authorized succeeds
    try {
      const resOwnerImg = makeRes();
      await documentController.downloadDocumentByFilename(
        { user: ownerA, params: { filename: garageASrvImg }, query: {} },
        resOwnerImg,
        (e) => { throw e; }
      );
      assert.strictEqual(resOwnerImg.statusCode, 200);
      assert.strictEqual(resOwnerImg.sentFile, path.resolve(garageASrvImgPath));
      assert.strictEqual(resOwnerImg.headers['x-content-type-options'], 'nosniff');
      assert.strictEqual(resOwnerImg.headers['cache-control'], 'private, no-store');

      const resGarageImg = makeRes();
      await documentController.downloadDocumentByFilename(
        { user: garageA, params: { filename: garageASrvImg }, query: {} },
        resGarageImg,
        (e) => { throw e; }
      );
      assert.strictEqual(resGarageImg.statusCode, 200);
      record('L', 'Authorized service image retrieval succeeds via ServiceRecord.serviceImages', true);
    } catch (err) {
      record('L', 'Service image retrieval via serviceImages', false, err.message);
    }

    // Test M: Unauthorized service image retrieval (Owner B, Garage B, Pending Garage A) -> 403
    try {
      for (const unauthUser of [ownerB, garageB, pendingGarageA]) {
        const res = makeRes();
        await documentController.downloadDocumentByFilename(
          { user: unauthUser, params: { filename: garageASrvImg }, query: {} },
          res,
          (e) => { throw e; }
        );
        assert.strictEqual(res.statusCode, 403);
        assert.strictEqual(res.sentFile, null);
        assert(!JSON.stringify(res.body).includes('uploads'));
      }
      record('M', 'Unauthorized Owner B, Garage B, and pending Garage blocked (403) on service image', true);
    } catch (err) {
      record('M', 'Unauthorized service image block', false, err.message);
    }

    // Test N: Path traversal payloads rejected cleanly (400)
    try {
      for (const badPayload of ['../.env', '..\\server.js', '%2e%2e/secret.pdf', 'sub/file.pdf']) {
        const resDl = makeRes();
        await documentController.downloadDocumentByFilename(
          { user: ownerA, params: { filename: badPayload }, query: {} },
          resDl,
          (e) => { throw e; }
        );
        assert.strictEqual(resDl.statusCode, 400, `Expected 400 for download payload: ${badPayload}`);
        assert.strictEqual(resDl.sentFile, null);
      }

      const resSrvTrav = makeRes();
      await serviceController.createServiceRecord(
        {
          user: ownerA,
          params: { vehicleId: String(vehicleAId) },
          body: {
            serviceDate: '2026-08-01',
            mileage: 42000,
            serviceType: 'Inspection',
            workPerformed: 'Check',
            invoiceUrl: '/api/documents/files/../../.env',
          },
        },
        resSrvTrav,
        (e) => { throw e; }
      );
      assert.strictEqual(resSrvTrav.statusCode, 400);
      record('N', 'Path traversal payloads rejected cleanly (400) on download and service linkage', true);
    } catch (err) {
      record('N', 'Path traversal rejection', false, err.message);
    }
  } finally {
    // Restore Mongoose models & clean up temp files
    Vehicle.findById = orig.VehFindById;
    VehicleDocument.findById = orig.DocFindById;
    VehicleDocument.findOne = orig.DocFindOne;
    VehicleDocument.create = orig.DocCreate;
    ServiceRecord.findById = orig.SRFindById;
    ServiceRecord.findOne = orig.SRFindOne;
    ServiceRecord.create = orig.SRCreate;
    AuditLog.create = orig.AuditCreate;
    Expense.create = orig.ExpCreate;
    Notification.create = orig.NotifCreate;
    GarageInvoice.create = orig.InvCreate;
    GarageInvoice.countDocuments = orig.InvCount;

    for (const f of createdFiles) {
      if (fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch {}
      }
    }
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nFix 2 Test Summary: ${passed}/${results.length} passed`);
  if (passed !== results.length) {
    process.exit(1);
  }
};

run();
