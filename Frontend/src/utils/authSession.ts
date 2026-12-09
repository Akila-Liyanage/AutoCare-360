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

export type AppUserRole = 'owner' | 'garage' | 'admin';

export interface ReturnLocationLike {
  pathname?: string;
  search?: string;
  hash?: string;
}

const AUTH_FLOW_ROUTES = new Set([
  '/login',
  '/register',
  '/forgot-password',
  '/verify-code',
  '/reset-password',
]);

const OWNER_ROUTE_PREFIXES = [
  '/vehicles',
  '/service-history',
  '/services',
  '/notifications',
  '/expenses',
  '/sharing',
  '/profile',
];

export const getDefaultRoleRoute = (role: AppUserRole, status?: string): string => {
  if (role === 'admin') {
    return '/admin/dashboard';
  }
  if (role === 'garage') {
    return status === 'pending' ? '/garage/verification-pending' : '/garage/dashboard';
  }
  return '/vehicles';
};

export const isRouteAllowedForRole = (
  pathname: string,
  role: AppUserRole,
  status?: string
): boolean => {
  const clean = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  if (AUTH_FLOW_ROUTES.has(clean)) {
    return false;
  }

  if (role === 'admin') {
    return clean === '/admin' || clean.startsWith('/admin/');
  }

  if (role === 'garage') {
    if (status === 'pending') {
      return clean === '/garage/verification-pending';
    }
    if (clean === '/garage/verification-pending') {
      return false;
    }
    return clean === '/garage' || clean.startsWith('/garage/');
  }

  // Vehicle Owner role
  return OWNER_ROUTE_PREFIXES.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`));
};

/**
 * Resolves a safe, internal, role-compatible post-login destination from React Router's
 * location.state.from. Strictly blocks open redirects (external URLs, protocol-relative //,
 * backslashes, or non-HTTP schemes) and role-incompatible routes.
 */
export const resolvePostLoginRedirect = (
  from: string | ReturnLocationLike | null | undefined,
  role: AppUserRole,
  status?: string
): string => {
  const fallback = getDefaultRoleRoute(role, status);
  if (!from) {
    return fallback;
  }

  let candidate = '';
  if (typeof from === 'string') {
    candidate = from.trim();
  } else if (typeof from === 'object' && typeof from.pathname === 'string') {
    const pathname = from.pathname.trim();
    const search = typeof from.search === 'string' ? from.search : '';
    const hash = typeof from.hash === 'string' ? from.hash : '';
    candidate = `${pathname}${search}${hash}`;
  }

  // Must start with a single leading slash (block http://, https://, javascript:, //evil.com, /\evil.com)
  if (
    !candidate ||
    !candidate.startsWith('/') ||
    candidate.startsWith('//') ||
    candidate.includes('\\') ||
    /[\r\n]/.test(candidate)
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(candidate, 'https://autocare.local');
    if (parsed.origin !== 'https://autocare.local') {
      return fallback;
    }

    if (!isRouteAllowedForRole(parsed.pathname, role, status)) {
      return fallback;
    }

    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
};
