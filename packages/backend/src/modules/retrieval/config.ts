/**
 * Ranking constants for the query path, in one place so they can be tuned against the
 * evaluation set. Sizes and thresholds that operators change live in `config/env.ts`.
 */
export const RANKING = {
  /** Reciprocal Rank Fusion: score = Σ weight / (k + rank). */
  rrfK: 60,
  rrfWeights: { vector: 1.0, keyword: 0.9 },
  /** How many fused candidates go to the reranker. */
  rerankPool: 30,
  /**
   * Reranking is RRF too: the pool is ranked separately by each signal and the rankings are
   * fused as Σ weight / (k + rank). Weights say how much each ranking is trusted.
   */
  rerankK: 60,
  rerankWeights: {
    /** Exact cosine similarity (every candidate, keyword-only hits included). */
    similarity: 1.0,
    /** Postgres `ts_rank`. */
    keyword: 0.7,
    /** Share of query terms in the prefix + text. */
    coverage: 0.6,
    /** Share of numbers, codes and quoted phrases matched verbatim. */
    exact: 0.5,
    /** Share of query terms in the section path or document title. */
    section: 0.3,
  },
  /** Maximal Marginal Relevance: relevance vs. novelty. */
  mmrLambda: 0.75,
  /** Word-trigram Jaccard above which two chunks are near-duplicates (the lower one is dropped). */
  duplicateJaccard: 0.8,
  /** Keyword-only evidence that counts as "covered" when similarity is low. */
  keywordSufficientCoverage: 0.6,
} as const;
