const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Canonical MIME -> allowed extensions + canonical stored extension maps
const IMAGE_MIME_MAP = Object.freeze({
  'image/jpeg': { extensions: ['.jpg', '.jpeg'], canonicalExt: '.jpg' },
  'image/jpg': { extensions: ['.jpg', '.jpeg'], canonicalExt: '.jpg' },
  'image/png': { extensions: ['.png'], canonicalExt: '.png' },
  'image/webp': { extensions: ['.webp'], canonicalExt: '.webp' },
});

const DOCUMENT_MIME_MAP = Object.freeze({
  'application/pdf': { extensions: ['.pdf'], canonicalExt: '.pdf' },
  'image/jpeg': { extensions: ['.jpg', '.jpeg'], canonicalExt: '.jpg' },
  'image/jpg': { extensions: ['.jpg', '.jpeg'], canonicalExt: '.jpg' },
  'image/png': { extensions: ['.png'], canonicalExt: '.png' },
});

const SERVICE_MEDIA_MIME_MAP = Object.freeze({
  ...DOCUMENT_MIME_MAP,
  'image/webp': { extensions: ['.webp'], canonicalExt: '.webp' },
});

const ALLOWED_IMAGE_EXTENSIONS = Object.freeze(['.jpg', '.jpeg', '.png', '.webp']);
const ALLOWED_DOCUMENT_EXTENSIONS = Object.freeze(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);

const IMAGE_MAX_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const DOCUMENT_MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

const safeUnlink = (filePath) => {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore cleanup errors
  }
};

/**
 * Validates BOTH declared MIME type AND original filename extension,
 * requiring them to be mutually consistent (prevents || bypasses and renamed executables).
 */
const validateUploadType = (file, allowedMap) => {
  if (!file || typeof file.mimetype !== 'string' || typeof file.originalname !== 'string') {
    return { valid: false, canonicalExt: '' };
  }

  const normalizedMime = file.mimetype.trim().toLowerCase();
  const ext = path.extname(file.originalname).trim().toLowerCase();
  const spec = allowedMap[normalizedMime];

  if (!spec || !ext || !spec.extensions.includes(ext)) {
    return { valid: false, canonicalExt: '' };
  }

  return { valid: true, canonicalExt: spec.canonicalExt };
};

/**
 * Generates a pure server-controlled filename using timestamp + UUID + validated canonical extension.
 * Never embeds user-supplied originalname text, path separators, or traversal sequences.
 */
const generateSafeFilename = (prefix, file, allowedMap) => {
  const { valid, canonicalExt } = validateUploadType(file, allowedMap);
  const safePrefix = String(prefix || 'file')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 32) || 'file';
  const ext = valid ? canonicalExt : '.bin';
  const uuid =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : crypto.randomBytes(16).toString('hex');
  return `${safePrefix}-${Date.now()}-${uuid}${ext}`;
};

/**
 * Inspects leading magic bytes of an uploaded file to catch disguised files
 * (e.g., an .exe renamed to .pdf even with a spoofed Content-Type header).
 */
const validateFileSignature = (filePath, expectedExt) => {
  if (!filePath || !expectedExt) return false;
  let fd;
  try {
    const buffer = Buffer.alloc(12);
    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buffer, 0, 12, 0);
    if (bytesRead < 4) return false;

    const ext = expectedExt.toLowerCase();
    if (ext === '.pdf') {
      // %PDF-
      return (
        bytesRead >= 5 &&
        buffer[0] === 0x25 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x44 &&
        buffer[3] === 0x46 &&
        buffer[4] === 0x2d
      );
    }
    if (ext === '.jpg' || ext === '.jpeg') {
      // FF D8 FF
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    if (ext === '.png') {
      // 89 50 4E 47 0D 0A 1A 0A
      return (
        bytesRead >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    }
    if (ext === '.webp') {
      // RIFF....WEBP
      return (
        bytesRead >= 12 &&
        buffer.toString('ascii', 0, 4) === 'RIFF' &&
        buffer.toString('ascii', 8, 12) === 'WEBP'
      );
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }
};

/**
 * Safely resolves a stored filename within baseDir while rejecting null bytes,
 * traversal tokens, URL-encoded separators, and disallowed extensions.
 */
const resolveSafeStoredFilePath = (baseDir, rawFilename, allowedExtensions) => {
  if (
    !rawFilename ||
    typeof rawFilename !== 'string' ||
    !rawFilename.trim() ||
    rawFilename.includes('\0') ||
    rawFilename.includes('..') ||
    rawFilename.includes('/') ||
    rawFilename.includes('\\') ||
    /%2e|%2f|%5c/i.test(rawFilename)
  ) {
    return { valid: false, status: 400, message: 'Invalid filename.' };
  }

  const safeFilename = path.basename(rawFilename);
  const ext = path.extname(safeFilename).toLowerCase();
  if (
    safeFilename !== rawFilename ||
    safeFilename === '.' ||
    safeFilename === '..' ||
    !Array.isArray(allowedExtensions) ||
    !allowedExtensions.includes(ext)
  ) {
    return { valid: false, status: 400, message: 'Invalid filename.' };
  }

  const resolvedBaseDir = path.resolve(baseDir);
  const resolvedPath = path.resolve(resolvedBaseDir, safeFilename);
  if (!resolvedPath.startsWith(resolvedBaseDir + path.sep)) {
    return { valid: false, status: 400, message: 'Invalid filename.' };
  }

  let stat;
  try {
    stat = fs.statSync(resolvedPath);
  } catch {
    return { valid: false, status: 404, message: 'Requested file not found.' };
  }

  if (!stat.isFile()) {
    return { valid: false, status: 404, message: 'Requested file not found.' };
  }

  return { valid: true, filePath: resolvedPath, safeFilename, ext };
};

/**
 * Detects raw OS filesystem paths so APIs never accept or return internal paths (e.g. D:\..., /home/...).
 */
const containsFilesystemPath = (value) => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith('\\\\') ||
    trimmed.startsWith('/home/') ||
    trimmed.startsWith('/Users/') ||
    trimmed.startsWith('/var/') ||
    trimmed.startsWith('/etc/') ||
    trimmed.includes('..')
  );
};

module.exports = {
  IMAGE_MIME_MAP,
  DOCUMENT_MIME_MAP,
  SERVICE_MEDIA_MIME_MAP,
  ALLOWED_IMAGE_EXTENSIONS,
  ALLOWED_DOCUMENT_EXTENSIONS,
  IMAGE_MAX_SIZE_BYTES,
  DOCUMENT_MAX_SIZE_BYTES,
  safeUnlink,
  validateUploadType,
  generateSafeFilename,
  validateFileSignature,
  resolveSafeStoredFilePath,
  containsFilesystemPath,
};
