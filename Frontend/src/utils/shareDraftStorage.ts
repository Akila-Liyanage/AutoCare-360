import type {
  ShareAllowedSection,
  ShareLinkPermissionLevel,
} from '../services/shareLinkService';

export type ShareDraftKind = 'secure' | 'qr';
export type QRSharePurpose =
  | 'Vehicle sale'
  | 'Insurance inspection'
  | 'Vehicle verification';

export interface SecureLinkDraftData {
  vehicleId: string;
  permissionLevel: ShareLinkPermissionLevel;
  allowedSections: ShareAllowedSection[];
  startDate: string;
  expiresDate: string;
  selectedRecords: string;
  downloads: string;
  watermark: string;
  passcodeEnabled: boolean;
  savedAt: string;
}

export interface QRShareDraftData {
  vehicleId: string;
  purpose: QRSharePurpose;
  permissionLevel: ShareLinkPermissionLevel;
  allowedSections: ShareAllowedSection[];
  durationHours: number;
  scanLimit: string;
  savedAt: string;
}

export type SaveDraftResult =
  | { ok: true; key: string }
  | { ok: false; error: string };

const VALID_PERMISSIONS: ReadonlyArray<ShareLinkPermissionLevel> = [
  'full',
  'limited',
  'selected',
];

const VALID_SECTIONS: ReadonlyArray<ShareAllowedSection> = [
  'services',
  'documents',
];

const VALID_QR_PURPOSES: ReadonlyArray<QRSharePurpose> = [
  'Vehicle sale',
  'Insurance inspection',
  'Vehicle verification',
];

const sanitizeSections = (raw: unknown): ShareAllowedSection[] => {
  if (!Array.isArray(raw)) return [];
  const result: ShareAllowedSection[] = [];
  for (const item of raw) {
    if (
      typeof item === 'string' &&
      (VALID_SECTIONS as ReadonlyArray<string>).includes(item) &&
      !result.includes(item as ShareAllowedSection)
    ) {
      result.push(item as ShareAllowedSection);
    }
  }
  return result;
};

const sanitizePermission = (
  raw: unknown,
  fallback: ShareLinkPermissionLevel
): ShareLinkPermissionLevel => {
  if (
    typeof raw === 'string' &&
    (VALID_PERMISSIONS as ReadonlyArray<string>).includes(raw)
  ) {
    return raw as ShareLinkPermissionLevel;
  }
  return fallback;
};

const sanitizeKeyPart = (value?: string | null): string =>
  (value || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');

/**
 * Builds an owner- and vehicle-scoped localStorage key so drafts never leak
 * across vehicles or across multiple owners sharing the same browser profile.
 */
export const buildShareDraftKey = (
  kind: ShareDraftKind,
  ownerId: string | null | undefined,
  vehicleId: string
): string => {
  const safeVehicleId = sanitizeKeyPart(vehicleId);
  const safeOwnerId = sanitizeKeyPart(ownerId);
  if (safeOwnerId) {
    return `autocare_${safeOwnerId}_share_draft_${kind}_${safeVehicleId}`;
  }
  return `autocare_share_draft_${kind}_${safeVehicleId}`;
};

export const saveSecureLinkDraft = (
  ownerId: string | null | undefined,
  vehicleId: string,
  input: Omit<SecureLinkDraftData, 'vehicleId' | 'savedAt'>
): SaveDraftResult => {
  const safeVehicleId = sanitizeKeyPart(vehicleId);
  if (!safeVehicleId) {
    return { ok: false, error: 'Select a vehicle before saving a draft.' };
  }

  const key = buildShareDraftKey('secure', ownerId, safeVehicleId);

  // Whitelist ONLY non-sensitive configuration fields (never rawToken, tokenHash, passcode plaintext, JWT, or PII)
  const payload: SecureLinkDraftData = {
    vehicleId: safeVehicleId,
    permissionLevel: sanitizePermission(input.permissionLevel, 'selected'),
    allowedSections: sanitizeSections(input.allowedSections),
    startDate: typeof input.startDate === 'string' ? input.startDate : '',
    expiresDate: typeof input.expiresDate === 'string' ? input.expiresDate : '',
    selectedRecords: typeof input.selectedRecords === 'string' ? input.selectedRecords : '',
    downloads: typeof input.downloads === 'string' ? input.downloads : 'Disabled',
    watermark: typeof input.watermark === 'string' ? input.watermark : 'Recipient email',
    passcodeEnabled: Boolean(input.passcodeEnabled),
    savedAt: new Date().toISOString(),
  };

  try {
    localStorage.setItem(key, JSON.stringify(payload));
    return { ok: true, key };
  } catch {
    return {
      ok: false,
      error: 'Unable to save draft in browser storage. Check storage permissions or quota.',
    };
  }
};

export const loadSecureLinkDraft = (
  ownerId: string | null | undefined,
  vehicleId: string
): SecureLinkDraftData | null => {
  const safeVehicleId = sanitizeKeyPart(vehicleId);
  if (!safeVehicleId) return null;

  const key = buildShareDraftKey('secure', ownerId, safeVehicleId);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SecureLinkDraftData> | null;
    if (!parsed || typeof parsed !== 'object' || parsed.vehicleId !== safeVehicleId) {
      return null;
    }

    return {
      vehicleId: safeVehicleId,
      permissionLevel: sanitizePermission(parsed.permissionLevel, 'selected'),
      allowedSections: sanitizeSections(parsed.allowedSections),
      startDate: typeof parsed.startDate === 'string' ? parsed.startDate : '',
      expiresDate: typeof parsed.expiresDate === 'string' ? parsed.expiresDate : '',
      selectedRecords: typeof parsed.selectedRecords === 'string' ? parsed.selectedRecords : '',
      downloads: typeof parsed.downloads === 'string' ? parsed.downloads : 'Disabled',
      watermark: typeof parsed.watermark === 'string' ? parsed.watermark : 'Recipient email',
      passcodeEnabled: Boolean(parsed.passcodeEnabled),
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
    };
  } catch {
    return null;
  }
};

