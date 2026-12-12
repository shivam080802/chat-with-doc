import axios, { type AxiosInstance } from 'axios';
import { env } from '@/lib/env';
import { toApiError } from '@/lib/api/error';

/** A fresh axios instance: API base URL by default, cookies sent, 30 s timeout. */
export function createHttp(baseURL: string = env.apiUrl): AxiosInstance {
  return axios.create({
    baseURL,
    withCredentials: true,
    timeout: 30_000,
    headers: { Accept: 'application/json' },
  });
}

/** Last response interceptor on every instance, so callers only ever see `ApiError`. */
export function normalizeErrors(instance: AxiosInstance): AxiosInstance {
  instance.interceptors.response.use(undefined, (error: unknown) =>
    Promise.reject(toApiError(error)),
  );
  return instance;
}

/**
 * For the auth endpoints themselves (login, signup, refresh, logout, ...). It has no token
 * or refresh interceptors, so a failing refresh can never trigger another refresh.
 *
 * Same-origin: `app/auth/[...path]/route.ts` forwards these calls to the API, so the
 * refresh cookie is first-party even when the web app and the API are on different sites.
 */
export const authHttp = normalizeErrors(createHttp(''));
