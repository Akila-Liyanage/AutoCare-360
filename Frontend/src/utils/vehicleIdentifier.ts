/**
 * Shared frontend vehicle identifier normalization and matching utilities.
 * Keeps Owner Portal and Garage Portal consistent with Backend/src/utils/vehicleIdentifier.js.
 */

const ISO_VIN_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;
const CHASSIS_NUMBER_REGEX = /^(?=[A-Z0-9-]{9,20}$)(?=.*[A-Z])(?=.*\d)[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

export const normalizeRegistrationNumber = (rawValue: string): string =>
  String(rawValue || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*-\s*/g, '-')
    .toUpperCase();

export const normalizeVinOrChassis = (rawValue: string): string =>
  String(rawValue || '')
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase();

export const stripIdentifierSeparators = (rawValue: string): string =>
  String(rawValue || '')
    .trim()
    .replace(/[\s-]+/g, '')
    .toUpperCase();

export const isValidVinOrChassis = (rawValue: string): boolean => {
  const normalized = normalizeVinOrChassis(rawValue);
  if (!normalized) return false;

  if (!normalized.includes('-') && normalized.length === 17) {
    return ISO_VIN_REGEX.test(normalized);
  }

  return ISO_VIN_REGEX.test(normalized) || CHASSIS_NUMBER_REGEX.test(normalized);
};

export const getVinOrChassisValidationError = (rawValue: string): string | null => {
  const normalized = normalizeVinOrChassis(rawValue);
  if (!normalized) return null;

  if (!normalized.includes('-') && normalized.length === 17 && !ISO_VIN_REGEX.test(normalized)) {
    return 'Invalid 17-character VIN (letters I, O, and Q are prohibited by ISO 3779).';
  }

  if (!isValidVinOrChassis(normalized)) {
    return 'Enter a valid 17-character ISO VIN or a 9–20 character chassis number (e.g. NZT260-3184920).';
  }

  return null;
};

export const identifiersEqual = (a?: string | null, b?: string | null): boolean => {
  const left = stripIdentifierSeparators(a || '');
  const right = stripIdentifierSeparators(b || '');
  return left.length > 0 && left === right;
};

export const matchesIdentifierQuery = (candidate?: string | null, query?: string | null): boolean => {
  if (!candidate || !query) return false;
  const rawCandidate = candidate.toLowerCase();
  const rawQuery = query.trim().toLowerCase();
  if (rawCandidate.includes(rawQuery)) return true;

  const compactCandidate = stripIdentifierSeparators(candidate);
  const compactQuery = stripIdentifierSeparators(query);
  return compactQuery.length > 0 && compactCandidate.includes(compactQuery);
};
