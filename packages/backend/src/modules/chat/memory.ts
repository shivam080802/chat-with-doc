import { countTokens } from '../ingestion/chunker.js';
import type { Message } from './message.entity.js';
import type { HistoryTurn } from './prompts.js';

/**
 * Conversation memory without resending the whole conversation:
 *
 * - The latest finished turns, newest first, up to a token budget and a turn cap. Long
 *   answers are trimmed (the start of an answer carries its conclusion).
 * - Older turns are folded into a rolling summary by the fast model, after the answer has
 *   been sent, so summarising never adds latency.
 * - Interrupted answers are left out: half an answer is worse context than none.
 */

export const MEMORY = {
  maxTurns: 6,
  questionTokens: 200,
  answerTokens: 400,
  /** Turns given to the rewriter (it only needs the recent thread). */
  rewriteTurns: 3,
  rewriteAnswerTokens: 150,
  /** Fold older turns once at least this many are outside the window. */
  summarizeBatch: 2,
} as const;

export interface Turn extends HistoryTurn {
  /** When the question was asked and the answer finished. */
  askedAt: Date;
  answeredAt: Date;
}

/** Pairs each question with the answer right after it; only finished answers count. */
export function pairTurns(messages: Message[]): Turn[] {
  const turns: Turn[] = [];
  for (let i = 0; i + 1 < messages.length; i++) {
    const q = messages[i]!;
    const a = messages[i + 1]!;
    if (q.role === 'user' && a.role === 'assistant' && a.status !== 'interrupted') {
      turns.push({
        question: q.content,
        answer: a.content,
        askedAt: q.createdAt,
        answeredAt: a.createdAt,
      });
      i++;
    }
  }
  return turns;
}

/** Cuts text to roughly `max` tokens at a word boundary. */
export function trimTokens(text: string, max: number): string {
  if (countTokens(text) <= max) return text;
  const approx = text.slice(0, max * 4);
  const cut = approx.lastIndexOf(' ');
  return `${(cut > approx.length / 2 ? approx.slice(0, cut) : approx).trimEnd()} …`;
}

export interface HistoryWindow {
  turns: HistoryTurn[];
  /** The oldest turn in the window; earlier turns are summary material. */
  oldestAskedAt: Date | null;
  tokens: number;
}

/** The newest finished turns that fit the budget, oldest first, skipping summarised ones. */
export function historyWindow(
  turns: Turn[],
  budget: number,
  summarizedUntil: Date | null,
): HistoryWindow {
  const picked: HistoryTurn[] = [];
  let tokens = 0;
  let oldest: Date | null = null;
  for (let i = turns.length - 1; i >= 0 && picked.length < MEMORY.maxTurns; i--) {
    const t = turns[i]!;
    if (summarizedUntil && t.askedAt <= summarizedUntil) break;
    const turn = {
      question: trimTokens(t.question, MEMORY.questionTokens),
      answer: trimTokens(t.answer, MEMORY.answerTokens),
    };
    const cost = countTokens(turn.question) + countTokens(turn.answer) + 8;
    if (tokens + cost > budget) break;
    picked.unshift(turn);
    tokens += cost;
    oldest = t.askedAt;
  }
  return { turns: picked, oldestAskedAt: oldest, tokens };
}

/** The recent thread, shortened further, for rewriting a follow-up. */
export function rewriteContext(turns: Turn[]): HistoryTurn[] {
  return turns.slice(-MEMORY.rewriteTurns).map((t) => ({
    question: trimTokens(t.question, MEMORY.questionTokens),
    answer: trimTokens(t.answer, MEMORY.rewriteAnswerTokens),
  }));
}

const REFERRING =
  /\b(it|its|it's|they|them|their|theirs|this|that|these|those|he|him|his|she|her|there|above|previous|earlier|same|former|latter|also|else|another|other|again|instead|then|more|one|ones)\b/i;
const CONTINUING = /^(and|but|or|so|also|what about|how about|why|why not|what if|then|ok|okay)\b/i;

/**
 * Whether a question probably depends on the conversation. Only those are rewritten, which
 * saves a model call (and its latency) for the many questions that stand on their own.
 * Erring towards rewriting is safe: the rewriter returns standalone questions unchanged.
 */
export function needsRewrite(question: string, hasHistory: boolean): boolean {
  if (!hasHistory) return false;
  const words = question.trim().split(/\s+/);
  return words.length <= 6 || CONTINUING.test(question.trim()) || REFERRING.test(question);
}

/** Cleans the rewriter's output; null when it is unusable. */
export function cleanRewrite(text: string, original: string): string | null {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean)
    ?.replace(/^(standalone question|question|rewritten)\s*:\s*/i, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
  if (!line || line.length > Math.max(500, original.length * 4)) return null;
  return line;
}
