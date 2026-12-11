import { Tiktoken } from 'js-tiktoken/lite';
import o200kBase from 'js-tiktoken/ranks/o200k_base';
import type { ChunkKind, ChunkLocation } from '../documents/chunk.entity.js';
import type { Block, Loc, ParsedDocument } from './parsed-document.js';
import { columnLabels, renderMarkdown, renderRecord } from './table-render.js';

/**
 * Structure-aware chunking, the same for every file type (it only sees `ParsedDocument`).
 *
 * - Headings keep a section path. A heading of level 1–2 (and every sheet) always starts a new
 *   chunk; a deeper heading does too unless the running chunk is still under the minimum, so
 *   tiny subsections merge with their neighbours instead of becoming fragments.
 * - Paragraphs, lists and code fill a chunk up to the target size and never past the maximum.
 *   Oversized paragraphs split on sentences, lists on items, code on lines. The next chunk of
 *   the same section starts with the last sentences of the previous one (overlap).
 * - Tables are never cut mid-row. A table that fits is one chunk; a larger one becomes row
 *   groups with the header repeated in each. Wide tables and spreadsheets use record form.
 *   A caption or a lead-in sentence ("…shows revenue by region:") goes with its table.
 * - Each chunk gets a context prefix (document, section, page or sheet), embedded and indexed
 *   with the text but stored separately so citations quote the source exactly.
 *
 * Same input, same chunks: vector reuse and version diffing rely on it.
 */
export const CHUNKING = {
  targetTokens: 450,
  maxTokens: 700,
  minTokens: 120,
  overlapTokens: 60,
  /** Tables wider than this use record form. */
  wideTableColumns: 8,
  /** Tables with at most this many rows (and few tokens) stay inline with the prose. */
  inlineTableRows: 2,
  inlineTableTokens: 150,
  /** Size of a row group when a table is split. */
  tableGroupTokens: 600,
  /** Absolute ceiling for any chunk (the embedding model accepts 2,048 tokens). */
  hardMaxTokens: 1500,
} as const;

export interface ChunkDraft {
  ordinal: number;
  kind: ChunkKind;
  sectionPath: string;
  pageStart: number | null;
  pageEnd: number | null;
  location: ChunkLocation;
  text: string;
  contextPrefix: string;
  tokenCount: number;
}

let encoder: Tiktoken | null = null;
/** Token count (o200k_base). Special-token strings in documents are counted as plain text. */
export const countTokens = (text: string): number =>
  (encoder ??= new Tiktoken(o200kBase)).encode(text, [], []).length;

const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
const sentences = (text: string): string[] =>
  [...segmenter.segment(text)].map((s) => s.segment.trim()).filter(Boolean);

/** Splits text at token boundaries into windows of at most `size` tokens (last resort). */
function splitByTokens(text: string, size: number): string[] {
  const enc = (encoder ??= new Tiktoken(o200kBase));
  const ids = enc.encode(text, [], []);
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += size) out.push(enc.decode(ids.slice(i, i + size)).trim());
  return out.filter(Boolean);
}

/** Splits text into pieces of at most `size` tokens on sentence boundaries, then words. */
function splitText(text: string, size: number): string[] {
  const out: string[] = [];
  let cur = '';
  let curTokens = 0;
  for (const sentence of sentences(text)) {
    const t = countTokens(sentence);
    if (t > size) {
      if (cur) out.push(cur);
      cur = '';
      curTokens = 0;
      out.push(...splitByTokens(sentence, size));
      continue;
    }
    if (cur && curTokens + t > size) {
      out.push(cur);
      cur = '';
      curTokens = 0;
    }
    cur = cur ? `${cur} ${sentence}` : sentence;
    curTokens += t;
  }
  if (cur) out.push(cur);
  return out;
}

type PieceKind = 'heading' | 'prose' | 'list' | 'code' | 'table' | 'overlap';
interface Piece {
  kind: PieceKind;
  text: string;
  tokens: number;
  loc: Loc;
  locEnd?: Loc;
}

const isContent = (p: Piece) => p.kind !== 'heading' && p.kind !== 'overlap';

