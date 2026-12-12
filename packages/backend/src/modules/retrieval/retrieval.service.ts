import type { Redis } from 'ioredis';
import type { DataSource } from 'typeorm';
import { env } from '../../config/env.js';
import { ValidationError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { EmbeddingProvider } from '../../providers/embedding/types.js';
import type { LlmMessage } from '../../providers/llm/types.js';
import { ANSWER_PROMPT_VERSION, buildAnswerMessages } from '../chat/prompts.js';
import { RANKING } from './config.js';
import { assembleContext, type ContextBlock } from './context.js';
import { fuse } from './fusion.js';
import { analyzeQuery } from './query.js';
import { embedQuery } from './query-embedding.js';
import { diversify, RrfReranker, type Reranker } from './rerank.js';
import { positional, pickReadingOrder } from './reading-order.js';
import {
  currentChunksById,
  documentOutline,
  keywordSearch,
  similarityFor,
  vectorSearch,
  type SearchScope,
} from './search.js';
import type { Scored, Signals } from './types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RetrievalRequest {
  userId: string;
  query: string;
  /** Limit the search to these documents of the user; omitted means all of them. */
  documentIds?: string[];
  /** How many ranked results to return (the context has its own budget). */
  topK?: number;
  /** Also return the LLM messages built from the context. */
  includePrompt?: boolean;
}

export interface RetrievedChunkDto {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNo: number;
  ordinal: number;
  kind: string;
  sectionPath: string;
  pageStart: number | null;
  pageEnd: number | null;
  text: string;
  tokenCount: number;
  score: number;
  signals: Omit<Signals, 'score'>;
}

export interface RetrievalResult {
  /** Whether the evidence is strong enough to answer; when false, the caller abstains. */
  sufficient: boolean;
  bestSimilarity: number | null;
  /** True when the query could not be embedded and only keyword search ran. */
  degraded: boolean;
  results: RetrievedChunkDto[];
  context: { blocks: ContextBlock[]; tokenCount: number; omitted: number };
  prompt?: { version: string; messages: LlmMessage[] };
  stats: {
    vectorHits: number;
    keywordHits: number;
    fusedCandidates: number;
    duplicatesRemoved: number;
    embeddingCached: boolean;
    reranker: string;
  };
  timingsMs: Record<string, number>;
}

export interface RetrievalDeps {
  dataSource: DataSource;
  /** Resolved on first use, so the API boots without an embedding key (keyword-only then). */
  embedder: () => EmbeddingProvider;
  redis: () => Redis;
  reranker?: Reranker;
}

const round = (ms: number) => Math.round(ms * 10) / 10;

/**
 * The query path: analyse → (keyword search ‖ embed query) → (vector search ‖ similarity of
 * keyword-only hits) → fuse → rerank → diversify → assemble context. Stages that do not
 * depend on each other run concurrently, so the latency is roughly
 * max(keyword search, embedding + vector search) plus a few milliseconds of CPU, not the sum.
 */
