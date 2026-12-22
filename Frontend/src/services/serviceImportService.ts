import api from './api';
import type { BackendServiceRecord } from './serviceService';

export const SERVICE_IMPORT_TOKEN_REGEX = /^[a-f0-9]{64}$/i;
const ALLOWED_IMPORT_PATHS = new Set(['/service-history', '/services']);

export interface ServiceImportPreviewVehicle {
  _id: string;
  registrationNumber: string;
  manufacturer: string;
  model: string;
}

export interface ServiceImportPreviewGarage {
  name: string;
  verified: boolean;
}

export interface ServiceImportPreviewInvoice {
  invoiceNumber: string;
  serviceDate: string;
  mileage: number;
  serviceType: string;
  technicianName: string;
  workPerformed: string;
  partsReplaced: string[];
  labourCost: number;
  partsCost: number;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
  existingServiceRecord: boolean;
}

export interface ServiceImportPreviewData {
  vehicle: ServiceImportPreviewVehicle;
  garage: ServiceImportPreviewGarage;
  invoice: ServiceImportPreviewInvoice;
}

interface ServiceImportPreviewResponse {
  success?: boolean;
  message?: string;
  data?: ServiceImportPreviewData;
}

export interface ServiceImportConfirmResult {
  success: boolean;
  alreadyLinked: boolean;
  serviceRecord: BackendServiceRecord;
}

interface ServiceImportConfirmApiResponse {
  success?: boolean;
  alreadyLinked?: boolean;
  serviceRecord?: BackendServiceRecord;
  message?: string;
}

export interface ApiErrorLike {
  status?: number;
  code?: string;
  message?: string;
  response?: {
    status?: number;
    data?: {
      code?: string;
      message?: string;
    };
  };
}

export const isValidServiceImportToken = (value?: string | null): boolean =>
  typeof value === 'string' && SERVICE_IMPORT_TOKEN_REGEX.test(value.trim());

/**
 * Strictly accepts ONLY:
 * A. AutoCare QR URL: https://<app-origin>/service-history?importToken=<64-hex>
 * B. AutoCare Mobile deep-link: autocare360://service-import/<64-hex> or autocare360://service-import?token=<64-hex>
 * C. Raw 64-hex service import token pasted manually
 * Rejects arbitrary external URLs, other query params, or malformed tokens.
 */
export const extractServiceImportToken = (
  rawInput: string,
  allowedOrigin?: string
): { valid: true; token: string } | { valid: false; error: string } => {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!trimmed) {
    return { valid: false, error: 'Invalid AutoCare Service QR.' };
  }

  if (isValidServiceImportToken(trimmed)) {
    return { valid: true, token: trimmed.toLowerCase() };
  }

  const mobileDeepLinkMatch = trimmed.match(
    /^autocare360:\/\/service-import(?:\/([a-f0-9]{64})|\/?\?token=([a-f0-9]{64}))(?:[&#].*)?$/i
  );
  if (mobileDeepLinkMatch) {
    const token = (mobileDeepLinkMatch[1] || mobileDeepLinkMatch[2] || '').toLowerCase();
    if (isValidServiceImportToken(token)) {
      return { valid: true, token };
    }
  }

  const effectiveOrigin =
    allowedOrigin || (typeof window !== 'undefined' ? window.location.origin : '');

  try {
    const parsed = trimmed.startsWith('/')
      ? new URL(trimmed, effectiveOrigin || 'https://autocare.local')
      : new URL(trimmed);

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, error: 'Invalid AutoCare Service QR.' };
    }

    if (effectiveOrigin && !trimmed.startsWith('/') && parsed.origin !== effectiveOrigin) {
      return { valid: false, error: 'Invalid AutoCare Service QR.' };
    }

    const normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/';
    if (!ALLOWED_IMPORT_PATHS.has(normalizedPath)) {
      return { valid: false, error: 'Invalid AutoCare Service QR.' };
    }

    const tokenParam = parsed.searchParams.get('importToken');
    if (!tokenParam || !isValidServiceImportToken(tokenParam)) {
      return { valid: false, error: 'Invalid AutoCare Service QR.' };
    }

    return { valid: true, token: tokenParam.trim() };
  } catch {
    return { valid: false, error: 'Invalid AutoCare Service QR.' };
  }
};

