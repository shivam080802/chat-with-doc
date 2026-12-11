import { RANKING } from './config.js';
import { cmpId } from './fusion.js';
import { stem, words, type AnalyzedQuery } from './query.js';
import type { Scored } from './types.js';

/**
 * Second-stage reranking. The interface is async so a model-based reranker (a cross-encoder
 * service or a hosted rerank API) can replace the local one through the same call.
 */
export interface Reranker {
  readonly name: string;
  /** Returns the candidates scored (`signals.score`, 0..1) and sorted best first. */
  rerank(query: AnalyzedQuery, candidates: Scored[], hasEmbedding: boolean): Promise<Scored[]>;
}

const termSet = (text: string) => new Set(words(text).map(stem));

const share = (terms: string[], set: Set<string>) =>
  terms.length ? terms.filter((t) => set.has(t)).length / terms.length : 0;

type Feature = keyof typeof RANKING.rerankWeights;

/**
 * Ranks of the candidates by one signal, best first. Equal values share a rank (so ties are
 * not decided by accident), and candidates without the signal (value ≤ 0 or missing) are not
 * ranked: they get nothing from this list, as in first-stage RRF.
 */
function ranksBy(candidates: Scored[], value: (c: Scored) => number | null): Map<string, number> {
  const present = candidates
    .map((c) => ({ id: c.id, v: value(c) }))
    .filter((x): x is { id: string; v: number } => x.v != null && x.v > 0)
    .sort((a, b) => b.v - a.v);
  const ranks = new Map<string, number>();
  present.forEach((x, i) => {
    const prev = present[i - 1];
    ranks.set(x.id, prev && prev.v === x.v ? ranks.get(prev.id)! : i + 1);
  });
  return ranks;
}

/**
 * RRF reranker: no network call, well under a millisecond for the pool. The first stage fused
 * only two lists, and each knew one thing (the ANN rank had no keyword evidence, the keyword
 * list had no semantic evidence). Here every candidate is ranked again by each relevance
 * signal, now measured for all of them: exact cosine similarity (keyword-only hits included),
 * `ts_rank`, the share of query terms it covers, verbatim matches of numbers, codes and
 * quoted phrases, and whether its section or document title names the topic. The rankings
 * are fused with weighted Reciprocal Rank Fusion, so signals on different scales never need
 * calibrating, and a chunk that is good on several signals beats one that is best on one.
 * Signals that do not apply to the query (no embedding, no content terms, no exact tokens)
 * are left out. `signals.score` is the fused value scaled to 0..1 (1 = first on every signal).
 */
export class RrfReranker implements Reranker {
  readonly name = 'rrf@1';

  async rerank(query: AnalyzedQuery, candidates: Scored[], hasEmbedding: boolean) {
    const { rerankK: k, rerankWeights: w } = RANKING;

    for (const c of candidates) {
      const s = c.signals;
      const body = `${c.contextPrefix}\n${c.text}`;
      s.coverage = share(query.terms, termSet(body));
      s.section = share(query.terms, termSet(`${c.documentTitle} ${c.sectionPath}`));
      if (query.exact.length) {
        const lower = body.toLowerCase().replace(/\s+/g, ' ');
        const plain = new Set(words(body));
        const hits = query.exact.filter((e) =>
          e.includes(' ') ? lower.includes(e) : plain.has(e),
        );
        s.exact = hits.length / query.exact.length;
      }
    }

    const lists: Record<Feature, Map<string, number> | null> = {
      similarity: hasEmbedding ? ranksBy(candidates, (c) => c.signals.similarity) : null,
      keyword: ranksBy(candidates, (c) => c.signals.keywordRank),
      coverage: query.terms.length ? ranksBy(candidates, (c) => c.signals.coverage) : null,
      exact: query.exact.length ? ranksBy(candidates, (c) => c.signals.exact) : null,
      section: query.terms.length ? ranksBy(candidates, (c) => c.signals.section) : null,
    };
    const features = (Object.keys(w) as Feature[]).filter((f) => lists[f]?.size);
    const best = features.reduce((sum, f) => sum + w[f] / (k + 1), 0);

    for (const c of candidates) {
      let score = 0;
      for (const f of features) {
        const rank = lists[f]!.get(c.id);
        if (rank) score += w[f] / (k + rank);
      }
      c.signals.score = best > 0 ? score / best : 0;
    }
    // Ties (rare) keep the first-stage fusion order.
    return [...candidates].sort(
      (a, b) =>
        b.signals.score - a.signals.score || b.signals.fused - a.signals.fused || cmpId(a, b),
    );
  }
}

/** Word trigrams (unigrams for very short texts), the unit of near-duplicate detection. */
function shingles(text: string): Set<string> {
  const w = words(text);
  if (w.length < 3) return new Set(w);
  const out = new Set<string>();
  for (let i = 0; i + 2 < w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const x of small) if (large.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Maximal Marginal Relevance over reranked candidates: each pick maximises
 * `λ·score − (1−λ)·max overlap with what is already picked`, so the context covers more of
 * the answer instead of five near-identical passages (the same clause in two documents, a
 * repeated boilerplate paragraph). Exact and near duplicates are dropped outright.
 */
export function diversify(ranked: Scored[], limit: number): { kept: Scored[]; duplicates: number } {
  const { mmrLambda: lambda, duplicateJaccard } = RANKING;
  const pool = ranked.map((c) => ({ c, sh: shingles(c.text) }));
  const picked: typeof pool = [];
  const hashes = new Set<string>();
  let duplicates = 0;

  while (pool.length && picked.length < limit) {
    let best = -1;
    let bestValue = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const item = pool[i]!;
      let overlap = 0;
      for (const p of picked) overlap = Math.max(overlap, jaccard(item.sh, p.sh));
      if (hashes.has(item.c.contentHash) || overlap > duplicateJaccard) {
        pool.splice(i--, 1);
        duplicates++;
        continue;
      }
      const value = lambda * item.c.signals.score - (1 - lambda) * overlap;
      if (value > bestValue) {
        bestValue = value;
        best = i;
      }
    }
    if (best < 0) break;
    const [item] = pool.splice(best, 1);
    picked.push(item!);
    hashes.add(item!.c.contentHash);
  }
  return { kept: picked.map((p) => p.c), duplicates };
}
