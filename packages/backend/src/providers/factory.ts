import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { GeminiEmbeddingProvider } from './embedding/gemini.js';
import type { EmbeddingProvider } from './embedding/types.js';
import { R2FileStorage } from './storage/r2.js';
import type { FileStorage } from './storage/types.js';

/** A missing key is a deployment problem, not a user error: one clear message, 503. */
function notConfigured(what: string, keys: string): AppError {
  return new AppError('SERVICE_NOT_CONFIGURED', 503, `${what} is not configured (${keys})`);
}

let storage: FileStorage | undefined;

export function getFileStorage(): FileStorage {
  if (storage) return storage;
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_ENDPOINT } = env;
  if (!R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !(R2_ENDPOINT || R2_ACCOUNT_ID)) {
    throw notConfigured('File storage', 'R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY');
  }
  storage = new R2FileStorage({
    endpoint: R2_ENDPOINT ?? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    bucket: R2_BUCKET,
  });
  return storage;
}

let embedder: EmbeddingProvider | undefined;

export function getEmbeddingProvider(): EmbeddingProvider {
  if (embedder) return embedder;
  if (!env.GEMINI_API_KEY) throw notConfigured('Embeddings', 'GEMINI_API_KEY');
  embedder = new GeminiEmbeddingProvider(
    env.GEMINI_API_KEY,
    env.EMBEDDING_MODEL,
    env.EMBEDDING_DIMENSIONS,
  );
  return embedder;
}
