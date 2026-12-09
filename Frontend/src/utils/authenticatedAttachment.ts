import api from '../services/api';
import { resolveImageUrl } from './imageUrl';

export interface AuthenticatedAttachmentResult {
  blob: Blob;
  objectUrl: string;
  mimeType: string;
  isBlobUrl: boolean;
}

const API_BASE_ORIGIN = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api')
  .trim()
  .replace(/\/api\/?$/, '')
  .replace(/\/+$/, '');

/**
 * Returns true if the attachment URL points to a JWT-protected backend document/service file endpoint.
 */
export const isProtectedAttachmentUrl = (rawUrl?: string | null): boolean => {
  if (!rawUrl || !rawUrl.trim()) return false;
  const trimmed = rawUrl.trim();

  if (
    trimmed.startsWith('/api/documents/') ||
    trimmed.startsWith('api/documents/') ||
    trimmed.startsWith('/documents/files/') ||
    /^\/documents\/[^/]+\/file(\?.*)?$/i.test(trimmed)
  ) {
    return true;
  }

  if (
    API_BASE_ORIGIN &&
    (trimmed.startsWith(`${API_BASE_ORIGIN}/api/documents/`) ||
      trimmed.includes('/api/documents/files/'))
  ) {
    return true;
  }

  return false;
};

/**
 * Converts a protected attachment URL into a path suitable for `api.get(...)`
 * (where `api.defaults.baseURL` already ends with `/api`).
 */
export const toProtectedApiPath = (rawUrl: string): string => {
  const trimmed = rawUrl.trim();

  if (trimmed.startsWith('/api/')) {
    return trimmed.slice(4); // '/api/documents/files/x' -> '/documents/files/x'
  }
  if (trimmed.startsWith('api/')) {
    return `/${trimmed.slice(4)}`;
  }
  if (trimmed.startsWith('/documents/')) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname.startsWith('/api/')) {
      return `${parsed.pathname.slice(4)}${parsed.search}`;
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  }
};

/**
 * Maps attachment HTTP / network errors to safe, truthful user-facing messages
 * without ever exposing backend filesystem paths or internal stack details.
 */
export const formatAttachmentError = (err: unknown): string => {
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? (err as { status?: number }).status
      : typeof err === 'object' &&
          err !== null &&
          'response' in err &&
          typeof (err as { response?: { status?: number } }).response?.status === 'number'
        ? (err as { response?: { status?: number } }).response?.status
        : undefined;

  if (status === 401) {
    return 'Authentication required to view this private attachment. Please sign in again.';
  }
  if (status === 403) {
    return 'You do not have permission to access this private attachment.';
  }
  if (status === 404) {
    return 'This attachment could not be found or is no longer available.';
  }
  return 'Unable to load this attachment right now. Please check your connection and try again.';
};

/**
 * Safely revokes a Blob object URL to prevent browser memory leaks.
 */
export const revokeAttachmentObjectUrl = (objectUrl?: string | null): void => {
  if (objectUrl && objectUrl.startsWith('blob:')) {
    URL.revokeObjectURL(objectUrl);
  }
};

/**
 * Fetches a private service/document attachment via authenticated Axios (`Authorization: Bearer`)
 * as a Blob and creates a local Object URL. Caller MUST revoke via `revokeAttachmentObjectUrl`.
 */
export const fetchAuthenticatedAttachmentBlob = async (
  rawUrl: string,
  signal?: AbortSignal
): Promise<AuthenticatedAttachmentResult> => {
  if (!rawUrl || !rawUrl.trim()) {
    throw new Error('Attachment URL is missing.');
  }

  const trimmed = rawUrl.trim();

  if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
    return {
      blob: new Blob(),
      objectUrl: trimmed,
      mimeType: '',
      isBlobUrl: false,
    };
  }

  const requestPath = isProtectedAttachmentUrl(trimmed)
    ? toProtectedApiPath(trimmed)
    : resolveImageUrl(trimmed);

  const response = await api.get<Blob>(requestPath, {
    responseType: 'blob',
    signal,
  });

  const blob = response.data;
  const objectUrl = URL.createObjectURL(blob);

  return {
    blob,
    objectUrl,
    mimeType: blob.type || '',
    isBlobUrl: true,
  };
};

/**
 * Fetches a private attachment with JWT auth and either opens it in a new tab or triggers a download,
 * revoking the temporary Blob object URL safely afterward.
 */
export const openOrDownloadAuthenticatedAttachment = async (
  rawUrl: string,
  options: {
    fileName?: string;
    mode?: 'open' | 'download';
    revokeDelayMs?: number;
  } = {}
): Promise<void> => {
  const { fileName = 'service-attachment', mode = 'open', revokeDelayMs } = options;

  const { objectUrl, isBlobUrl } = await fetchAuthenticatedAttachmentBlob(rawUrl);

  try {
    if (mode === 'download') {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } else {
      const opened = window.open(objectUrl, '_blank', 'noopener,noreferrer');
      if (!opened) {
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
    }
  } finally {
    if (isBlobUrl) {
      const delay = revokeDelayMs ?? (mode === 'download' ? 5000 : 60000);
      window.setTimeout(() => {
        revokeAttachmentObjectUrl(objectUrl);
      }, delay);
    }
  }
};
