export const AUTH_TOKEN_STORAGE_KEY = 'autocare_token';
export const AUTH_USER_STORAGE_KEY = 'autocare_user';
export const AUTH_SESSION_EXPIRED_EVENT = 'autocare:auth-session-expired';

const PUBLIC_API_PATH_PREFIXES = [
  '/auth/login',
  '/auth/register',
  '/auth/forgot-password',
  '/auth/verify-code',
  '/auth/resend-code',
  '/auth/reset-password',
  '/share-links/public/',
  '/vehicles/public-search',
];

const PUBLIC_APP_EXACT_ROUTES = new Set([
  '/',
  '/login',
  '/register',
  '/forgot-password',
  '/verify-code',
  '/reset-password',
  '/buyer-qr',
  '/verify/qr',
]);

const PUBLIC_APP_ROUTE_PREFIXES = ['/shared/'];

const normalizeApiPath = (rawUrl?: string): string => {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let pathname = rawUrl.trim();

  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      return pathname;
    }
  }

  pathname = pathname.split('?')[0].split('#')[0];
  if (pathname.startsWith('/api/')) {
    pathname = pathname.slice(4);
  }
  if (!pathname.startsWith('/')) {
    pathname = `/${pathname}`;
  }
  return pathname.toLowerCase();
};

export const isPublicApiEndpoint = (requestUrl?: string): boolean => {
  const normalized = normalizeApiPath(requestUrl);
  if (!normalized) return false;
  return PUBLIC_API_PATH_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(prefix));
};

export const isPublicAppPathname = (pathname?: string): boolean => {
  if (!pathname || typeof pathname !== 'string') return true;
  const clean = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  if (PUBLIC_APP_EXACT_ROUTES.has(clean)) return true;
  return PUBLIC_APP_ROUTE_PREFIXES.some((prefix) => clean.startsWith(prefix));
};

export interface SessionExpiryCheckInput {
  status?: number;
  requestUrl?: string;
  hadAuthToken: boolean;
}

/**
 * Only HTTP 401 from a non-public endpoint when an authenticated session existed
 * should trigger session-expired cleanup. HTTP 403 (forbidden) MUST NOT log out the user.
 */
export const shouldTriggerSessionExpiration = ({
  status,
  requestUrl,
  hadAuthToken,
}: SessionExpiryCheckInput): boolean => {
  if (status !== 401) return false;
  if (!hadAuthToken) return false;
  if (isPublicApiEndpoint(requestUrl)) return false;
  return true;
};

export const shouldRedirectToLoginOnExpiry = (pathname?: string): boolean => {
  if (!pathname) return false;
  const clean = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  if (clean === '/login') return false;
  return !isPublicAppPathname(clean);
};

export const clearStoredAuthSession = (): void => {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  localStorage.removeItem(AUTH_USER_STORAGE_KEY);
};

export const dispatchSessionExpiredEvent = (): void => {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(AUTH_SESSION_EXPIRED_EVENT));
};
