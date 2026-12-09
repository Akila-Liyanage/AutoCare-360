import axios from 'axios';
import {
  AUTH_TOKEN_STORAGE_KEY,
  clearStoredAuthSession,
  dispatchSessionExpiredEvent,
  shouldRedirectToLoginOnExpiry,
  shouldTriggerSessionExpiration,
} from '../utils/authSession';

const baseURL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api';

export const api = axios.create({
  baseURL,
  headers: {
    'Content-Type': 'application/json',
  },
});

let isHandlingSessionExpiry = false;

// Request interceptor to attach JWT Bearer token if present
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (token && config.headers) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor for centralized 401 session-expiry handling and consistent error extraction
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status: number | undefined = error.response?.status;
    const requestUrl: string | undefined = error.config?.url;
    const requestAuthHeader =
      error.config?.headers?.Authorization || error.config?.headers?.authorization;
    const hadAuthToken =
      Boolean(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)) || Boolean(requestAuthHeader);

    // Handle HTTP 401 (expired/invalid session) ONLY — never treat HTTP 403 as session expiration
    if (shouldTriggerSessionExpiration({ status, requestUrl, hadAuthToken })) {
      if (!isHandlingSessionExpiry) {
        isHandlingSessionExpiry = true;
        clearStoredAuthSession();
        dispatchSessionExpiredEvent();

        if (typeof window !== 'undefined' && shouldRedirectToLoginOnExpiry(window.location.pathname)) {
          window.setTimeout(() => {
            if (shouldRedirectToLoginOnExpiry(window.location.pathname)) {
              window.location.replace('/login');
            }
          }, 50);
        }

        window.setTimeout(() => {
          isHandlingSessionExpiry = false;
        }, 1500);
      }
    }

    let message =
      error.response?.data?.message ||
      error.message ||
      'An unexpected network error occurred. Please try again.';

    if (status === 413 || message.toLowerCase().includes('entity too large')) {
      message = 'The selected file is too large. Please choose a smaller file.';
    }

    const apiError = new Error(message) as Error & {
      status?: number;
      code?: string;
      response?: unknown;
    };
    if (status !== undefined) {
      apiError.status = status;
    }
    if (error.response?.data?.code) {
      apiError.code = error.response.data.code;
    }
    if (error.response) {
      apiError.response = error.response;
    }

    return Promise.reject(apiError);
  }
);

export default api;