export function chunkDocument(doc: ParsedDocument, title: string): ChunkDraft[] {
  const C = CHUNKING;
  const drafts: Omit<ChunkDraft, 'ordinal'>[] = [];
  const spreadsheet = doc.format === 'csv' || doc.format === 'xlsx';
  const stack: { level: number; text: string }[] = [];
  let buffer: Piece[] = [];
  let bufferPath = '';

  // The document title is already in the prefix; it is not repeated as a section.
  const pathText = () =>
    stack
      .map((s) => s.text)
      .filter((t, i) => !(i === 0 && t === title))
      .join(' > ');
  const tokensOf = (pieces: Piece[]) => pieces.reduce((n, p) => n + p.tokens + 1, 0); // +1: separator
  const contentTokens = () => tokensOf(buffer.filter(isContent));

  const prefixFor = (
    path: string,
    pageStart: number | null,
    pageEnd: number | null,
    sheet?: string,
  ) => {
    const parts = [`Document: ${title}`];
    if (path) parts.push(`Section: ${path}`);
    if (sheet && !path.split(' > ').includes(sheet)) parts.push(`Sheet: ${sheet}`);
    if (pageStart !== null)
      parts.push(
        pageEnd !== null && pageEnd !== pageStart
          ? `Pages ${pageStart}–${pageEnd}`
          : `Page ${pageStart}`,
      );
    return parts.join(' | ');
  };

  const pushDraft = (
    kind: ChunkKind,
    text: string,
    path: string,
    pieces: Piece[],
    location: ChunkLocation = {},
  ) => {
    const pages = pieces
      .flatMap((p) => [p.loc.page, p.locEnd?.page])
      .filter((n): n is number => n !== undefined);
    const pageStart = pages.length ? Math.min(...pages) : null;
    const pageEnd = pages.length ? Math.max(...pages) : null;
    const sheet = pieces.find((p) => p.loc.sheet)?.loc.sheet;
    const line = pieces.find((p) => p.loc.line !== undefined)?.loc.line;
    const loc: ChunkLocation = { ...location };
    if (sheet) loc.sheet = sheet;
    if (line !== undefined && loc.line === undefined) loc.line = line;
    for (const part of countTokens(text) > C.hardMaxTokens
      ? splitByTokens(text, C.maxTokens)
      : [text]) {
      drafts.push({
        kind,
        sectionPath: path,
        pageStart,
        pageEnd,
        location: loc,
        text: part,
        contextPrefix: prefixFor(path, pageStart, pageEnd, sheet),
        tokenCount: countTokens(part),
      });
    }
  };

  /** Emits the buffer as a chunk (if it holds content) and starts a new one. */
  const flush = (overlap: boolean) => {
    const content = buffer.filter(isContent);
    if (content.length) {
      const kinds = new Set(content.map((p) => p.kind));
      const only = kinds.size === 1 ? content[0]!.kind : null;
      const kind: ChunkKind =
        only === 'list' || only === 'code' || only === 'table' ? only : 'prose';
      pushDraft(kind, buffer.map((p) => p.text).join('\n\n'), bufferPath, buffer);
    }
    const last = overlap ? [...content].reverse().find((p) => p.kind === 'prose') : undefined;
    buffer = [];
    bufferPath = pathText();
    if (last && content.length) {
      const tail: string[] = [];
      let n = 0;
      for (const s of sentences(last.text).reverse()) {
        const t = countTokens(s);
        if (n + t > C.overlapTokens) break;
        tail.unshift(s);
        n += t;
      }
      if (tail.length)
        buffer.push({
          kind: 'overlap',
          text: tail.join(' '),
          tokens: n,
          loc: last.locEnd ?? last.loc,
        });
    }
  };

  const add = (piece: Piece) => {
    if (buffer.length === 0) bufferPath = pathText();
    const current = tokensOf(buffer);
    if (
      contentTokens() > 0 &&
      (current + piece.tokens > C.maxTokens ||
        (contentTokens() >= C.minTokens && current + piece.tokens > C.targetTokens))
    ) {
      flush(true);
    }
    if (buffer.length === 0) bufferPath = pathText();
    buffer.push(piece);
  };

  /** Adds text that may be larger than a chunk: it is split and each part fills its own chunk. */
  const addSplittable = (kind: PieceKind, text: string, loc: Loc, parts: () => string[]) => {
    const tokens = countTokens(text);
    if (tokens <= C.maxTokens) {
      add({ kind, text, tokens, loc });
      return;
    }
    for (const part of parts()) add({ kind, text: part, tokens: countTokens(part), loc });
  };

  const addTable = (block: Extract<Block, { kind: 'table' }>) => {
    const width = Math.max(0, ...[...block.header, ...block.rows].map((r) => r.length));
    if (width === 0 || block.rows.length === 0) return;
    const labels = block.header.length ? columnLabels(block.header, width) : null;
    const record = spreadsheet || width > C.wideTableColumns;
    const render = (rows: string[][]) =>
      record
        ? rows
            .map((r) => renderRecord(labels, r))
            .filter(Boolean)
            .join('\n')
        : renderMarkdown(labels, rows);
    const full = render(block.rows);
    const fullTokens = countTokens(full);

    // Tiny tables read best inline, next to the text that talks about them.
    if (
      !spreadsheet &&
      block.rows.length <= C.inlineTableRows &&
      fullTokens <= C.inlineTableTokens
    ) {
      const text = block.caption ? `${block.caption}\n${full}` : full;
      add({ kind: 'table', text, tokens: countTokens(text), loc: block.loc, locEnd: block.locEnd });
      return;
    }

    // Short text before the table in the same section (its title, units, a lead-in ending
    // with ":") goes with the table and is repeated in every row group, instead of becoming a
    // fragment of its own. Otherwise only a lead-in sentence ending with ":" moves.
    let lead = '';
    const content = buffer.filter(isContent);
    const last = buffer.at(-1);
    if (content.length && contentTokens() < C.minTokens) {
      lead = buffer
        .filter((p) => p.kind !== 'overlap')
        .map((p) => p.text)
        .join('\n');
      buffer = [];
    } else if (last?.kind === 'prose' && last.text.trimEnd().endsWith(':') && last.tokens <= 80) {
      lead = last.text;
      buffer.pop();
    }
    flush(false);
    const path = pathText();
    const intro = [block.caption, lead].filter(Boolean).join('\n');
    const piece: Piece = {
      kind: 'table',
      text: '',
      tokens: 0,
      loc: block.loc,
      locEnd: block.locEnd,
    };
    const firstRow = (block.loc.row ?? 1) + block.header.length;
    const rowsLoc = (from: number, to: number): ChunkLocation =>
      block.loc.row !== undefined ? { rowStart: firstRow + from, rowEnd: firstRow + to } : {};

    if (countTokens(intro) + fullTokens <= C.maxTokens) {
      pushDraft(
        'table',
        intro ? `${intro}\n${full}` : full,
        path,
        [piece],
        rowsLoc(0, block.rows.length - 1),
      );
      return;
    }

    // Row groups with the header repeated. Sizes are summed per row (close to exact).
    const headerTokens = record ? 0 : countTokens(renderMarkdown(labels, []));
    const rowTokens = block.rows.map((r) => countTokens(render([r])) + 1);
    const budget = Math.max(C.tableGroupTokens - countTokens(intro) - headerTokens, 50);
    let start = 0;
    while (start < block.rows.length) {
      let end = start;
      let used = rowTokens[start] ?? 0;
      while (end + 1 < block.rows.length && used + (rowTokens[end + 1] ?? 0) <= budget)
        used += rowTokens[++end] ?? 0;
      const label = `(rows ${start + 1}–${end + 1} of ${block.rows.length})`;
      // A group that starts inside a section of the table ("Liabilities") repeats its label.
      const section = sectionRowBefore(block.rows, start);
      const text = [
        intro,
        label,
        section ? `${section} (continued)` : '',
        render(block.rows.slice(start, end + 1)),
      ]
        .filter(Boolean)
        .join('\n');
      pushDraft('table', text, path, [piece], rowsLoc(start, end));
      start = end + 1;
    }
  };

  for (const block of doc.blocks) {
    switch (block.kind) {
      case 'heading': {
        if (block.level <= 2 || contentTokens() >= C.minTokens) flush(false);
        while (stack.length && stack.at(-1)!.level >= block.level) stack.pop();
        stack.push({ level: block.level, text: block.text });
        if (contentTokens() === 0) {
          // Only headings so far: the new section starts here.
          buffer = buffer.filter((p) => p.kind !== 'heading' && p.kind !== 'overlap');
          bufferPath = pathText();
        }
        buffer.push({
          kind: 'heading',
          text: block.text,
          tokens: countTokens(block.text),
          loc: block.loc,
        });
        break;
      }
      case 'paragraph':
        addSplittable('prose', block.text, block.loc, () => splitText(block.text, C.targetTokens));
        break;
      case 'list': {
        const items = block.items.map((item, i) =>
          block.ordered ? `${i + 1}. ${item}` : `- ${item}`,
        );
        addSplittable('list', items.join('\n'), block.loc, () => {
          const groups: string[] = [];
          let cur: string[] = [];
          let n = 0;
          for (const item of items.flatMap((it) =>
            countTokens(it) > C.targetTokens ? splitText(it, C.targetTokens) : [it],
          )) {
            const t = countTokens(item) + 1;
            if (cur.length && n + t > C.targetTokens) {
              groups.push(cur.join('\n'));
              cur = [];
              n = 0;
            }
            cur.push(item);
            n += t;
          }
          if (cur.length) groups.push(cur.join('\n'));
          return groups;
        });
        break;
      }
      case 'code': {
        const fence = (body: string) => `\`\`\`${block.lang ?? ''}\n${body}\n\`\`\``;
        addSplittable('code', fence(block.text), block.loc, () => {
          const groups: string[] = [];
          let cur: string[] = [];
          let n = 0;
          for (const line of block.text.split('\n')) {
            const t = countTokens(line) + 1;
            if (cur.length && n + t > C.targetTokens) {
              groups.push(fence(cur.join('\n')));
              cur = [];
              n = 0;
            }
            cur.push(line);
            n += t;
          }
          if (cur.length) groups.push(fence(cur.join('\n')));
          return groups;
        });
        break;
      }
      case 'table':
        addTable(block);
        break;
    }
  }
  flush(false);

  return drafts.map((d, ordinal) => ({ ...d, ordinal }));
}

/** The nearest section row (only its first cell filled, e.g. "Assets") above row `index`. */
function sectionRowBefore(rows: string[][], index: number): string {
  if (index === 0) return '';
  for (let r = index - 1; r >= 0; r--) {
    const row = rows[r] ?? [];
    if (row[0]?.trim() && row.slice(1).every((c) => !c.trim())) return row[0].trim();
  }
  return '';
}
