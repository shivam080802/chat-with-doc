import { isAxiosError } from 'axios';
import type { ApiErrorBody } from '@/lib/types';

/** Error thrown for any failed API call, parsed from `{ error: { code, message } }`. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function isErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const error = (value as { error: unknown }).error;
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { code?: unknown }).code === 'string' &&
    typeof (error as { message?: unknown }).message === 'string'
  );
}

/** Turns anything axios throws into an `ApiError` so callers deal with one error type. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (isAxiosError(error)) {
    if (!error.response) {
      return new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check your connection.');
    }
    const body: unknown = error.response.data;
    if (isErrorBody(body)) {
      return new ApiError(
        error.response.status,
        body.error.code,
        body.error.message,
        body.error.details,
      );
    }
    return new ApiError(error.response.status, 'UNKNOWN_ERROR', 'Something went wrong');
  }
  return new ApiError(0, 'UNKNOWN_ERROR', 'Something went wrong');
}
