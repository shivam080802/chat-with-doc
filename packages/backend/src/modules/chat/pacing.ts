import { setTimeout as sleep } from 'node:timers/promises';

/** At most this many deltas per model chunk; longer chunks are sent in bigger pieces. */
const MAX_PIECES = 30;
/** Pause between pieces of one chunk: at most MAX_PIECES × PIECE_DELAY_MS (~0.4 s) per chunk. */
const PIECE_DELAY_MS = 12;

/**
 * Sends one model chunk as several word-sized deltas a few milliseconds apart. Gemini streams
 * in large chunks (a short answer often arrives in one), which reads as no streaming at all.
 * The model keeps generating while a chunk is paced, so the added delay is mostly the last
 * chunk's. Stops quietly when `signal` aborts; the caller already holds the full text.
 */
export async function sendPaced(
  text: string,
  send: (piece: string) => void,
  signal: AbortSignal,
): Promise<void> {
  // Words with their following whitespace, so the pieces join back to the exact text.
  const words = text.match(/\S+\s*|\s+/g) ?? [];
  const perPiece = Math.max(1, Math.ceil(words.length / MAX_PIECES));
  for (let i = 0; i < words.length; i += perPiece) {
    if (signal.aborted) return;
    if (i > 0) {
      try {
        await sleep(PIECE_DELAY_MS, undefined, { signal });
      } catch {
        return;
      }
    }
    send(words.slice(i, i + perPiece).join(''));
  }
}
