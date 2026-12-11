import { RANKING } from './config.js';
import type { Candidate, Scored } from './types.js';

/**
 * Weighted Reciprocal Rank Fusion. Each list contributes `weight / (k + rank)`; a chunk found
 * by both methods sums both. RRF uses ranks only, so the two incomparable scores (cosine and
 * `ts_rank`) never need calibrating against each other. Raw scores are kept as signals for
 * the reranker.
 */
export function fuse(
  vector: { candidate: Candidate; similarity: number }[],
  keyword: { candidate: Candidate; rank: number }[],
): Scored[] {
  const { rrfK, rrfWeights } = RANKING;
  const byId = new Map<string, Scored>();

  const entry = (candidate: Candidate): Scored => {
    let scored = byId.get(candidate.id);
    if (!scored) {
      scored = {
        ...candidate,
        signals: {
          similarity: null,
          keywordRank: null,
          vectorRankPos: null,
          keywordRankPos: null,
          fused: 0,
          coverage: 0,
          exact: 0,
          section: 0,
          score: 0,
        },
      };
      byId.set(candidate.id, scored);
    }
    return scored;
  };

  vector.forEach(({ candidate, similarity }, i) => {
    const s = entry(candidate).signals;
    s.similarity = similarity;
    s.vectorRankPos = i + 1;
    s.fused += rrfWeights.vector / (rrfK + i + 1);
  });
  keyword.forEach(({ candidate, rank }, i) => {
    const s = entry(candidate).signals;
    s.keywordRank = rank;
    s.keywordRankPos = i + 1;
    s.fused += rrfWeights.keyword / (rrfK + i + 1);
  });

  return [...byId.values()].sort((a, b) => b.signals.fused - a.signals.fused || cmpId(a, b));
}

export const cmpId = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
