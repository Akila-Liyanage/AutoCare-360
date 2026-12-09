const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../..');
const backendRoot = path.join(repoRoot, 'Backend');

const mongoose = require(path.join(backendRoot, 'node_modules/mongoose'));
const uploadSecurity = require(path.join(backendRoot, 'src/utils/uploadSecurity'));
const documentController = require(path.join(backendRoot, 'src/controllers/documentController'));
const VehicleDocument = require(path.join(backendRoot, 'src/models/VehicleDocument'));
const Vehicle = require(path.join(backendRoot, 'src/models/Vehicle'));
const { documentUploadDir } = require(path.join(backendRoot, 'src/middlewares/documentUpload'));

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

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autocare-step12b-'));
  const tempDocFilename = `test-step12b-${Date.now()}.pdf`;
  const tempDocPath = path.join(documentUploadDir, tempDocFilename);

  try {
    // Prepare tiny temp fixtures (cleaned up in finally)
    const validJpgPath = path.join(tmpDir, 'valid.jpg');
    fs.writeFileSync(validJpgPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));

    const validPdfPath = path.join(tmpDir, 'valid.pdf');
    fs.writeFileSync(validPdfPath, Buffer.from('%PDF-1.4\n%test'));

    const disguisedExePath = path.join(tmpDir, 'disguised.pdf');
    fs.writeFileSync(disguisedExePath, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00])); // MZ PE header

    fs.writeFileSync(tempDocPath, Buffer.from('%PDF-1.4\n%private-doc'));

    // Test A: Valid JPEG upload accepted
    try {
      const check = uploadSecurity.validateUploadType(
        { mimetype: 'image/jpeg', originalname: 'car.jpg' },
        uploadSecurity.IMAGE_MIME_MAP
      );
      assert.strictEqual(check.valid, true);
      assert.strictEqual(check.canonicalExt, '.jpg');
      assert.strictEqual(uploadSecurity.validateFileSignature(validJpgPath, '.jpg'), true);
      record('A', 'Valid JPEG upload passes MIME, extension, and magic-byte checks', true);
    } catch (err) {
      record('A', 'Valid JPEG upload', false, err.message);
    }

    // Test B: Valid PDF document accepted for documents, rejected for image-only flows
    try {
      const docCheck = uploadSecurity.validateUploadType(
        { mimetype: 'application/pdf', originalname: 'policy.pdf' },
        uploadSecurity.DOCUMENT_MIME_MAP
      );
      const imgCheck = uploadSecurity.validateUploadType(
        { mimetype: 'application/pdf', originalname: 'policy.pdf' },
        uploadSecurity.IMAGE_MIME_MAP
      );
      assert.strictEqual(docCheck.valid, true);
      assert.strictEqual(docCheck.canonicalExt, '.pdf');
      assert.strictEqual(imgCheck.valid, false);
      assert.strictEqual(uploadSecurity.validateFileSignature(validPdfPath, '.pdf'), true);
      record('B', 'Valid PDF accepted in document flow and rejected in image-only flows', true);
    } catch (err) {
      record('B', 'Valid PDF document', false, err.message);
    }

    // Test C: .exe renamed as .pdf rejected (both by MIME and by magic-byte signature)
    try {
      const badMime = uploadSecurity.validateUploadType(
        { mimetype: 'application/x-msdownload', originalname: 'payload.pdf' },
        uploadSecurity.DOCUMENT_MIME_MAP
      );
      assert.strictEqual(badMime.valid, false);
      const spoofedMimeSig = uploadSecurity.validateFileSignature(disguisedExePath, '.pdf');
      assert.strictEqual(spoofedMimeSig, false);
      record('C', '.exe renamed as .pdf rejected on MIME and on spoofed-MIME magic-byte check', true);
    } catch (err) {
      record('C', 'Disguised .exe as .pdf rejection', false, err.message);
    }

    // Test D: Unsupported MIME / mismatched extension rejected
    try {
      for (const bad of [
        { mimetype: 'text/html', originalname: 'xss.html' },
        { mimetype: 'image/svg+xml', originalname: 'xss.svg' },
        { mimetype: 'application/javascript', originalname: 'evil.js' },
        { mimetype: 'image/png', originalname: 'mismatch.pdf' },
        { mimetype: 'application/pdf', originalname: 'mismatch.jpg' },
      ]) {
        assert.strictEqual(
          uploadSecurity.validateUploadType(bad, uploadSecurity.DOCUMENT_MIME_MAP).valid,
          false,
          `Expected rejection for ${bad.mimetype} / ${bad.originalname}`
        );
      }
      record('D', 'Unsupported MIME types and MIME/extension mismatches rejected', true);
    } catch (err) {
      record('D', 'Unsupported MIME rejection', false, err.message);
    }

    // Test E: File size limits enforced (5 MB images, 10 MB documents, 413 mapped)
    try {
      assert.strictEqual(uploadSecurity.IMAGE_MAX_SIZE_BYTES, 5 * 1024 * 1024);
      assert.strictEqual(uploadSecurity.DOCUMENT_MAX_SIZE_BYTES, 10 * 1024 * 1024);
      const docUpSrc = fs.readFileSync(path.join(backendRoot, 'src/middlewares/documentUpload.js'), 'utf8');
      const vehUpSrc = fs.readFileSync(path.join(backendRoot, 'src/middlewares/vehicleUpload.js'), 'utf8');
      const authRtSrc = fs.readFileSync(path.join(backendRoot, 'src/routes/authRoutes.js'), 'utf8');
      const srvRtSrc = fs.readFileSync(path.join(backendRoot, 'src/routes/serviceRoutes.js'), 'utf8');
      assert(docUpSrc.includes('DOCUMENT_MAX_SIZE_BYTES') && docUpSrc.includes('res.status(413)'));
      assert(vehUpSrc.includes('IMAGE_MAX_SIZE_BYTES') && vehUpSrc.includes('res.status(413)'));
      assert(authRtSrc.includes('IMAGE_MAX_SIZE_BYTES') && authRtSrc.includes('res.status(413)'));
      assert(srvRtSrc.includes('DOCUMENT_MAX_SIZE_BYTES') && srvRtSrc.includes('res.status(413)'));
      record('E', 'Conservative size limits (5 MB images / 10 MB docs) and HTTP 413 handling enforced', true);
    } catch (err) {
      record('E', 'Size limits check', false, err.message);
    }

    // Test F: Traversal/original filename produces pure server-generated UUID filename
    try {
      const safeName = uploadSecurity.generateSafeFilename(
        'doc',
        { mimetype: 'application/pdf', originalname: '../../etc/passwd/../../../secret.pdf' },
        uploadSecurity.DOCUMENT_MIME_MAP
      );
      assert(!safeName.includes('..'));
      assert(!safeName.includes('/'));
      assert(!safeName.includes('\\'));
      assert(!safeName.includes('passwd'));
      assert(!safeName.includes('secret'));
      assert(/^doc-\d+-[a-f0-9-]+\.pdf$/i.test(safeName), `Unexpected filename format: ${safeName}`);
      record('F', 'Server-generated UUID filename ignores originalname and blocks traversal', true);
    } catch (err) {
      record('F', 'Safe filename generation', false, err.message);
    }

    // Mocked DB tests for G, H, K (ZERO DB mutation)
    const ownerAId = new mongoose.Types.ObjectId();
    const ownerBId = new mongoose.Types.ObjectId();
    const garageAId = new mongoose.Types.ObjectId();
    const garageBId = new mongoose.Types.ObjectId();
    const adminId = new mongoose.Types.ObjectId();
    const vehicleAId = new mongoose.Types.ObjectId();
    const ownerDocId = new mongoose.Types.ObjectId();
    const garageDocId = new mongoose.Types.ObjectId();

    const mockVehicleA = { _id: vehicleAId, ownerId: ownerAId };
    const mockOwnerDoc = {
      _id: ownerDocId,
      vehicleId: vehicleAId,
      ownerId: ownerAId,
      uploadedBy: ownerAId,
      source: 'owner_upload',
      fileName: tempDocFilename,
      originalName: 'my-policy.pdf',
      fileUrl: `/api/documents/${ownerDocId}/file`,
    };
    const mockGarageDoc = {
      _id: garageDocId,
      vehicleId: vehicleAId,
      ownerId: ownerAId,
      uploadedBy: garageAId,
      source: 'verified_garage',
      fileName: tempDocFilename,
      originalName: 'garage-invoice.pdf',
      fileUrl: `/api/documents/${garageDocId}/file`,
    };

    const origDocFindById = VehicleDocument.findById;
    const origVehFindById = Vehicle.findById;

    VehicleDocument.findById = async (id) => {
      if (String(id) === String(ownerDocId)) return mockOwnerDoc;
      if (String(id) === String(garageDocId)) return mockGarageDoc;
      return null;
    };
    Vehicle.findById = async (id) => (String(id) === String(vehicleAId) ? mockVehicleA : null);

    try {
      // Test G: Owner private document access -> Owner A allowed, Owner B 403
      try {
        const resA = makeRes();
        await documentController.downloadVehicleDocumentFile(
          { user: { _id: ownerAId, role: 'owner' }, params: { id: ownerDocId.toString() }, query: {} },
          resA,
          (err) => { throw err; }
        );
        assert.strictEqual(resA.statusCode, 200);
        assert.strictEqual(resA.sentFile, path.resolve(tempDocPath));
        assert.strictEqual(resA.headers['x-content-type-options'], 'nosniff');

        const resB = makeRes();
        await documentController.downloadVehicleDocumentFile(
          { user: { _id: ownerBId, role: 'owner' }, params: { id: ownerDocId.toString() }, query: {} },
          resB,
          (err) => { throw err; }
        );
        assert.strictEqual(resB.statusCode, 403);
        assert.strictEqual(resB.sentFile, null);
        record('G', 'Owner private document download allows Owner A (200) and blocks Owner B (403)', true);
      } catch (err) {
        record('G', 'Owner private document access', false, err.message);
      }

      // Test H: Garage cross-tenant document access -> Garage A allowed on own doc, 403 on Garage B / Owner / Pending
      try {
        const resGarageOwn = makeRes();
        await documentController.downloadVehicleDocumentFile(
          { user: { _id: garageAId, role: 'garage', status: 'active' }, params: { id: garageDocId.toString() }, query: {} },
          resGarageOwn,
          (err) => { throw err; }
        );
        assert.strictEqual(resGarageOwn.statusCode, 200);

        const resGarageCross = makeRes();
        await documentController.downloadVehicleDocumentFile(
          { user: { _id: garageBId, role: 'garage', status: 'active' }, params: { id: garageDocId.toString() }, query: {} },
          resGarageCross,
          (err) => { throw err; }
        );
        assert.strictEqual(resGarageCross.statusCode, 403);

        const resGarageOnOwner = makeRes();
        await documentController.downloadVehicleDocumentFile(
          { user: { _id: garageAId, role: 'garage', status: 'active' }, params: { id: ownerDocId.toString() }, query: {} },
          resGarageOnOwner,
          (err) => { throw err; }
        );
        assert.strictEqual(resGarageOnOwner.statusCode, 403);

        const resPendingGarage = makeRes();
        await documentController.downloadVehicleDocumentFile(
          { user: { _id: garageAId, role: 'garage', status: 'pending' }, params: { id: garageDocId.toString() }, query: {} },
          resPendingGarage,
          (err) => { throw err; }
        );
        assert.strictEqual(resPendingGarage.statusCode, 403);

        const resAdmin = makeRes();
        await documentController.downloadVehicleDocumentFile(
          { user: { _id: adminId, role: 'admin', status: 'active' }, params: { id: ownerDocId.toString() }, query: {} },
          resAdmin,
          (err) => { throw err; }
        );
        assert.strictEqual(resAdmin.statusCode, 200);
        record('H', 'Garage cross-tenant/owner/pending private file access blocked (403); uploader & Admin allowed', true);
      } catch (err) {
        record('H', 'Garage cross-tenant document access', false, err.message);
      }

      // Test K: No raw filesystem path accepted or leaked in response
      try {
        const resFsPath = makeRes();
        await documentController.createVehicleDocument(
          {
            user: { _id: ownerAId, role: 'owner' },
            params: { vehicleId: vehicleAId.toString() },
            body: {
              documentType: 'Insurance',
              title: 'Policy',
              fileName: 'D:\\secret\\policy.pdf',
              fileUrl: 'D:\\secret\\policy.pdf',
            },
          },
          resFsPath,
          (err) => { throw err; }
        );
        assert.strictEqual(resFsPath.statusCode, 400);
        assert(!JSON.stringify(resFsPath.body).includes('D:\\'), 'Filesystem path leaked in error response');

        const resMissing = makeRes();
        await documentController.downloadDocumentByFilename(
          { user: { _id: adminId, role: 'admin' }, params: { filename: 'nonexistent-file-123.pdf' }, query: {} },
          resMissing,
          (err) => { throw err; }
        );
        assert.strictEqual(resMissing.statusCode, 404);
        assert(!JSON.stringify(resMissing.body).includes('uploads'), 'Internal path leaked on 404');
        record('K', 'Raw filesystem paths rejected (400) and never leaked in responses', true);
      } catch (err) {
        record('K', 'Filesystem path leak check', false, err.message);
      }
    } finally {
      VehicleDocument.findById = origDocFindById;
      Vehicle.findById = origVehFindById;
    }

    // Test I: Static exposure of private documents removed; documentRoutes mounts file routes after protect
    try {
      const serverSrc = fs.readFileSync(path.join(backendRoot, 'src/server.js'), 'utf8');
      const authRtSrc = fs.readFileSync(path.join(backendRoot, 'src/routes/authRoutes.js'), 'utf8');
      const docRtSrc = fs.readFileSync(path.join(backendRoot, 'src/routes/documentRoutes.js'), 'utf8');
      assert(!serverSrc.includes("app.use('/uploads/documents'"), 'Public /uploads/documents static mount still present');
      assert(!serverSrc.includes("app.use('/uploads',"), 'Public /uploads root static mount still present');
      assert(!authRtSrc.includes("router.use('/uploads',"), 'Public auth /uploads root static mount still present');
      assert(authRtSrc.includes("router.use('/uploads/profile',"), 'Expected scoped /uploads/profile static mount');
      const protectIdx = docRtSrc.indexOf('router.use(protect)');
      const filesIdx = docRtSrc.indexOf("router.get('/files/:filename'");
      const idFileIdx = docRtSrc.indexOf("router.get('/:id/file'");
      assert(protectIdx > 0 && filesIdx > protectIdx && idFileIdx > protectIdx, 'Document file routes must be mounted after protect');
      record('I', 'Public static exposure of private documents eliminated; file routes require protect', true);
    } catch (err) {
      record('I', 'Unauthenticated private file access prevention', false, err.message);
    }

    // Test J: Step 5 profile image traversal protection preserved & vehicle image route hardened
    try {
      const authRtSrc = fs.readFileSync(path.join(backendRoot, 'src/routes/authRoutes.js'), 'utf8');
      assert(
        authRtSrc.includes("router.get('/profile-image/:filename'") &&
          authRtSrc.includes("rawFilename.includes('..')") &&
          authRtSrc.includes('!filePath.startsWith(resolvedProfileUploadDir + path.sep)'),
        'Step 5 profile-image traversal guard altered'
      );
      for (const badName of ['../.env', '..\\server.js', '%2e%2e/secret.jpg', 'file\0.jpg', 'evil.exe']) {
        const res = uploadSecurity.resolveSafeStoredFilePath(
          tmpDir,
          badName,
          uploadSecurity.ALLOWED_IMAGE_EXTENSIONS
        );
        assert.strictEqual(res.valid, false);
        assert.strictEqual(res.status, 400);
      }
      record('J', 'Step 5 profile-image traversal guard preserved & path resolver blocks all traversal payloads', true);
    } catch (err) {
      record('J', 'Step 5 traversal protection', false, err.message);
    }
  } finally {
    uploadSecurity.safeUnlink(tempDocPath);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nSummary: ${passed}/${results.length} tests passed.`);
  if (passed !== results.length) {
    process.exit(1);
  }
};

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
