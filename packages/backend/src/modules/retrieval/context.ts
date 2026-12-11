import { countTokens } from '../ingestion/chunker.js';
import type { Scored } from './types.js';

/** One numbered source block handed to the LLM and cited as `[n]`. */
export interface ContextBlock {
  /** 1-based, in relevance order: [1] is the strongest evidence. */
  n: number;
  chunkIds: string[];
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNo: number;
  sectionPath: string;
  pageStart: number | null;
  pageEnd: number | null;
  text: string;
  tokenCount: number;
}

export interface AssembledContext {
  blocks: ContextBlock[];
  tokenCount: number;
  /** Ranked chunks left out because of the token or chunk budget. */
  omitted: number;
}

/** Tokens a block's `<document …>` wrapper costs beyond its text (tags and attributes). */
const WRAPPER_TOKENS = 24;

/**
 * Builds the LLM context from reranked, de-duplicated chunks:
 *
 * 1. Greedy fill in relevance order under the token budget and chunk cap. A chunk that does
 *    not fit is skipped, not truncated (a cut table or clause misleads), and smaller chunks
 *    further down may still fill the remaining space.
 * 2. Chunks that are neighbours in the same version and section are merged into one block,
 *    with the overlap the chunker repeated at the start of the second removed, so a passage
 *    split across two chunks reads as one and costs its tokens once.
 * 3. Blocks are numbered by their best chunk's rank, so the strongest evidence comes first
 *    (models weigh early context more) and citation numbers are stable for one result.
 */
export function assembleContext(
  ranked: Scored[],
  budget: { maxTokens: number; maxChunks: number },
): AssembledContext {
  const chosen: { c: Scored; rank: number }[] = [];
  let used = 0;
  ranked.forEach((c, rank) => {
    if (chosen.length >= budget.maxChunks) return;
    const cost = c.tokenCount + WRAPPER_TOKENS + countTokens(`${c.documentTitle} ${c.sectionPath}`);
    if (used + cost > budget.maxTokens) return;
    chosen.push({ c, rank });
    used += cost;
  });

  // Merge runs of consecutive ordinals within one version and section (tables excluded:
  // each row group repeats its header and reads best as its own block).
  const byPosition = [...chosen].sort(
    (a, b) =>
      (a.c.versionId < b.c.versionId ? -1 : a.c.versionId > b.c.versionId ? 1 : 0) ||
      a.c.ordinal - b.c.ordinal,
  );
  const groups: { items: typeof chosen; rank: number }[] = [];
  for (const item of byPosition) {
    const group = groups.at(-1);
    const prev = group?.items.at(-1)?.c;
    if (
      group &&
      prev &&
      prev.versionId === item.c.versionId &&
      prev.ordinal + 1 === item.c.ordinal &&
      prev.sectionPath === item.c.sectionPath &&
      prev.kind !== 'table' &&
      item.c.kind !== 'table'
    ) {
      group.items.push(item);
      group.rank = Math.min(group.rank, item.rank);
    } else {
      groups.push({ items: [item], rank: item.rank });
    }
  }

  const blocks = groups
    .sort((a, b) => a.rank - b.rank)
    .map((group, i): ContextBlock => {
      const first = group.items[0]!.c;
      const text = group.items
        .map(({ c }, j) => (j === 0 ? c.text : stripOverlap(group.items[j - 1]!.c.text, c.text)))
        .join('\n\n');
      const pages = group.items
        .flatMap(({ c }) => [c.pageStart, c.pageEnd])
        .filter((p): p is number => p != null);
      return {
        n: i + 1,
        chunkIds: group.items.map(({ c }) => c.id),
        documentId: first.documentId,
        documentTitle: first.documentTitle,
        versionId: first.versionId,
        versionNo: first.versionNo,
        sectionPath: first.sectionPath,
        pageStart: pages.length ? Math.min(...pages) : null,
        pageEnd: pages.length ? Math.max(...pages) : null,
        text,
        tokenCount: group.items.length === 1 ? first.tokenCount : countTokens(text),
      };
    });

  return {
    blocks,
    tokenCount: blocks.reduce((sum, b) => sum + b.tokenCount, 0),
    omitted: ranked.length - chosen.length,
  };
}

/**
 * The chunker starts a chunk with the last sentences of the previous one as its own first
 * paragraph. When that paragraph is already in the previous chunk, it is dropped.
 */
function stripOverlap(previous: string, next: string): string {
  const cut = next.indexOf('\n\n');
  if (cut <= 0) return next;
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
  const head = squash(next.slice(0, cut));
  return head && squash(previous).includes(head) ? next.slice(cut + 2) : next;
}
