const crypto = require('crypto');

const RAW_TOKEN_HEX_REGEX = /^[a-f0-9]{64}$/i;
const DEFAULT_IMPORT_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const generateRawImportToken = () => crypto.randomBytes(32).toString('hex');

const isValidRawImportToken = (token) =>
  typeof token === 'string' && RAW_TOKEN_HEX_REGEX.test(token.trim());

const hashImportToken = (rawToken) =>
  crypto
    .createHash('sha256')
    .update(String(rawToken).trim().toLowerCase())
    .digest('hex');

module.exports = {
  RAW_TOKEN_HEX_REGEX,
  DEFAULT_IMPORT_TOKEN_TTL_MS,
  generateRawImportToken,
  isValidRawImportToken,
  hashImportToken,
};
