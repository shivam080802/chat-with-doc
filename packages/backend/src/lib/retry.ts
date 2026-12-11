import { setTimeout as sleep } from 'node:timers/promises';

export interface RetryOptions {
  attempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Return false to stop retrying (non-retryable error). */
  shouldRetry: (err: unknown) => boolean;
  /** Server-suggested delay (e.g. `retry-after`), used instead of the backoff when present. */
  delayHintMs?: (err: unknown) => number | undefined;
}

/** Exponential backoff with full jitter. Rethrows the last error. */
export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= options.attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt === options.attempts || !options.shouldRetry(err)) throw err;
      const backoff = Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** (attempt - 1));
      const hinted = options.delayHintMs?.(err);
      await sleep(hinted ?? Math.random() * backoff);
    }
  }
  throw lastError;
}