export const mapServiceImportError = (
  err: unknown
): { status?: number; message: string } => {
  const e = (err || {}) as ApiErrorLike;
  const status = e.status ?? e.response?.status;

  if (status === 400) {
    return { status, message: 'Invalid Service QR.' };
  }
  if (status === 401) {
    return { status, message: 'Your session has expired. Please sign in again.' };
  }
  if (status === 403) {
    return { status, message: 'This service QR does not belong to one of your vehicles.' };
  }
  if (status === 404) {
    return { status, message: 'Service QR not found.' };
  }
  if (status === 409) {
    return { status, message: 'This service QR has already been imported.' };
  }
  if (status === 410) {
    return { status, message: 'This Service QR has expired or was revoked.' };
  }

  return {
    status,
    message: 'Unable to verify Service QR. Try again.',
  };
};

export const mapServiceConfirmError = (
  err: unknown
): { status?: number; message: string } => {
  const e = (err || {}) as ApiErrorLike;
  const status = e.status ?? e.response?.status;

  if (status === 400) {
    return { status, message: 'Invalid Service QR or incomplete invoice data.' };
  }
  if (status === 401) {
    return { status, message: 'Your session has expired. Please sign in again.' };
  }
  if (status === 403) {
    return {
      status,
      message: 'This service does not belong to one of your vehicles, or garage authorization failed.',
    };
  }
  if (status === 404) {
    return { status, message: 'This Service QR, invoice, or service record is unavailable.' };
  }
  if (status === 409) {
    return { status, message: 'This service has already been imported.' };
  }
  if (status === 410) {
    return { status, message: 'This Service QR has expired or was revoked.' };
  }

  return {
    status,
    message: 'Unable to add service. Try again.',
  };
};

/**
 * Preview a Garage-issued Service Bill QR for the authenticated Owner.
 * GET /api/service-import/preview/:token
 */
export const previewServiceImport = async (
  rawToken: string
): Promise<ServiceImportPreviewData> => {
  const trimmed = rawToken.trim();
  if (!isValidServiceImportToken(trimmed)) {
    const err = new Error('Invalid AutoCare Service QR.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const response = await api.get<ServiceImportPreviewResponse>(
    `/service-import/preview/${encodeURIComponent(trimmed)}`
  );

  if (response.data?.success !== true || !response.data?.data) {
    const err = new Error('Unable to verify Service QR. Try again.') as Error & { status?: number };
    err.status = response.status;
    throw err;
  }

  return response.data.data;
};

/**
 * Confirm a verified Garage Service Bill QR and add/link it to the Owner's Service History.
 * POST /api/service-import/confirm
 */
export const confirmServiceImport = async (
  rawToken: string
): Promise<ServiceImportConfirmResult> => {
  const trimmed = rawToken.trim();
  if (!isValidServiceImportToken(trimmed)) {
    const err = new Error('Invalid Service QR or incomplete invoice data.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  const response = await api.post<ServiceImportConfirmApiResponse>('/service-import/confirm', {
    token: trimmed,
  });

  if (response.data?.success !== true || !response.data?.serviceRecord) {
    const err = new Error('Unable to add service. Try again.') as Error & { status?: number };
    err.status = response.status;
    throw err;
  }

  return {
    success: true,
    alreadyLinked: Boolean(response.data.alreadyLinked),
    serviceRecord: response.data.serviceRecord,
  };
};

export default {
  isValidServiceImportToken,
  extractServiceImportToken,
  mapServiceImportError,
  mapServiceConfirmError,
  previewServiceImport,
  confirmServiceImport,
};
