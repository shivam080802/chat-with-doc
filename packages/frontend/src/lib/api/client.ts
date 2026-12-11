import { isAxiosError, type InternalAxiosRequestConfig } from 'axios';
import { ApiError } from '@/lib/api/error';
import { createHttp, normalizeErrors } from '@/lib/api/http';
import { notifySessionExpired, refreshSession } from '@/lib/auth/session';
import { tokenStore } from '@/lib/auth/token-store';

declare module 'axios' {
  interface AxiosRequestConfig {
    /** Set on the replayed request so a second 401 does not loop. */
    _retried?: boolean;
  }
}

/**
 * The client for every authenticated call. Request interceptor: attach the access token.
 * Response interceptor: on 401, refresh once (shared by all concurrent requests) and replay
 * the request; if the refresh fails the session is over and the app is told to sign out.
 */
export const api = createHttp();

api.interceptors.request.use((config) => {
  const token = tokenStore.get();
  if (token) config.headers.set('Authorization', `Bearer ${token}`);
  return config;
});

api.interceptors.response.use(undefined, async (error: unknown) => {
  if (!isAxiosError(error) || error.response?.status !== 401 || !error.config) {
    throw error;
  }
  const original: InternalAxiosRequestConfig = error.config;
  if (original._retried) throw error;
  original._retried = true;

  try {
    const session = await refreshSession();
    original.headers.set('Authorization', `Bearer ${session.accessToken}`);
  } catch (refreshError) {
    // Only a definite "no valid session" ends the session; a network blip must not log users out.
    if (refreshError instanceof ApiError && [401, 403].includes(refreshError.status)) {
      notifySessionExpired();
    }
    throw error;
  }
  return api.request(original);
});

normalizeErrors(api);