export function createRetrievalService(deps: RetrievalDeps) {
  const reranker = deps.reranker ?? new RrfReranker();

  return {
    async search(request: RetrievalRequest): Promise<RetrievalResult> {
      const started = performance.now();
      const timings: Record<string, number> = {};
      const since = (from: number) => round(performance.now() - from);

      const documentIds = request.documentIds?.length ? [...new Set(request.documentIds)] : null;
      if (documentIds?.some((id) => !UUID.test(id))) {
        throw new ValidationError('Request validation failed', [
          { path: 'documentIds', message: 'Each id must be a UUID' },
        ]);
      }
      const scope: SearchScope = { userId: request.userId, documentIds };
      const query = analyzeQuery(request.query);
      if (!query.text) {
        throw new ValidationError('Request validation failed', [
          { path: 'query', message: 'The question is empty' },
        ]);
      }
      const limit = env.RETRIEVAL_CANDIDATES;

      // Stage 1, in parallel: keyword search needs only the text; the embedding call runs
      // alongside it. An embedding failure (provider down, timeout, no key) degrades to
      // keyword-only search instead of failing the question.
      const keywordP = (async () => {
        const t = performance.now();
        const hits = await keywordSearch(deps.dataSource, scope, query.text, limit);
        timings.keywordSearch = since(t);
        return hits;
      })();
      const embeddingP = (async () => {
        const t = performance.now();
        try {
          const result = await embedQuery({
            redis: deps.redis,
            embedder: deps.embedder(),
            userId: request.userId,
            text: query.text,
            timeoutMs: env.QUERY_EMBEDDING_TIMEOUT_MS,
            cacheSeconds: env.QUERY_EMBEDDING_CACHE_SECONDS,
          });
          timings.embedQuery = since(t);
          return result;
        } catch (err) {
          timings.embedQuery = since(t);
          logger.warn(
            { err: err instanceof Error ? err.message : 'unknown' },
            'query embedding failed; keyword-only retrieval',
          );
          return null;
        }
      })();

      // Stage 2, in parallel once the vector exists: the ANN search, and exact similarity
      // for keyword hits (primary-key lookups) so every candidate carries the same semantic
      // signal into reranking. Neither waits for the other.
      const vectorP = embeddingP.then(async (embedding) => {
        if (!embedding) return [];
        const t = performance.now();
        const hits = await vectorSearch(
          deps.dataSource,
          scope,
          embedding.vector,
          limit,
          env.RETRIEVAL_EF_SEARCH,
        );
        timings.vectorSearch = since(t);
        return hits;
      });
      const keywordSimilarityP = Promise.all([keywordP, embeddingP]).then(
        async ([keyword, embedding]) => {
          if (!embedding || keyword.length === 0) return new Map<string, number>();
          const t = performance.now();
          const ids = keyword.map((k) => k.candidate.id);
          const map = await similarityFor(deps.dataSource, request.userId, ids, embedding.vector);
          timings.keywordSimilarity = since(t);
          return map;
        },
      );

      const [keyword, embedding, vector, keywordSimilarity] = await Promise.all([
        keywordP,
        embeddingP,
        vectorP,
        keywordSimilarityP,
      ]);

      // Stage 3: fusion, reranking and diversity (CPU, a few ms for a pool of ~30).
      const t3 = performance.now();
      const fused = fuse(vector, keyword);
      for (const c of fused) {
        if (c.signals.similarity == null)
          c.signals.similarity = keywordSimilarity.get(c.id) ?? null;
      }
      const pool = fused.slice(0, RANKING.rerankPool);
      const reranked = await reranker.rerank(query, pool, embedding !== null);
      const topK = request.topK ?? env.RETRIEVAL_MAX_CHUNKS;
      const { kept, duplicates } = diversify(reranked, Math.max(topK, env.RETRIEVAL_MAX_CHUNKS));
      timings.rank = since(t3);

      // Stage 4: context assembly under the token budget.
      const t4 = performance.now();
      const context = assembleContext(kept, {
        maxTokens: env.RETRIEVAL_CONTEXT_TOKENS,
        maxChunks: env.RETRIEVAL_MAX_CHUNKS,
      });
      timings.context = since(t4);

      const similarities = kept
        .map((c) => c.signals.similarity)
        .filter((s): s is number => s != null);
      const bestSimilarity = similarities.length ? Math.max(...similarities) : null;
      const bestCoverage = Math.max(0, ...kept.map((c) => c.signals.coverage));
      // Grounded or silent (PRD rule 1): answer only on strong semantic evidence, or, when the
      // vector is unavailable or blurs an exact lookup, on chunks that cover most query terms.
      const sufficient =
        context.blocks.length > 0 &&
        ((bestSimilarity != null && bestSimilarity >= env.RETRIEVAL_MIN_SIMILARITY) ||
          bestCoverage >= RANKING.keywordSufficientCoverage);

      timings.total = since(started);
      logger.info(
        {
          retrieval: {
            vectorHits: vector.length,
            keywordHits: keyword.length,
            fused: fused.length,
            kept: kept.length,
            blocks: context.blocks.length,
            contextTokens: context.tokenCount,
            sufficient,
            degraded: embedding === null,
            embeddingCached: embedding?.cached ?? false,
            timingsMs: timings,
          },
        },
        'retrieval',
      );

      return {
        sufficient,
        bestSimilarity,
        degraded: embedding === null,
        results: kept.slice(0, topK).map(toDto),
        context,
        prompt:
          request.includePrompt && sufficient
            ? {
                version: ANSWER_PROMPT_VERSION,
                messages: buildAnswerMessages({ question: query.text, sources: context.blocks }),
              }
            : undefined,
        stats: {
          vectorHits: vector.length,
          keywordHits: keyword.length,
          fusedCandidates: fused.length,
          duplicatesRemoved: duplicates,
          embeddingCached: embedding?.cached ?? false,
          reranker: reranker.name,
        },
        timingsMs: timings,
      };
    },

    /**
     * Context for a whole-document question ("summarize this document"): the documents'
     * current chunks in reading order instead of the chunks most similar to the query, which
     * for such a question are weak and arbitrary. The budget is shared equally between the
     * documents; see `pickReadingOrder` for what is kept when a document does not fit.
     */
    async readingOrder(request: {
      userId: string;
      documentIds: string[];
      maxTokens: number;
    }): Promise<RetrievalResult> {
      const started = performance.now();
      const documentIds = [...new Set(request.documentIds)];
      if (documentIds.some((id) => !UUID.test(id))) {
        throw new ValidationError('Request validation failed', [
          { path: 'documentIds', message: 'Must be document ids' },
        ]);
      }
      const share = Math.floor(request.maxTokens / Math.max(1, documentIds.length));
      const outlines = await Promise.all(
        documentIds.map((id) => documentOutline(deps.dataSource, request.userId, id)),
      );
      const chosen = outlines.flatMap((outline) => pickReadingOrder(outline, share));
      const chunks = await currentChunksById(deps.dataSource, request.userId, documentIds, chosen);
      const ordered = chunks.map((c, i) => positional(c, i, chunks.length));
      const context = assembleContext(ordered, {
        maxTokens: request.maxTokens,
        maxChunks: Math.max(1, ordered.length),
      });
      const timings = { total: round(performance.now() - started) };
      logger.info(
        {
          retrieval: {
            mode: 'reading-order',
            documents: documentIds.length,
            chunks: outlines.reduce((sum, o) => sum + o.length, 0),
            kept: ordered.length,
            blocks: context.blocks.length,
            contextTokens: context.tokenCount,
            timingsMs: timings,
          },
        },
        'retrieval',
      );
      return {
        sufficient: context.blocks.length > 0,
        bestSimilarity: null,
        degraded: false,
        results: ordered.map(toDto),
        context,
        stats: {
          vectorHits: 0,
          keywordHits: 0,
          fusedCandidates: 0,
          duplicatesRemoved: 0,
          embeddingCached: false,
          reranker: 'reading-order',
        },
        timingsMs: timings,
      };
    },
  };
}

export type RetrievalService = ReturnType<typeof createRetrievalService>;

function toDto(c: Scored): RetrievedChunkDto {
  const { score, ...signals } = c.signals;
  return {
    chunkId: c.id,
    documentId: c.documentId,
    documentTitle: c.documentTitle,
    versionId: c.versionId,
    versionNo: c.versionNo,
    ordinal: c.ordinal,
    kind: c.kind,
    sectionPath: c.sectionPath,
    pageStart: c.pageStart,
    pageEnd: c.pageEnd,
    text: c.text,
    tokenCount: c.tokenCount,
    score: Math.round(score * 1000) / 1000,
    signals,
  };
}
