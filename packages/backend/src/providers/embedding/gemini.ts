import { ApiError, GoogleGenAI } from '@google/genai';
import { ProviderError } from '../llm/types.js';
import type { EmbeddingProvider } from './types.js';

/** Statuses worth retrying: rate limits, timeouts and server errors. */
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

function l2Normalize(vector: number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  return norm === 0 ? vector : vector.map((v) => v / norm);
}

/**
 * Gemini embeddings (`gemini-embedding-001`). Vectors below the native 3,072 dimensions are
 * not unit length, so they are normalised here; cosine and dot product then agree.
 */
export class GeminiEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'gemini';
  private readonly client: GoogleGenAI;

  constructor(
    apiKey: string,
    readonly model: string,
    readonly dimensions: number,
    private readonly timeoutMs = 60_000,
  ) {
    this.client = new GoogleGenAI({ apiKey });
  }

  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.embed(texts, 'RETRIEVAL_DOCUMENT');
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vector] = await this.embed([text], 'RETRIEVAL_QUERY');
    if (!vector)
      throw new ProviderError('Empty embedding response', { provider: this.name, retryable: true });
    return vector;
  }

  private async embed(texts: string[], taskType: string): Promise<number[][]> {
    if (texts.length === 0) return [];
    try {
      const response = await this.client.models.embedContent({
        model: this.model,
        contents: texts,
        config: {
          taskType,
          outputDimensionality: this.dimensions,
          abortSignal: AbortSignal.timeout(this.timeoutMs),
        },
      });
      const vectors = (response.embeddings ?? []).map((e) => e.values ?? []);
      if (vectors.length !== texts.length || vectors.some((v) => v.length !== this.dimensions)) {
        throw new ProviderError('Embedding response does not match the request', {
          provider: this.name,
          retryable: true,
        });
      }
      return vectors.map(l2Normalize);
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (err instanceof ApiError) {
        throw new ProviderError(`Embedding request failed (${err.status})`, {
          provider: this.name,
          retryable: RETRYABLE.has(err.status),
          status: err.status,
          cause: err,
        });
      }
      // Timeouts and network failures.
      throw new ProviderError('Embedding request failed', {
        provider: this.name,
        retryable: true,
        cause: err,
      });
    }
  }
}
