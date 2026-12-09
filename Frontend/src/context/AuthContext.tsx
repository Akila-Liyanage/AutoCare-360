/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useState, useEffect, useCallback, useRef } from 'react';
import authService, {
  type UserProfile,
  type LoginPayload,
  type RegisterPayload,
  type AuthResponse,
  type UpdateProfilePayload,
} from '../services/authService';
import {
  AUTH_SESSION_EXPIRED_EVENT,
  AUTH_TOKEN_STORAGE_KEY,
  AUTH_USER_STORAGE_KEY,
  clearStoredAuthSession,
} from '../utils/authSession';

export interface AuthContextType {
  user: UserProfile | null;
  token: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (payload: LoginPayload) => Promise<AuthResponse>;
  register: (payload: RegisterPayload) => Promise<AuthResponse>;
  logout: () => void;
  refreshUser: () => Promise<UserProfile | null>;
  updateUserProfile: (payload: UpdateProfilePayload) => Promise<UserProfile>;
  uploadProfileImage: (file: File) => Promise<UserProfile>;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(() => {
    const saved = localStorage.getItem('autocare_user');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        return null;
      }
    }
    return null;
  });

  const [token, setToken] = useState<string | null>(() => {
    return localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  });

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const currentTokenRef = useRef<string | null>(token);
  const syncRequestIdRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Validate session on mount
  useEffect(() => {
    const verifySession = async () => {
      const storedToken = localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
      currentTokenRef.current = storedToken;
      if (!storedToken) {
        setIsLoading(false);
        return;
      }

      const requestId = ++syncRequestIdRef.current;

      try {
        const { data } = await authService.getMe();
        if (!isMountedRef.current || requestId !== syncRequestIdRef.current) return;
        setUser(data.user);
        setToken(storedToken);
        localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(data.user));
      } catch {
        if (!isMountedRef.current || requestId !== syncRequestIdRef.current) return;
        // Token expired or invalid
        clearStoredAuthSession();
        currentTokenRef.current = null;
        setUser(null);
        setToken(null);
      } finally {
        if (isMountedRef.current && requestId === syncRequestIdRef.current) {
          setIsLoading(false);
        }
      }
    };

    void verifySession();
  }, []);

  const login = useCallback(async (payload: LoginPayload): Promise<AuthResponse> => {
    const response = await authService.login(payload);
    const { user: loggedInUser, token: authToken } = response.data;

    syncRequestIdRef.current += 1;
    currentTokenRef.current = authToken;
    localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, authToken);
    localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(loggedInUser));

    setToken(authToken);
    setUser(loggedInUser);
    setIsLoading(false);

    return response;
  }, []);

  const register = useCallback(async (payload: RegisterPayload): Promise<AuthResponse> => {
    const response = await authService.register(payload);
    const { user: registeredUser, token: authToken } = response.data;

    syncRequestIdRef.current += 1;
    currentTokenRef.current = authToken;
    localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, authToken);
    localStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(registeredUser));

    setToken(authToken);
    setUser(registeredUser);
    setIsLoading(false);

    return response;
  }, []);

  const logout = useCallback(() => {
    syncRequestIdRef.current += 1;
    currentTokenRef.current = null;
    authService.logout();
    setUser(null);
    setToken(null);
    setIsLoading(false);
  }, []);

  // Listen for centralized HTTP 401 session-expiration events from the API client
  useEffect(() => {
    const handleSessionExpired = () => {
      logout();
    };

    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => {
      window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
    };
  }, [logout]);

  // Synchronize auth state across browser tabs when AutoCare auth storage keys change
  useEffect(() => {
    const handleStorageChange = (event: StorageEvent) => {
      // Ignore unrelated localStorage keys
      if (
        event.key !== null &&
        event.key !== AUTH_TOKEN_STORAGE_KEY &&
        event.key !== AUTH_USER_STORAGE_KEY
      ) {
        return;
      }

      const latestToken = localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);

      // Token removed (logout or localStorage.clear() in another tab)
      if (!latestToken) {
        if (currentTokenRef.current !== null) {
          syncRequestIdRef.current += 1;
          currentTokenRef.current = null;
          setToken(null);
          setUser(null);
          setIsLoading(false);
        }
        return;
      }

      // Same token: avoid duplicate /auth/me calls or storage write loops
      if (latestToken === currentTokenRef.current) {
        if (event.key === AUTH_USER_STORAGE_KEY && event.newValue) {
          try {
            const parsedUser = JSON.parse(event.newValue) as UserProfile;
            setUser(parsedUser);
          } catch {
            // Ignore malformed user payload when token is unchanged
          }
        }
        return;
      }

      // Token added or switched (e.g. Garage -> Owner in another tab):
      // Clear stale role UI immediately and re-verify authoritative user via /auth/me
      const requestId = ++syncRequestIdRef.current;
      currentTokenRef.current = latestToken;
      setIsLoading(true);
      setToken(latestToken);
      setUser(null);

      authService
        .getMe()
        .then(({ data }) => {
          if (!isMountedRef.current || requestId !== syncRequestIdRef.current) return;
          setUser(data.user);
          setToken(latestToken);
        })
        .catch(() => {
          if (!isMountedRef.current || requestId !== syncRequestIdRef.current) return;
          // Another tab wrote an invalid/expired token: clear auth safely so guards redirect to /login
          clearStoredAuthSession();
          currentTokenRef.current = null;
          setUser(null);
          setToken(null);
        })
        .finally(() => {
          if (isMountedRef.current && requestId === syncRequestIdRef.current) {
            setIsLoading(false);
          }
        });
    };

    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
    };
  }, []);

  const refreshUser = useCallback(async (): Promise<UserProfile | null> => {
    try {
      const { data } = await authService.getMe();
      setUser(data.user);
      localStorage.setItem('autocare_user', JSON.stringify(data.user));
      return data.user;
    } catch {
      return null;
    }
  }, []);

  const updateUserProfile = useCallback(async (payload: UpdateProfilePayload): Promise<UserProfile> => {
    const response = await authService.updateProfile(payload);
    const updatedUser = response.data.user;
    setUser(updatedUser);
    localStorage.setItem('autocare_user', JSON.stringify(updatedUser));
    return updatedUser;
  }, []);

  const uploadProfileImage = useCallback(async (file: File): Promise<UserProfile> => {
    const response = await authService.uploadProfileImage(file);
    const updatedUser = response.data.user;
    setUser(updatedUser);
    localStorage.setItem('autocare_user', JSON.stringify(updatedUser));
    return updatedUser;
  }, []);

  const value: AuthContextType = {
    user,
    token,
    isLoading,
    isAuthenticated: !!token && !!user,
    login,
    register,
    logout,
    refreshUser,
    updateUserProfile,
    uploadProfileImage,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export default AuthProvider;
