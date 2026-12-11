import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { logger } from '../../lib/logger.js';
import type { EmbeddingProvider } from '../../providers/embedding/types.js';

export interface QueryEmbeddingOptions {
  redis: () => Redis;
  embedder: EmbeddingProvider;
  userId: string;
  /** The analysed query text (NFKC, collapsed whitespace). */
  text: string;
  timeoutMs: number;
  /** 0 disables the cache. */
  cacheSeconds: number;
}

/**
 * The key includes the user (PRD rule 2: cache keys are per user), the model and dimensions
 * (a model change never serves stale vectors) and a hash of the text (no query text in Redis
 * keys).
 */
const cacheKey = (userId: string, embedder: EmbeddingProvider, text: string) =>
  `qemb:${userId}:${embedder.model}:${embedder.dimensions}:${createHash('sha256').update(text).digest('hex')}`;

const encode = (v: number[]) => Buffer.from(new Float32Array(v).buffer);

function decode(buf: Buffer, dimensions: number): number[] | null {
  if (buf.byteLength !== dimensions * 4) return null;
  const copy = new Uint8Array(buf).buffer;
  return Array.from(new Float32Array(copy));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`query embedding timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The query vector, from the Redis cache when the same user asked the same thing recently
 * (follow-ups and retries are common), else from the provider under a hard timeout. Redis
 * problems fail open. Provider failures propagate so the caller can degrade to keyword-only
 * search instead of failing the request.
 */
export async function embedQuery(
  options: QueryEmbeddingOptions,
): Promise<{ vector: number[]; cached: boolean }> {
  const { redis, embedder, userId, text, timeoutMs, cacheSeconds } = options;
  const key = cacheSeconds > 0 ? cacheKey(userId, embedder, text) : null;

  if (key) {
    try {
      const hit = await redis().getBuffer(key);
      const vector = hit ? decode(hit, embedder.dimensions) : null;
      if (vector) return { vector, cached: true };
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : 'unknown' },
        'query embedding cache read skipped',
      );
    }
  }

  const vector = await withTimeout(embedder.embedQuery(text), timeoutMs);

  if (key) {
    redis()
      .set(key, encode(vector), 'EX', cacheSeconds)
      .catch((err: unknown) =>
        logger.warn(
          { err: err instanceof Error ? err.message : 'unknown' },
          'query embedding cache write skipped',
        ),
      );
  }
  return { vector, cached: false };
}
