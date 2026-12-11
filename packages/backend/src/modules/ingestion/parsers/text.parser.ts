import { joinWrappedLines, normalizeInline } from '../text-normalize.js';
import type { Block, DocumentParser } from '../parsed-document.js';
import { ParseError } from '../parsed-document.js';

/**
 * Decodes text files: BOMs (UTF-8, UTF-16 LE/BE), then strict UTF-8, then windows-1252 (the
 * usual encoding of legacy "ANSI" exports). Shared by the TXT, Markdown and CSV parsers.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const BULLET = /^\s*(?:[-*•◦▪‣–]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)])\s+/;
const NUMBERED_HEADING = /^(?:\d{1,2}(?:\.\d{1,2}){0,3}\.?|[IVXLC]{1,5}\.)\s+\S/;

function isAllCapsHeading(line: string): boolean {
  const letters = line.replace(/[^A-Za-z]/g, '');
  return (
    letters.length >= 3 &&
    line.length <= 80 &&
    letters === letters.toUpperCase() &&
    !/[.:;,]$/.test(line)
  );
}

/**
 * Plain text has no markup, so structure is inferred conservatively:
 * - paragraphs are separated by blank lines; wrapped lines inside a paragraph are re-flowed;
 * - a short line underlined with `===` / `---` is a heading (level 1 / 2);
 * - a short standalone line that is numbered ("2.1 Scope") or ALL CAPS is a heading;
 * - consecutive bullet / numbered lines form a list.
 */
export const parseText: DocumentParser = async ({ bytes }) => {
  const text = decodeText(bytes).replace(/\r\n?/g, '\n');
  if (!text.trim()) throw new ParseError('EMPTY', 'The file is empty.');

  const lines = text.split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  let paraLine = 0;
  let list: { ordered: boolean; items: string[]; line: number } | null = null;

  const flushPara = () => {
    if (para.length) {
      const joined = joinWrappedLines(para);
      if (joined) blocks.push({ kind: 'paragraph', text: joined, loc: { line: paraLine } });
    }
    para = [];
  };
  const flushList = () => {
    if (list && list.items.length) {
      blocks.push({
        kind: 'list',
        ordered: list.ordered,
        items: list.items,
        loc: { line: list.line },
      });
    }
    list = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    const line = normalizeInline(raw);
    const next = normalizeInline(lines[i + 1] ?? '');
    const prevBlank = i === 0 || !normalizeInline(lines[i - 1] ?? '');
    const lineNo = i + 1;

    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    // Setext headings: "Title" followed by ===== or -----.
    if (line.length <= 120 && /^(=+|-+)$/.test(next) && next.length >= 3 && para.length === 0) {
      flushList();
      blocks.push({
        kind: 'heading',
        level: next.startsWith('=') ? 1 : 2,
        text: line,
        loc: { line: lineNo },
      });
      i++;
      continue;
    }
    const standalone = prevBlank && (!next || i + 1 >= lines.length);
    if (
      para.length === 0 &&
      line.length <= 80 &&
      !/[.;,]$/.test(line) &&
      (prevBlank || !next) &&
      (isAllCapsHeading(line) ||
        (NUMBERED_HEADING.test(line) && (standalone || !next || prevBlank)))
    ) {
      flushList();
      const depth = /^\d/.test(line)
        ? (line
            .match(/^[\d.]+/)?.[0]
            .replace(/\.$/, '')
            .split('.').length ?? 1)
        : 1;
      blocks.push({
        kind: 'heading',
        level: Math.min(depth + 1, 6),
        text: line,
        loc: { line: lineNo },
      });
      continue;
    }
    if (BULLET.test(raw)) {
      flushPara();
      const ordered = /^\s*\(?[\da-zA-Z]{1,3}[.)]\s/.test(raw);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [], line: lineNo };
      }
      list.items.push(line.replace(BULLET, ''));
      continue;
    }
    if (list && /^\s{2,}\S/.test(raw)) {
      // Indented continuation of the previous list item.
      const last = list.items.length - 1;
      list.items[last] = `${list.items[last]} ${line}`;
      continue;
    }
    flushList();
    if (para.length === 0) paraLine = lineNo;
    para.push(raw);
  }
  flushPara();
  flushList();

  // The title is a heading that opens the file, else the first top-level heading.
  const firstHeading =
    blocks[0]?.kind === 'heading'
      ? blocks[0]
      : blocks.find((b) => b.kind === 'heading' && b.level === 1);
  return {
    format: 'txt',
    title: firstHeading && firstHeading.kind === 'heading' ? firstHeading.text : undefined,
    blocks,
    warnings: [],
    parser: 'txt@1',
  };
};
