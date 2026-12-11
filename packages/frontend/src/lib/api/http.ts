import axios, { type AxiosInstance } from 'axios';
import { env } from '@/lib/env';
import { toApiError } from '@/lib/api/error';

/** A fresh axios instance: API base URL, cookies sent (the refresh cookie), 30 s timeout. */
export function createHttp(): AxiosInstance {
  return axios.create({
    baseURL: env.apiUrl,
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
 */
export const authHttp = normalizeErrors(createHttp());