export const clearSecureLinkDraft = (
  ownerId: string | null | undefined,
  vehicleId: string
): void => {
  const safeVehicleId = sanitizeKeyPart(vehicleId);
  if (!safeVehicleId) return;
  const key = buildShareDraftKey('secure', ownerId, safeVehicleId);
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage removal errors
  }
};

export const saveQRShareDraft = (
  ownerId: string | null | undefined,
  vehicleId: string,
  input: Omit<QRShareDraftData, 'vehicleId' | 'savedAt'>
): SaveDraftResult => {
  const safeVehicleId = sanitizeKeyPart(vehicleId);
  if (!safeVehicleId) {
    return { ok: false, error: 'Select a vehicle before saving a QR draft.' };
  }

  const key = buildShareDraftKey('qr', ownerId, safeVehicleId);
  const safePurpose: QRSharePurpose = (VALID_QR_PURPOSES as ReadonlyArray<string>).includes(
    input.purpose
  )
    ? input.purpose
    : 'Vehicle sale';
  const safeDuration =
    typeof input.durationHours === 'number' &&
    Number.isFinite(input.durationHours) &&
    input.durationHours > 0
      ? input.durationHours
      : 48;

  // Whitelist ONLY non-sensitive QR configuration fields (never rawToken, qrToken, tokenHash, QR blobs, JWT, or PII)
  const payload: QRShareDraftData = {
    vehicleId: safeVehicleId,
    purpose: safePurpose,
    permissionLevel: sanitizePermission(input.permissionLevel, 'limited'),
    allowedSections: sanitizeSections(input.allowedSections),
    durationHours: safeDuration,
    scanLimit: typeof input.scanLimit === 'string' ? input.scanLimit : '10 scans',
    savedAt: new Date().toISOString(),
  };

  try {
    localStorage.setItem(key, JSON.stringify(payload));
    return { ok: true, key };
  } catch {
    return {
      ok: false,
      error: 'Unable to save QR draft in browser storage. Check storage permissions or quota.',
    };
  }
};

export const loadQRShareDraft = (
  ownerId: string | null | undefined,
  vehicleId: string
): QRShareDraftData | null => {
  const safeVehicleId = sanitizeKeyPart(vehicleId);
  if (!safeVehicleId) return null;

  const key = buildShareDraftKey('qr', ownerId, safeVehicleId);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<QRShareDraftData> | null;
    if (!parsed || typeof parsed !== 'object' || parsed.vehicleId !== safeVehicleId) {
      return null;
    }

    const safePurpose: QRSharePurpose =
      typeof parsed.purpose === 'string' &&
      (VALID_QR_PURPOSES as ReadonlyArray<string>).includes(parsed.purpose)
        ? (parsed.purpose as QRSharePurpose)
        : 'Vehicle sale';

    const safeDuration =
      typeof parsed.durationHours === 'number' &&
      Number.isFinite(parsed.durationHours) &&
      parsed.durationHours > 0
        ? parsed.durationHours
        : 48;

    return {
      vehicleId: safeVehicleId,
      purpose: safePurpose,
      permissionLevel: sanitizePermission(parsed.permissionLevel, 'limited'),
      allowedSections: sanitizeSections(parsed.allowedSections),
      durationHours: safeDuration,
      scanLimit: typeof parsed.scanLimit === 'string' ? parsed.scanLimit : '10 scans',
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
    };
  } catch {
    return null;
  }
};

export const clearQRShareDraft = (
  ownerId: string | null | undefined,
  vehicleId: string
): void => {
  const safeVehicleId = sanitizeKeyPart(vehicleId);
  if (!safeVehicleId) return;
  const key = buildShareDraftKey('qr', ownerId, safeVehicleId);
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage removal errors
  }
};
