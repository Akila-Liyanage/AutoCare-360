export const RECOVERY_EMAIL_STORAGE_KEY = 'autocare_recovery_email';
export const RECOVERY_RESET_SESSION_KEY = 'autocare_recovery_reset_session';

// Matches Backend 10-minute PasswordReset expiry window
const RESET_SESSION_TTL_MS = 10 * 60 * 1000;

export interface VerifiedResetContext {
  email: string;
  resetToken: string;
}

interface StoredVerifiedResetSession extends VerifiedResetContext {
  verifiedAt: number;
}

const normalizeEmail = (raw?: string | null): string =>
  typeof raw === 'string' ? raw.trim().toLowerCase() : '';

/**
 * Clears all temporary password-recovery sessionStorage keys.
 */
export const clearAllRecoveryState = (): void => {
  try {
    sessionStorage.removeItem(RECOVERY_EMAIL_STORAGE_KEY);
    sessionStorage.removeItem(RECOVERY_RESET_SESSION_KEY);
  } catch {
    // Ignore storage access restrictions
  }
};

/**
 * Starts or replaces recovery email state and clears any stale verified reset session
 * so Email A verification can never bleed into an Email B recovery flow.
 */
export const saveRecoveryEmail = (email: string): void => {
  const normalized = normalizeEmail(email);
  try {
    sessionStorage.removeItem(RECOVERY_RESET_SESSION_KEY);
    if (normalized) {
      sessionStorage.setItem(RECOVERY_EMAIL_STORAGE_KEY, normalized);
    } else {
      sessionStorage.removeItem(RECOVERY_EMAIL_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access restrictions
  }
};

/**
 * Reads the preserved recovery email for VerifyCode refresh/resend safety.
 */
export const readRecoveryEmail = (): string => {
  try {
    return normalizeEmail(sessionStorage.getItem(RECOVERY_EMAIL_STORAGE_KEY));
  } catch {
    return '';
  }
};

/**
 * Stores only the verified email + short-lived backend one-time resetToken in tab-scoped sessionStorage.
 * Never stores plaintext passwords, 6-digit OTP codes, or JWT access tokens.
 */
export const saveVerifiedResetSession = (email: string, resetToken: string): void => {
  const normalizedEmail = normalizeEmail(email);
  const trimmedToken = typeof resetToken === 'string' ? resetToken.trim() : '';

  if (!normalizedEmail || !trimmedToken) return;

  const payload: StoredVerifiedResetSession = {
    email: normalizedEmail,
    resetToken: trimmedToken,
    verifiedAt: Date.now(),
  };

  try {
    sessionStorage.setItem(RECOVERY_RESET_SESSION_KEY, JSON.stringify(payload));
    sessionStorage.removeItem(RECOVERY_EMAIL_STORAGE_KEY);
  } catch {
    // Ignore storage access restrictions
  }
};

/**
 * Reads and validates the verified reset session, expiring stale records automatically.
 */
export const readVerifiedResetSession = (): VerifiedResetContext | null => {
  try {
    const raw = sessionStorage.getItem(RECOVERY_RESET_SESSION_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<StoredVerifiedResetSession> | null;
    const email = normalizeEmail(parsed?.email);
    const resetToken = typeof parsed?.resetToken === 'string' ? parsed.resetToken.trim() : '';
    const verifiedAt = typeof parsed?.verifiedAt === 'number' ? parsed.verifiedAt : 0;

    if (!email || !resetToken || !verifiedAt || Date.now() - verifiedAt > RESET_SESSION_TTL_MS) {
      sessionStorage.removeItem(RECOVERY_RESET_SESSION_KEY);
      return null;
    }

    return { email, resetToken };
  } catch {
    try {
      sessionStorage.removeItem(RECOVERY_RESET_SESSION_KEY);
    } catch {
      // Ignore storage access restrictions
    }
    return null;
  }
};

/**
 * Resolves an atomic verified reset context from navigation state or sessionStorage
 * without ever combining Email A from one source with a resetToken for Email B from another.
 */
export const resolveVerifiedResetContext = (
  locationState?: { email?: string; resetToken?: string } | null
): VerifiedResetContext | null => {
  const stateEmail = normalizeEmail(locationState?.email);
  const stateToken =
    typeof locationState?.resetToken === 'string' ? locationState.resetToken.trim() : '';

  if (stateEmail && stateToken) {
    return { email: stateEmail, resetToken: stateToken };
  }

  return readVerifiedResetSession();
};
