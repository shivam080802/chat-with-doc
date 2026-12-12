import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { GeminiEmbeddingProvider } from './embedding/gemini.js';
import { FallbackLlmProvider } from './llm/fallback.js';
import { GeminiLlmProvider } from './llm/gemini.js';
import { GroqLlmProvider } from './llm/groq.js';
import type { LlmProvider } from './llm/types.js';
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

let chatLlm: LlmProvider | undefined;
let fastLlm: LlmProvider | undefined;

function geminiModels(models: string[]): LlmProvider[] {
  if (!env.GEMINI_API_KEY) throw notConfigured('Answer generation', 'GEMINI_API_KEY');
  const unique = [...new Set(models.filter(Boolean))];
  return unique.map(
    (model) => new GeminiLlmProvider(env.GEMINI_API_KEY!, model, env.LLM_TIMEOUT_MS),
  );
}

function geminiChain(models: string[]): LlmProvider {
  return new FallbackLlmProvider(geminiModels(models));
}

/**
 * The answer model: Groq when `GROQ_API_KEY` is set, then the Gemini chat and fallback models
 * (failover before the first token).
 */
export function getChatLlm(): LlmProvider {
  chatLlm ??= new FallbackLlmProvider([
    ...(env.GROQ_API_KEY
      ? [new GroqLlmProvider(env.GROQ_API_KEY, env.GROQ_MODEL, env.LLM_TIMEOUT_MS)]
      : []),
    ...geminiModels([env.GEMINI_CHAT_MODEL, env.GEMINI_FALLBACK_MODEL]),
  ]);
  return chatLlm;
}

/** The small, fast model for follow-up rewriting and summaries (the chat model backs it up). */
export function getFastLlm(): LlmProvider {
  fastLlm ??= geminiChain([env.GEMINI_FAST_MODEL, env.GEMINI_CHAT_MODEL]);
  return fastLlm;
}
