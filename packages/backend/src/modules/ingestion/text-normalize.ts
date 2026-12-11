/**
 * One normaliser for all parsers so chunk text (and its content hash) does not depend on how a
 * format happened to encode it.
 */

// C0/C1 control characters except tab and newline, plus zero-width and BOM characters.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F​-‍⁠﻿]/g;

/** NFKC folds ligatures (ﬁ → fi), full-width forms and compatibility characters. */
export function normalizeInline(text: string): string {
  return text
    .normalize('NFKC')
    .replace(CONTROL, '')
    .replace(/ /g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .trim();
}

/** Keeps line structure (for code and preformatted text), normalising each line. */
export function normalizeMultiline(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL, '')
    .replace(/ /g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Joins wrapped lines into one paragraph: a word broken with a hyphen at the end of a line is
 * rejoined ("infor-" + "mation"), other line breaks become spaces.
 */
export function joinWrappedLines(lines: string[]): string {
  let out = '';
  for (const raw of lines) {
    const line = normalizeInline(raw);
    if (!line) continue;
    if (!out) {
      out = line;
    } else if (/[a-z]-$/.test(out) && /^[a-z]/.test(line)) {
      out = out.slice(0, -1) + line;
    } else {
      out += ' ' + line;
    }
  }
  return out;
}

/** True when a cell or line is (mostly) a number, amount, percentage or date. */
export function isNumericLike(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return (
    /^[-+(]?[$€£¥]?\s?\d[\d,.\s]*%?\)?[A-Za-z]{0,3}$/.test(t) ||
    /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(t)
  );
}
