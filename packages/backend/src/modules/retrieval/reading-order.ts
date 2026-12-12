import type { ChunkOutline } from './search.js';
import type { Scored } from './types.js';

/** Rough per-chunk cost of its `<document …>` wrapper, title and section in the prompt. */
const CHUNK_OVERHEAD_TOKENS = 30;

/**
 * Which chunks of one document to show the model, in reading order, for a whole-document
 * question ("summarize this document") under a token budget:
 *
 * 1. The whole document when it fits.
 * 2. Otherwise the first chunk of every section, which keeps the outline and each section's
 *    opening (where documents usually state what a section is about).
 * 3. If even that is too long, every k-th section head, so the sample still spans the whole
 *    document instead of stopping at its beginning.
 *
 * Within the chosen set, a chunk that does not fit the remaining budget is skipped.
 */
export function pickReadingOrder(outline: ChunkOutline[], budget: number): string[] {
  const cost = (c: ChunkOutline) => c.tokenCount + CHUNK_OVERHEAD_TOKENS;
  const total = (list: ChunkOutline[]) => list.reduce((sum, c) => sum + cost(c), 0);
  if (total(outline) <= budget) return outline.map((c) => c.id);

  const seen = new Set<string>();
  const heads: ChunkOutline[] = [];
  for (const c of outline) {
    if (seen.has(c.sectionPath)) continue;
    seen.add(c.sectionPath);
    heads.push(c);
  }
  const step = Math.max(1, Math.ceil(total(heads) / budget));
  const sample = heads.filter((_, i) => i % step === 0);

  const picked: string[] = [];
  let used = 0;
  for (const c of sample) {
    if (used + cost(c) > budget) continue;
    picked.push(c.id);
    used += cost(c);
  }
  return picked;
}

/** Neutral signals for chunks chosen by position, not by relevance to a query. */
export function positional(c: Omit<Scored, 'signals'>, rank: number, of: number): Scored {
  return {
    ...c,
    signals: {
      similarity: null,
      keywordRank: null,
      vectorRankPos: null,
      keywordRankPos: null,
      fused: 0,
      coverage: 0,
      exact: 0,
      section: 0,
      score: of > 1 ? 1 - rank / (of - 1) : 1,
    },
  };
}
