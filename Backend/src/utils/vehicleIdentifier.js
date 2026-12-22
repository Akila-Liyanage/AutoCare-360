'use strict';

/**
 * Shared Vehicle Identifier Normalization, Validation & Lookup Utilities
 * - Supports both 17-character ISO 3779 VINs and regional / JDM Chassis Numbers (e.g. NZT260-3184920)
 * - Normalizes registration numbers and chassis numbers consistently across Owner and Garage workflows
 * - Builds safe, exact, space-and-hyphen-insensitive MongoDB lookup filters without ReDoS risk
 */

const ISO_VIN_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;
// Regional / JDM Chassis format (e.g. NZT260-3184920, NHP10-23648102, ZZE1210123456):
// 9-20 chars total, alphanumeric + optional single internal hyphens, must contain both letters and digits.
const CHASSIS_NUMBER_REGEX = /^(?=[A-Z0-9-]{9,20}$)(?=.*[A-Z])(?=.*\d)[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normalizeRegistrationNumber = (rawValue) =>
  String(rawValue || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*-\s*/g, '-')
    .toUpperCase();

const normalizeVinOrChassis = (rawValue) =>
  String(rawValue || '')
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase();

const stripIdentifierSeparators = (rawValue) =>
  String(rawValue || '')
    .trim()
    .replace(/[\s-]+/g, '')
    .toUpperCase();

const isValidVinOrChassis = (rawValue) => {
  const normalized = normalizeVinOrChassis(rawValue);
  if (!normalized) return false;

  // Standard 17-character unhyphenated strings must satisfy strict ISO 3779 (no I, O, Q)
  if (!normalized.includes('-') && normalized.length === 17) {
    return ISO_VIN_REGEX.test(normalized);
  }

  // Standard ISO VIN or regional / JDM chassis number (9-20 chars, letters + digits, optional single hyphens)
  return ISO_VIN_REGEX.test(normalized) || CHASSIS_NUMBER_REGEX.test(normalized);
};

/**
 * Builds a deterministic, anchored, ReDoS-safe RegExp that matches the exact alphanumeric
 * identifier regardless of spaces or hyphens between characters (e.g., "WP CBE-4812",
 * "WPCBE4812", "WP-CBE-4812", "WP CBE 4812", "WP  CBE - 4812").
 */
const buildSeparatorInsensitiveExactRegex = (rawTerm) => {
  const alnum = stripIdentifierSeparators(rawTerm);
  if (!alnum || !/^[A-Z0-9]{2,64}$/.test(alnum)) {
    return null;
  }
  const pattern = alnum.split('').map(escapeRegex).join('[\\s-]*');
  return new RegExp(`^[\\s-]*${pattern}[\\s-]*$`, 'i');
};

/**
 * Validates raw search query input for registration plate / VIN / chassis lookups.
 */
const parseLookupIdentifier = (rawTerm) => {
  if (typeof rawTerm !== 'string') {
    return { valid: false, message: 'Please provide a valid registration number or VIN/chassis number.' };
  }

  const trimmed = rawTerm.trim();
  if (!trimmed) {
    return { valid: false, message: 'Please provide a registration number or VIN/chassis number to look up.' };
  }

  if (trimmed.length < 2 || trimmed.length > 64 || !/^[A-Za-z0-9\s-]+$/.test(trimmed)) {
    return { valid: false, message: 'Invalid registration number or VIN/chassis format.' };
  }

  const alnum = stripIdentifierSeparators(trimmed);
  if (alnum.length < 2) {
    return { valid: false, message: 'Invalid registration number or VIN/chassis format.' };
  }

  return {
    valid: true,
    trimmed,
    normalizedReg: normalizeRegistrationNumber(trimmed),
    normalizedVin: normalizeVinOrChassis(trimmed),
    alnum,
    separatorInsensitiveRegex: buildSeparatorInsensitiveExactRegex(trimmed),
  };
};

/**
 * Builds a MongoDB $or filter matching either registrationNumber or vin (chassis number)
 * with exact match + space/hyphen-insensitive exact regex.
 */
const buildVehicleIdentifierQuery = (rawTerm, { includeVin = true } = {}) => {
  const parsed = parseLookupIdentifier(rawTerm);
  if (!parsed.valid) {
    return { valid: false, message: parsed.message, filter: null };
  }

  const { normalizedReg, normalizedVin, alnum, separatorInsensitiveRegex } = parsed;
  const orConditions = [
    { registrationNumber: normalizedReg },
    { registrationNumber: alnum },
  ];

  if (separatorInsensitiveRegex) {
    orConditions.push({ registrationNumber: separatorInsensitiveRegex });
  }

  if (includeVin) {
    orConditions.push({ vin: normalizedVin });
    if (alnum !== normalizedVin) {
      orConditions.push({ vin: alnum });
    }
    if (separatorInsensitiveRegex) {
      orConditions.push({ vin: separatorInsensitiveRegex });
    }
  }

  return {
    valid: true,
    parsed,
    filter: { $or: orConditions },
  };
};

module.exports = {
  ISO_VIN_REGEX,
  CHASSIS_NUMBER_REGEX,
  escapeRegex,
  normalizeRegistrationNumber,
  normalizeVinOrChassis,
  stripIdentifierSeparators,
  isValidVinOrChassis,
  buildSeparatorInsensitiveExactRegex,
  parseLookupIdentifier,
  buildVehicleIdentifierQuery,
};
