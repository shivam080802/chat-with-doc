import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { withRetry } from '../../lib/retry.js';
import type { EmbeddingProvider } from '../../providers/embedding/types.js';
import { ProviderError } from '../../providers/llm/types.js';
import type { ChunkDraft } from './chunker.js';

export interface EmbeddedChunk extends ChunkDraft {
  contentHash: string;
  embedding: number[];
}

export interface EmbedResult {
  chunks: EmbeddedChunk[];
  /** Vectors taken from the user's existing chunks with the same content hash. */
  reused: number;
  /** Vectors computed by the provider in this run. */
  embedded: number;
}

/** What is embedded: the context prefix (document, section, page) and the chunk text. */
export const embeddingInput = (chunk: Pick<ChunkDraft, 'contextPrefix' | 'text'>) =>
  `${chunk.contextPrefix}\n\n${chunk.text}`;

/** Same model, dimensions and input give the same vector, so the hash keys vector reuse. */
export const contentHash = (
  provider: EmbeddingProvider,
  chunk: Pick<ChunkDraft, 'contextPrefix' | 'text'>,
) =>
  createHash('sha256')
    .update(`${provider.model}|${provider.dimensions}|${embeddingInput(chunk)}`)
    .digest('hex');

/**
 * Embeds chunks in batches, reusing vectors this user already has for identical content
 * (re-uploads and new versions of a document cost almost nothing). The reuse lookup is
 * scoped by `user_id` in the SQL. Rate limits and server errors are retried with backoff.
 */
export async function embedChunks(params: {
  manager: EntityManager;
  userId: string;
  drafts: ChunkDraft[];
  provider: EmbeddingProvider;
  batchSize: number;
}): Promise<EmbedResult> {
  const { manager, userId, drafts, provider, batchSize } = params;
  const hashes = drafts.map((d) => contentHash(provider, d));

  const known = new Map<string, number[]>();
  const unique = [...new Set(hashes)];
  for (let i = 0; i < unique.length; i += 500) {
    const rows = (await manager.query(
      `SELECT DISTINCT ON (content_hash) content_hash, embedding::text AS embedding
         FROM chunks
        WHERE user_id = $1 AND content_hash = ANY($2::text[]) AND embedding IS NOT NULL`,
      [userId, unique.slice(i, i + 500)],
    )) as { content_hash: string; embedding: string }[];
    for (const row of rows) known.set(row.content_hash, JSON.parse(row.embedding) as number[]);
  }

  // Each distinct missing hash is embedded once, even if the document repeats the content.
  const missing = unique.filter((h) => !known.has(h));
  const reused = hashes.filter((h) => known.has(h)).length;
  const inputFor = new Map(hashes.map((h, i) => [h, embeddingInput(drafts[i]!)]));
  let embedded = 0;
  for (let i = 0; i < missing.length; i += batchSize) {
    const batch = missing.slice(i, i + batchSize);
    const vectors = await withRetry(
      () => provider.embedDocuments(batch.map((h) => inputFor.get(h)!)),
      {
        attempts: 6,
        baseDelayMs: 1_000,
        maxDelayMs: 30_000,
        shouldRetry: (err) => err instanceof ProviderError && err.retryable,
      },
    );
    batch.forEach((h, k) => known.set(h, vectors[k]!));
    embedded += batch.length;
  }

  const chunks = drafts.map((d, i) => ({
    ...d,
    contentHash: hashes[i]!,
    embedding: known.get(hashes[i]!)!,
  }));
  return { chunks, reused, embedded };
}
