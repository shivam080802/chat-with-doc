import type { ContextBlock } from '../retrieval/context.js';
import type { StoredCitation } from './message.entity.js';
import { NOT_FOUND_ANSWER } from './prompts.js';

export interface ProcessedAnswer {
  content: string;
  citations: StoredCitation[];
  grounded: boolean;
  /** The model said the documents do not contain the answer, or cited nothing valid. */
  abstained: boolean;
}

const MAX_RANGE = 20;

/** `[1, 2]`, `[1-3]`, `[1–3]` and `【1】` become `[1][2]…`, so one pattern handles the rest. */
function normaliseMarkers(text: string): string {
  return text
    .replace(/【(\d+)】/g, '[$1]')
    .replace(/\[(\d+(?:\s*(?:,|-|–)\s*\d+)+)\]/g, (_, inner: string) => {
      const ns: number[] = [];
      for (const part of inner.split(/\s*,\s*/)) {
        const [a, b] = part.split(/\s*[-–]\s*/).map(Number);
        if (b === undefined || Number.isNaN(b)) ns.push(a!);
        else for (let n = a!; n <= b && n - a! < MAX_RANGE; n++) ns.push(n);
      }
      return ns.map((n) => `[${n}]`).join('');
    });
}

const plain = (text: string) => text.replace(/[’‘]/g, "'").trim().toLowerCase();

/**
 * Validates an answer's citations against the blocks it was given (PRD rule 1): markers for
 * numbers that were not in the context are removed, the remaining ones become citation ids,
 * and an answer with no valid citation is replaced by the "not found" answer instead of being
 * shown as a confident reply.
 */
export function processAnswer(raw: string, blocks: ContextBlock[]): ProcessedAnswer {
  const byN = new Map(blocks.map((b) => [b.n, b]));
  const cited: number[] = [];
  const content = normaliseMarkers(raw)
    .replace(/\[(\d+)\]/g, (marker, digits: string) => {
      const n = Number(digits);
      if (!byN.has(n)) return '';
      if (!cited.includes(n)) cited.push(n);
      return marker;
    })
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  const citations = cited.map((n): StoredCitation => {
    const b = byN.get(n)!;
    return { n, documentId: b.documentId, versionId: b.versionId, chunkIds: b.chunkIds };
  });

  if (plain(content).startsWith(plain(NOT_FOUND_ANSWER))) {
    return { content, citations, grounded: false, abstained: true };
  }
  if (citations.length === 0) {
    return { content: NOT_FOUND_ANSWER, citations: [], grounded: false, abstained: true };
  }
  return { content, citations, grounded: true, abstained: false };
}
