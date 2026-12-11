import { getDocument, OPS, PasswordException } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { IngestionWarning } from '../../documents/document-version.entity.js';
import { isNumericLike, joinWrappedLines, normalizeInline } from '../text-normalize.js';
import type { Block, DocumentParser } from '../parsed-document.js';
import { ParseError } from '../parsed-document.js';
import { hasDataValues, splitHeader, tidyGrid } from './table-utils.js';

/**
 * Layout-aware PDF parser on top of pdfjs text items and drawing operators.
 *
 * Per page: text items → spans (runs of text without a column-sized gap) → lines.
 * Then: running headers/footers and page numbers are removed (document-wide), ruled tables
 * are cut out using drawn lines, the rest is split into reading-order regions (XY-cut that
 * only accepts real text columns), borderless tables are found by column alignment, and the
 * remaining lines become headings / list items / paragraphs from font size, weight, bullets
 * and vertical spacing.
 *
 * Coordinates are top-left origin, in PDF points.
 */

interface Span {
  x0: number;
  x1: number;
  y: number; // baseline, from the top
  size: number;
  bold: boolean;
  text: string;
  /** The raw text items the span was merged from, so it can be re-split at a column gutter. */
  parts: { x0: number; x1: number; text: string }[];
}

interface Line {
  y: number;
  x0: number;
  x1: number;
  size: number;
  bold: boolean;
  spans: Span[];
  text: string;
}

interface Segment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface PageData {
  pageNo: number;
  width: number;
  height: number;
  lines: Line[];
  hSegs: Segment[];
  vSegs: Segment[];
  hasImages: boolean;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const PARSER_ID = 'pdf@1';
/** "3.1 Scope", "4.2.1 Limits": a multi-level section number followed by a capitalised title. */
const NUMBERED_HEADING = /^(\d{1,2}(?:\.\d{1,2})+)\.?\s+\p{Lu}/u;
const BULLET = /^(?:[•◦▪‣●○■□–-]|\(?\d{1,3}[.)]|\(?[a-z][.)]|\(?[ivx]{1,4}[.)])\s+/;

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

// ---------------------------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------------------------

type Matrix = [number, number, number, number, number, number];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Matrix, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

const PAINT_OPS = new Set<number>([
  OPS.stroke,
  OPS.closeStroke,
  OPS.fill,
  OPS.eoFill,
  OPS.fillStroke,
  OPS.eoFillStroke,
  OPS.closeFillStroke,
  OPS.closeEOFillStroke,
]);
const IMAGE_OPS = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat,
]);

/**
 * Horizontal and vertical rules from the drawing operators: stroked lines and thin filled
 * rectangles (many generators draw table borders as 0.5pt-high boxes). pdfjs encodes a path as
 * a flat list of draw codes: 0 moveTo(x,y) · 1 lineTo(x,y) · 2 curveTo(6) · 3 closePath.
 */
function extractRules(fnArray: number[], argsArray: unknown[], pageHeight: number) {
  const hSegs: Segment[] = [];
  const vSegs: Segment[] = [];
  let hasImages = false;
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  const stack: Matrix[] = [];

  const addBox = (ax: number, ay: number, bx: number, by: number) => {
    const x0 = Math.min(ax, bx);
    const x1 = Math.max(ax, bx);
    const y0 = pageHeight - Math.max(ay, by);
    const y1 = pageHeight - Math.min(ay, by);
    const w = x1 - x0;
    const h = y1 - y0;
    if (h <= 2.5 && w >= 8) hSegs.push({ x0, x1, y0: (y0 + y1) / 2, y1: (y0 + y1) / 2 });
    else if (w <= 2.5 && h >= 8) vSegs.push({ x0: (x0 + x1) / 2, x1: (x0 + x1) / 2, y0, y1 });
    else if (w >= 8 && h >= 8) {
      // A full rectangle: its four edges are rules (cell borders drawn as boxes).
      hSegs.push({ x0, x1, y0, y1: y0 }, { x0, x1, y0: y1, y1 });
      vSegs.push({ x0, x1: x0, y0, y1 }, { x0: x1, x1, y0, y1 });
    }
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] as unknown[] | null;
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform && args) ctm = multiply(ctm, args as Matrix);
    else if (fn !== undefined && IMAGE_OPS.has(fn)) hasImages = true;
    else if (fn === OPS.constructPath && args) {
      const paint = args[0] as number;
      if (!PAINT_OPS.has(paint)) continue;
      const data = (args[1] as (ArrayLike<number> | null)[] | undefined)?.[0];
      if (!data) continue;
      let start: [number, number] | null = null;
      let prev: [number, number] | null = null;
      const pts: [number, number][] = [];
      for (let k = 0; k < data.length;) {
        const code = data[k];
        if (code === 0 || code === 1) {
          const p = apply(ctm, data[k + 1] ?? 0, data[k + 2] ?? 0);
          if (code === 0) {
            start = p;
            pts.length = 0;
          } else if (prev) {
            addBox(prev[0], prev[1], p[0], p[1]);
          }
          pts.push(p);
          prev = p;
          k += 3;
        } else if (code === 2) {
          prev = apply(ctm, data[k + 5] ?? 0, data[k + 6] ?? 0);
          k += 7;
        } else {
          // closePath: closing edge, and a filled closed 4-point path is a box.
          if (prev && start) addBox(prev[0], prev[1], start[0], start[1]);
          if (pts.length >= 4 && paint !== OPS.stroke && paint !== OPS.closeStroke) {
            const xs = pts.map((p) => p[0]);
            const ys = pts.map((p) => p[1]);
            addBox(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
          }
          prev = start;
          k += 1;
        }
      }
    }
  }
  return { hSegs: mergeSegments(hSegs, 'h'), vSegs: mergeSegments(vSegs, 'v'), hasImages };
}

/** Joins collinear, touching segments so a rule drawn in pieces becomes one line. */
function mergeSegments(segs: Segment[], dir: 'h' | 'v'): Segment[] {
  const key = (s: Segment) => (dir === 'h' ? s.y0 : s.x0);
  const sorted = [...segs].sort(
    (a, b) => key(a) - key(b) || (dir === 'h' ? a.x0 - b.x0 : a.y0 - b.y0),
  );
  const out: Segment[] = [];
  for (const s of sorted) {
    const last = out.at(-1);
    if (
      last &&
      Math.abs(key(last) - key(s)) <= 1 &&
      (dir === 'h' ? s.x0 <= last.x1 + 2 : s.y0 <= last.y1 + 2)
    ) {
      if (dir === 'h') last.x1 = Math.max(last.x1, s.x1);
      else last.y1 = Math.max(last.y1, s.y1);
    } else {
      out.push({ ...s });
    }
  }
  return out;
}

interface RawItem {
  str: string;
  transform: number[];
  width: number;
  fontName: string;
}

/** Text items → spans → lines, sorted top to bottom. */
function buildLines(
  items: RawItem[],
  pageHeight: number,
  isBold: (font: string) => boolean,
): Line[] {
  const spans: Span[] = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = it.transform;
    if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01) continue; // rotated text (watermarks, axis labels)
    const size = Math.abs(d) || Math.abs(a) || 1;
    spans.push({
      x0: e,
      x1: e + it.width,
      y: pageHeight - f,
      size,
      bold: isBold(it.fontName),
      text: it.str,
      parts: [{ x0: e, x1: e + it.width, text: it.str }],
    });
  }
  spans.sort((p, q) => p.y - q.y || p.x0 - q.x0);

  // Group into lines by baseline.
  const rows: Span[][] = [];
  for (const s of spans) {
    const row = rows.at(-1);
    const ref = row?.[0];
    if (row && ref && Math.abs(ref.y - s.y) <= Math.max(1.5, 0.35 * Math.min(ref.size, s.size)))
      row.push(s);
    else rows.push([s]);
  }

  const lines: Line[] = [];
  for (const row of rows) {
    row.sort((p, q) => p.x0 - q.x0);
    // Merge items into spans; a gap wider than ~0.75 em (wider than any word space) means a new cell.
    const merged: Span[] = [];
    for (const s of row) {
      const last = merged.at(-1);
      const gap = last ? s.x0 - last.x1 : Infinity;
      if (last && gap < 0.75 * Math.max(last.size, s.size)) {
        const space =
          gap > 0.15 * s.size && !last.text.endsWith(' ') && !s.text.startsWith(' ') ? ' ' : '';
        last.text += space + s.text;
        last.parts.push(...s.parts);
        last.x1 = Math.max(last.x1, s.x1);
        last.bold = last.bold && s.bold;
        last.size = Math.max(last.size, s.size);
      } else {
        merged.push({ ...s, parts: [...s.parts] });
      }
    }
    for (const s of merged) s.text = normalizeInline(s.text);
    const kept = merged.filter((s) => s.text);
    if (kept.length === 0) continue;
    lines.push({
      y: median(kept.map((s) => s.y)),
      x0: Math.min(...kept.map((s) => s.x0)),
      x1: Math.max(...kept.map((s) => s.x1)),
      size: Math.max(...kept.map((s) => s.size)),
      bold: kept.every((s) => s.bold),
      spans: kept,
      text: kept.map((s) => s.text).join(' '),
    });
  }
  return dropMarkers(lines);
}

const MARKER = /^[\p{N}*†‡§a-z]{1,3}(?:\s*,\s*[\p{N}*†‡§a-z]{1,3})*,?$/u;

/**
 * Footnote markers and superscripts (tiny "1", "a", "*" on their own baseline) are dropped:
 * on their own they split table rows and paragraphs, and they carry no searchable meaning.
 * A superscript touching a number before it is an exponent and is kept: "10^19".
 */
function dropMarkers(lines: Line[]): Line[] {
  const body = median(lines.flatMap((l) => l.spans.map((s) => s.size)));
  if (!body) return lines;
  const isMarker = (s: Span) => s.size <= 0.8 * body && MARKER.test(s.text);
  const changed = new Set<Line>();
  const raised = new Set<Span>();
  for (const line of lines) {
    for (const m of line.spans.filter(isMarker)) {
      if (!/^\p{N}+$/u.test(m.text)) continue;
      // The base sits on a lower baseline (the superscript is raised), right before it.
      const base = lines
        .flatMap((l) => l.spans.map((s) => ({ l, s })))
        .filter(({ s }) => !isMarker(s) && !raised.has(s) && s.y > m.y && s.y - m.y <= 0.6 * s.size)
        .filter(({ s }) => m.x0 - s.x1 >= -1 && m.x0 - s.x1 <= 2 && /\d$/.test(s.text))
        .sort((a, b) => a.s.y - m.y - (b.s.y - m.y))[0];
      if (base) {
        base.s.text += `^${m.text}`;
        raised.add(base.s);
        changed.add(base.l);
      }
    }
  }
  const out: Line[] = [];
  for (const line of lines) {
    const spans = line.spans.filter((s) => !isMarker(s));
    if (spans.length === line.spans.length) out.push(changed.has(line) ? lineFrom(spans) : line);
    else if (spans.length) out.push(lineFrom(spans));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Running headers / footers
// ---------------------------------------------------------------------------------------------

const PAGE_NUMBER = /^(?:page\s+)?[-–(]?\s*\d{1,4}\s*[-–)]?(?:\s*(?:of|\/)\s*\d{1,4})?$/i;
const signature = (text: string) =>
  text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

/**
 * Removes text that repeats in the top or bottom margin of at least half the pages (running
 * headers, footers, "Page 3 of 10"), and lone page numbers in the margins.
 */
function removeMarginals(pages: PageData[]): number {
  const counts = new Map<string, number>();
  const band = (p: PageData, l: Line) => l.y < p.height * 0.09 || l.y > p.height * 0.91;
  // Repeated text is looked for a little deeper: the first or last three lines within 13%.
  const edge = (p: PageData, l: Line) => {
    const i = p.lines.indexOf(l);
    return (
      band(p, l) ||
      (i < 3 && l.y < p.height * 0.13) ||
      (i >= p.lines.length - 3 && l.y > p.height * 0.87)
    );
  };
  for (const p of pages) {
    const seen = new Set<string>();
    for (const l of p.lines) if (edge(p, l)) seen.add(signature(l.text));
    for (const s of seen) counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  const threshold = Math.max(2, Math.ceil(pages.length * 0.5));
  let removed = 0;
  for (const p of pages) {
    const before = p.lines.length;
    const drop = new Set(
      p.lines.filter(
        (l) =>
          (edge(p, l) && pages.length >= 2 && (counts.get(signature(l.text)) ?? 0) >= threshold) ||
          (band(p, l) && PAGE_NUMBER.test(l.text)),
      ),
    );
    p.lines = p.lines.filter((l) => !drop.has(l));
    removed += before - p.lines.length;
  }
  return removed;
}

// ---------------------------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------------------------

interface TableCandidate {
  rect: Rect;
  grid: string[][];
  y: number;
  headerRows: number;
}

const cluster = (values: number[], tolerance: number): number[] => {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    const last = out.at(-1);
    if (last === undefined || v - last > tolerance) out.push(v);
  }
  return out;
};

/**
 * Ruled tables: groups of rules that touch each other. With vertical rules the grid is fully
 * defined; with horizontal rules only (the common "booktabs" style) the rows come from the
 * rules or the text lines and the columns from text alignment.
 */
function findRuledTables(page: PageData): TableCandidate[] {
  const tables: TableCandidate[] = [];
  const hs = page.hSegs.filter((s) => s.x1 - s.x0 >= 30);
  if (hs.length < 2) return tables;

  // Group horizontal rules into stacks with similar horizontal extent and small vertical gaps.
  const used = new Set<number>();
  hs.forEach((seed, i) => {
    if (used.has(i)) return;
    const group = [seed];
    used.add(i);
    for (let j = i + 1; j < hs.length; j++) {
      const s = hs[j];
      const last = group.at(-1);
      if (!s || !last || used.has(j)) continue;
      const overlap = Math.min(s.x1, seed.x1) - Math.max(s.x0, seed.x0);
      if (overlap > 0.6 * Math.min(s.x1 - s.x0, seed.x1 - seed.x0) && s.y0 - last.y0 < 140) {
        group.push(s);
        used.add(j);
      }
    }
    if (group.length < 2) return;
    const rect: Rect = {
      x0: Math.min(...group.map((g) => g.x0)) - 2,
      x1: Math.max(...group.map((g) => g.x1)) + 2,
      y0: group[0]!.y0 - 2,
      y1: group.at(-1)!.y0 + 2,
    };
    const inside = page.lines.filter(
      (l) => l.y > rect.y0 && l.y < rect.y1 + 1 && l.x0 >= rect.x0 - 4 && l.x1 <= rect.x1 + 4,
    );
    if (inside.length < 2) return;
    const verticals = page.vSegs.filter(
      (v) => v.x0 >= rect.x0 - 2 && v.x0 <= rect.x1 + 2 && v.y1 > rect.y0 && v.y0 < rect.y1,
    );
    let ranges: [number, number][] | null;
    if (verticals.length >= 3) {
      const edges = cluster(
        verticals.map((v) => v.x0),
        3,
      );
      ranges = edges.slice(0, -1).map((x, k) => [x, edges[k + 1] ?? x] as [number, number]);
    } else {
      ranges = columnRanges(inside);
    }
    if (!ranges || ranges.length < 2) return; // fewer than two columns: a boxed paragraph, not a table
    const rowEdges = cluster(
      group.map((g) => g.y0),
      2,
    );
    // Rows come from the rules only when nearly every text row is ruled; booktabs tables
    // (top, middle and bottom rule) get their rows from the text lines.
    const baselines = cluster(
      inside.map((l) => l.y),
      2,
    ).length;
    const grid = gridFromLines(
      inside,
      ranges,
      rowEdges.length - 1 >= baselines * 0.8 ? rowEdges : null,
    );
    // Rules around a title block or a boxed note give rows with one cell each: not a table.
    const rowsWithCells = grid.filter((r) => r.filter((c) => c).length >= 2).length;
    // A ruled band holding only labels with aligned rows right below it is the header of a
    // borderless body: the aligned-table step joins the two.
    const bodyBelow =
      !hasDataValues(grid) &&
      grid.length <= 6 &&
      page.lines.some(
        (l) => l.y > rect.y1 + 1 && l.y - rect.y1 < 6 * l.size && l.spans.length >= 3,
      );
    if (
      grid.length >= 2 &&
      rowsWithCells >= grid.length * 0.5 &&
      !bodyBelow &&
      plausibleGrid(grid)
    ) {
      tables.push({ rect, grid, y: rect.y0, headerRows: boldHeaderRows(inside) });
    }
  });
  return tables;
}

/**
 * Column ranges from the horizontal extents of the cells: the union of overlapping cell
 * intervals, computed from "full" rows (rows with most cells) so a header spanning several
 * columns does not merge them. Works for left-, right- and centre-aligned columns alike.
 */
function columnRanges(lines: Line[]): [number, number][] | null {
  const counts = lines.map((l) => l.spans.length);
  const maxCells = Math.max(0, ...counts);
  if (maxCells < 2) return null;
  const full = lines.filter((l) => l.spans.length >= Math.max(2, Math.ceil(maxCells * 0.6)));
  if (full.length < 2) return null;
  const intervals = full
    .flatMap((l) => l.spans.map((s) => [s.x0, s.x1] as [number, number]))
    .sort((a, b) => a[0] - b[0]);
  const ranges: [number, number][] = [];
  for (const [x0, x1] of intervals) {
    const last = ranges.at(-1);
    if (last && x0 <= last[1] + 1) last[1] = Math.max(last[1], x1);
    else ranges.push([x0, x1]);
  }
  // Cells of other multi-cell rows that fall outside every column are columns of their own
  // (a header row whose last columns the full rows leave empty, for example).
  const extra = lines
    .filter((l) => l.spans.length >= 2 && !full.includes(l))
    .flatMap((l) => l.spans.map((s) => [s.x0, s.x1] as [number, number]))
    .filter(([x0, x1]) => ranges.every(([r0, r1]) => x1 < r0 - 1 || x0 > r1 + 1));
  for (const [x0, x1] of extra) {
    const hit = ranges.find(([r0, r1]) => !(x1 < r0 - 1 || x0 > r1 + 1));
    if (hit) {
      hit[0] = Math.min(hit[0], x0);
      hit[1] = Math.max(hit[1], x1);
    } else {
      ranges.push([x0, x1]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  return ranges.length >= 2 ? ranges : null;
}

/** The column a span belongs to: the range it overlaps most, else the nearest one. */
function columnOf(span: Span, ranges: [number, number][]): number {
  let best = 0;
  let bestScore = -Infinity;
  ranges.forEach(([r0, r1], i) => {
    const overlap = Math.min(span.x1, r1) - Math.max(span.x0, r0);
    const score = overlap > 0 ? overlap : -Math.min(Math.abs(span.x0 - r1), Math.abs(span.x1 - r0));
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

/**
 * Rejects grids that are not tables: labels scattered over a figure give a sparse grid, and
 * a prose line is a row with a single long cell.
 */
function plausibleGrid(grid: string[][]): boolean {
  const width = grid[0]?.length ?? 0;
  if (grid.length === 0 || width === 0) return false;
  const filled = grid.flatMap((r) => r.filter((c) => c)).length;
  if (filled / (grid.length * width) < 0.25) return false;
  const proseRows = grid.filter((r) => {
    const cells = r.filter((c) => c);
    return cells.length === 1 && (cells[0]?.length ?? 0) > 50;
  }).length;
  return proseRows <= grid.length * 0.2;
}

/** Builds the cell grid; rows come from rules when given, else from text lines. */
function gridFromLines(
  lines: Line[],
  ranges: [number, number][],
  rowEdges: number[] | null,
): string[][] {
  const cols = ranges.length;
  const rows: { key: number; cells: string[] }[] = [];
  for (const line of lines) {
    const key = rowEdges
      ? rowEdges.findIndex((edge, i) => line.y > edge && line.y <= (rowEdges[i + 1] ?? Infinity))
      : line.y;
    let target = rowEdges ? rows.find((r) => r.key === key) : undefined;
    if (!target) {
      target = { key, cells: Array<string>(cols).fill('') };
      rows.push(target);
    }
    for (const span of line.spans) {
      const c = columnOf(span, ranges);
      target.cells[c] = target.cells[c] ? `${target.cells[c]} ${span.text}` : span.text;
    }
  }
  return tidyGrid(foldNoiseRows(rows.map((r) => r.cells)));
}

/**
 * Rows holding a single short integer (line numbers printed in the margin, footnote markers
 * on their own baseline) and rows holding only a label continuation are folded into the row
 * above, so every data row stays one row.
 */
function foldNoiseRows(grid: string[][]): string[][] {
  const out: string[][] = [];
  for (const row of grid) {
    const filled = row.map((c, i) => [c, i] as const).filter(([c]) => c);
    const prev = out.at(-1);
    if (prev && filled.length === 1 && /^\d{1,3}$/.test(filled[0]![0])) continue; // margin line number
    if (
      prev &&
      filled.length === 1 &&
      filled[0]![1] === 0 &&
      row.length > 2 &&
      !/\d/.test(filled[0]![0]) &&
      prev.slice(1).some((c) => c) === true &&
      /[a-z,(]$/.test(prev[0] ?? '')
    ) {
      prev[0] = `${prev[0]} ${filled[0]![0]}`; // wrapped label
      continue;
    }
    // A header cell wrapping onto a second line ("Sequential" / "Operations"): a label-only
    // second row whose cells all sit under the first row's cells.
    if (prev && out.length === 1 && !hasDataValues([row]) && !hasDataValues([prev])) {
      const under = filled.every(([, i]) => prev[i]);
      if (under && filled.length > 0 && filled.length < prev.filter((c) => c).length) {
        for (const [c, i] of filled) prev[i] = `${prev[i]} ${c}`;
        continue;
      }
    }
    // A label that wraps above its values: "Loans to nondepository financial" (no values)
    // then "institutions | 1,759.7 | …". The two rows become one.
    if (prev && row.length > 2) {
      const last = prev.reduce((acc, c, i) => (c ? i : acc), -1);
      const lead = row
        .slice(0, last + 1)
        .map((c, i) => [c, i] as const)
        .filter(([c]) => c);
      const continues = lead.length === 1 && /^[a-z(]/.test(lead[0]![0]);
      if (last >= 0 && last <= 1 && continues && row.slice(last + 1).some((c) => c)) {
        const merged = [...prev];
        merged[last] = `${prev[last]} ${lead[0]![0]}`;
        for (let c = last + 1; c < row.length; c++) merged[c] = row[c] ?? '';
        out[out.length - 1] = merged;
        continue;
      }
    }
    out.push([...row]);
  }
  return out;
}

/** Leading rows that are all bold above non-bold rows: a header the text styling tells us about. */
function boldHeaderRows(lines: Line[]): number {
  let n = 0;
  while (n < lines.length - 1 && n < 3 && lines[n]!.bold) n++;
  return n > 0 && lines.slice(n).some((l) => !l.bold) ? n : 0;
}

interface AlignedTable {
  start: number;
  end: number;
  grid: string[][];
  headerRows: number;
}

/**
 * Borderless tables: runs of ≥ 3 nearby lines with ≥ 2 cells where most rows put their cells
 * in distinct, consistent columns, and the cells are short or numeric. Two-column prose is
 * separated before this step, and fails the short/numeric test anyway.
 */
function findAlignedTables(lines: Line[]): AlignedTable[] {
  const found: AlignedTable[] = [];
  let i = 0;
  while (i < lines.length) {
    const first = lines[i];
    if (!first || first.spans.length < 2) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < lines.length) {
      const prev = lines[j - 1]!;
      const cur = lines[j]!;
      if (cur.y - prev.y > 2.6 * Math.max(prev.size, cur.size)) break;
      // A title or body text in another font size is not a table row.
      if (cur.size > prev.size * 1.25 || prev.size > cur.size * 1.25) break;
      // A single-cell line belongs to the table (wrapped label, section label) only between rows.
      if (cur.spans.length < 2 && (lines[j + 1]?.spans.length ?? 0) < 2) break;
      j++;
    }
    // Leading and trailing lines with few cells (titles, notes, a date) are not rows.
    const maxCells = Math.max(...lines.slice(i, j).map((l) => l.spans.length));
    const enough = (l: Line) => l.spans.length >= Math.max(2, Math.ceil(maxCells * 0.5));
    let start = i;
    let end = j;
    while (start < end && !enough(lines[start]!)) start++;
    while (end > start && !enough(lines[end - 1]!)) end--;
    const table = alignedTable(lines, start, end);
    if (table) {
      found.push(table);
      i = Math.max(j, start + 1);
      continue;
    }
    i++;
  }
  return attachHeaderRuns(lines, found);
}

/** The table formed by lines[start, end), if they align into columns of short or numeric cells. */
function alignedTable(lines: Line[], start: number, end: number): AlignedTable | null {
  const run = lines.slice(start, end);
  const ranges = run.length >= 3 ? columnRanges(run) : null;
  if (!ranges) return null;
  const multi = run.filter((l) => l.spans.length >= 2);
  // Cells in distinct columns; a wide row may put two cells in one column (a row number next
  // to its label, for example).
  const consistent = multi.filter((l) => {
    const distinct = new Set(l.spans.map((s) => columnOf(s, ranges))).size;
    return distinct >= l.spans.length - (l.spans.length >= 4 ? 1 : 0);
  }).length;
  const cells = run.flatMap((l) => l.spans);
  const numeric = cells.filter((s) => isNumericLike(s.text)).length / Math.max(1, cells.length);
  const shortCells = median(cells.map((s) => s.text.length)) <= 30;
  if (consistent < multi.length * 0.7 || !(numeric >= 0.25 || (ranges.length >= 3 && shortCells)))
    return null;
  const grid = gridFromLines(run, ranges, null);
  const rowsWithCells = grid.filter((r) => r.filter((c) => c).length >= 2).length;
  if (grid.length < 3 || (grid[0]?.length ?? 0) < 2 || rowsWithCells < grid.length * 0.6)
    return null;
  if (!plausibleGrid(grid)) return null;
  return { start, end, grid, headerRows: boldHeaderRows(run) };
}

/**
 * A run of header rows (years, quarters, column labels, no data values) followed, after at
 * most a couple of single-cell lines ("Assets"), by a table is that table's header: the two
 * are rebuilt as one table so the header labels the body's columns.
 */
function attachHeaderRuns(lines: Line[], tables: AlignedTable[]): AlignedTable[] {
  const out: AlignedTable[] = [];
  for (const table of tables) {
    const prev = out.at(-1);
    const between = prev ? lines.slice(prev.end, table.start) : [];
    const headerOnly = prev && !hasDataValues(prev.grid) && prev.grid.length <= 6;
    const gapLines = [lines[prev?.end ? prev.end - 1 : 0], ...between, lines[table.start]].filter(
      (l): l is Line => !!l,
    );
    const close = gapLines.every((l, k) => k === 0 || l.y - gapLines[k - 1]!.y <= 4 * l.size);
    if (
      prev &&
      headerOnly &&
      between.length <= 2 &&
      between.every((l) => l.spans.length === 1) &&
      close
    ) {
      // A short label line right above the header ("Week ending") belongs to it.
      const above = lines[prev.start - 1];
      const first = lines[prev.start]!;
      const start =
        above &&
        above.spans.length === 1 &&
        above.text.length <= 30 &&
        first.y - above.y <= 1.5 * first.size &&
        (out.at(-2)?.end ?? 0) < prev.start
          ? prev.start - 1
          : prev.start;
      const merged = alignedTable(lines, start, table.end);
      if (merged) {
        const headerRows = tidyGrid(
          gridFromLines(
            lines.slice(start, prev.end),
            columnRanges(lines.slice(start, table.end)) ?? [],
            null,
          ),
        ).length;
        out[out.length - 1] = { ...merged, headerRows: Math.min(headerRows, 6) };
        continue;
      }
    }
    out.push(table);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Reading order
// ---------------------------------------------------------------------------------------------

/** A sub-line made of some of a line's spans (used when a page is split into columns). */
function lineFrom(spans: Span[]): Line {
  return {
    y: median(spans.map((s) => s.y)),
    x0: Math.min(...spans.map((s) => s.x0)),
    x1: Math.max(...spans.map((s) => s.x1)),
    size: Math.max(...spans.map((s) => s.size)),
    bold: spans.every((s) => s.bold),
    spans,
    text: spans.map((s) => s.text).join(' '),
  };
}

/** Splits a span at x if none of its raw items straddles x; otherwise returns null. */
function splitSpanAt(span: Span, x: number): [Span, Span] | null {
  if (span.parts.some((p) => p.x0 < x - 1 && p.x1 > x + 1)) return null;
  const left = span.parts.filter((p) => p.x1 <= x + 1);
  const right = span.parts.filter((p) => p.x0 >= x - 1);
  if (!left.length || !right.length) return null;
  const make = (parts: Span['parts']): Span => ({
    ...span,
    x0: Math.min(...parts.map((p) => p.x0)),
    x1: Math.max(...parts.map((p) => p.x1)),
    text: normalizeInline(parts.map((p) => p.text).join(' ')),
    parts,
  });
  return [make(left), make(right)];
}

const proseLike = (side: Line[], width: number) => {
  const spans = side.flatMap((l) => l.spans);
  const letters = spans.reduce((n, s) => n + (s.text.match(/[A-Za-z]/g)?.length ?? 0), 0);
  const chars = spans.reduce((n, s) => n + s.text.length, 0) || 1;
  const numeric = spans.filter((s) => isNumericLike(s.text)).length / Math.max(1, spans.length);
  return (
    letters / chars > 0.6 && numeric < 0.3 && median(side.map((l) => l.x1 - l.x0)) >= width * 0.28
  );
};

/**
 * Reading order by XY-cut: bands at large vertical gaps; within a band, a vertical gutter
 * (an x range almost no line covers, in the middle of the band) splits the page into text
 * columns. Lines crossing the gutter (a full-width heading) stay in place, in order. A split
 * is only accepted when both sides read like prose, so table columns are never pulled apart.
 */
function readingOrder(lines: Line[]): Line[][] {
  if (lines.length <= 2) return [lines];
  const size = median(lines.map((l) => l.size)) || 10;
  const sorted = [...lines].sort((a, b) => a.y - b.y);

  const bands: Line[][] = [[]];
  for (let i = 0; i < sorted.length; i++) {
    const l = sorted[i]!;
    const prev = sorted[i - 1];
    if (prev && l.y - prev.y > 3.2 * size) bands.push([]);
    bands.at(-1)!.push(l);
  }
  if (bands.length > 1) return bands.flatMap((b) => readingOrder(b));

  const spans = sorted.flatMap((l) => l.spans);
  const minX = Math.min(...spans.map((s) => s.x0));
  const maxX = Math.max(...spans.map((s) => s.x1));
  const width = maxX - minX;
  const step = 2;
  const buckets = Math.ceil(width / step) + 1;
  const cover = new Array<number>(buckets).fill(0);
  for (const line of sorted) {
    const hit = new Set<number>();
    for (const p of line.spans.flatMap((s) => s.parts)) {
      for (let b = Math.floor((p.x0 - minX) / step); b <= Math.floor((p.x1 - minX) / step); b++)
        hit.add(b);
    }
    for (const b of hit) cover[b] = (cover[b] ?? 0) + 1;
  }
  const allowed = Math.max(1, Math.floor(sorted.length * 0.1));
  let best: { from: number; to: number } | null = null;
  let runStart = -1;
  for (let b = 0; b <= buckets; b++) {
    const free =
      b < buckets &&
      (cover[b] ?? 0) <= allowed &&
      b * step > width * 0.25 &&
      b * step < width * 0.75;
    if (free && runStart < 0) runStart = b;
    if (!free && runStart >= 0) {
      if (
        (b - runStart) * step >= Math.max(8, size * 0.9) &&
        (!best || b - runStart > best.to - best.from)
      )
        best = { from: runStart, to: b };
      runStart = -1;
    }
  }
  if (!best) return [sorted];

  const gx0 = minX + best.from * step;
  const gx1 = minX + best.to * step;
  const gutter = (gx0 + gx1) / 2;
  const left: Line[] = [];
  const right: Line[] = [];
  const crossing: Line[] = [];
  for (const line of sorted) {
    // A span reaching into the gutter may be two column lines merged on one baseline.
    const pieces: Span[] = [];
    let crosses = false;
    for (const span of line.spans) {
      if (span.x0 < gutter && span.x1 > gutter) {
        const split = splitSpanAt(span, gutter);
        if (split) pieces.push(...split);
        else crosses = true;
      } else {
        pieces.push(span);
      }
    }
    if (crosses) {
      crossing.push(line);
      continue;
    }
    const l = pieces.filter((s) => s.x1 <= gutter + 1);
    const r = pieces.filter((s) => s.x0 >= gutter - 1);
    if (l.length) left.push(lineFrom(l));
    if (r.length) right.push(lineFrom(r));
  }
  if (left.length < 3 || right.length < 3 || !proseLike(left, width) || !proseLike(right, width))
    return [sorted];

  // Lines crossing the gutter above the columns come first, those below come last.
  const top = Math.min(left[0]!.y, right[0]!.y);
  const above = crossing.filter((l) => l.y < top);
  const below = crossing.filter((l) => l.y >= top);
  return [
    ...(above.length ? [above] : []),
    ...readingOrder(left),
    ...readingOrder(right),
    ...(below.length ? [below] : []),
  ];
}

// ---------------------------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------------------------

interface HeadingStyle {
  size: number;
  bold: boolean;
}

/** Heading levels: distinct heading font sizes ranked largest first; same-size bold comes last. */
function headingLevels(styles: HeadingStyle[], body: number): (s: HeadingStyle) => number {
  const sizes = [
    ...new Set(styles.filter((s) => s.size > body * 1.12).map((s) => Math.round(s.size))),
  ].sort((a, b) => b - a);
  return (s) => {
    const idx = sizes.indexOf(Math.round(s.size));
    if (idx >= 0) return Math.min(idx + 1, 5);
    return Math.min(sizes.length + 1, 6);
  };
}

function isHeadingLine(line: Line, body: number, nextLine: Line | undefined): boolean {
  if (line.text.length > 120 || /[.:;,]$/.test(line.text) || line.spans.length > 2) return false;
  if (!/[A-Za-z]/.test(line.text)) return false;
  if (line.size >= body * 1.12) return true;
  // Same size: bold, short, and followed by non-bold text.
  return (
    line.bold &&
    line.text.length <= 80 &&
    (!nextLine || !nextLine.bold || nextLine.size !== line.size)
  );
}

export const parsePdf: DocumentParser = async ({ bytes, limits }) => {
  // pdfjs takes ownership of the buffer it is given, so it gets a copy.
  const task = getDocument({
    data: bytes.slice(),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    if (err instanceof PasswordException) {
      throw new ParseError(
        'ENCRYPTED',
        'This PDF is password-protected. Remove the password and upload it again.',
      );
    }
    throw new ParseError('UNREADABLE', 'This PDF could not be read. It may be damaged.');
  }

  try {
    if (doc.numPages > limits.maxPages) {
      throw new ParseError(
        'TOO_MANY_PAGES',
        `This PDF has ${doc.numPages} pages; the limit is ${limits.maxPages}.`,
      );
    }
    const meta = await doc.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as { Title?: unknown };
    const metaTitle = typeof info.Title === 'string' ? normalizeInline(info.Title) : '';

    const pages: PageData[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { width, height } = page.getViewport({ scale: 1 });
      const ops = await page.getOperatorList();
      const content = await page.getTextContent();
      // pdfjs reports weight from the font's flags only (font names are not passed on), so
      // numbered headings are also recognised from their numbering (see NUMBERED_HEADING).
      const isBold = (fontName: string) => {
        try {
          const font = page.commonObjs.get(fontName) as
            { bold?: boolean; black?: boolean } | undefined;
          return !!(font?.bold || font?.black);
        } catch {
          return false;
        }
      };
      const lines = buildLines(content.items as RawItem[], height, isBold);
      const rules = extractRules(ops.fnArray, ops.argsArray, height);
      pages.push({ pageNo: n, width, height, lines, ...rules });
      page.cleanup();
    }

    const warnings: IngestionWarning[] = [];
    const imageOnly = pages.filter((p) => p.lines.length === 0 && p.hasImages).map((p) => p.pageNo);
    if (pages.every((p) => p.lines.length === 0)) {
      throw new ParseError(
        'NO_TEXT',
        'This PDF has no selectable text (it looks scanned). Scanned documents are not supported yet.',
      );
    }
    if (imageOnly.length) {
      const list =
        imageOnly.length <= 10 ? imageOnly.join(', ') : `${imageOnly.slice(0, 10).join(', ')}…`;
      warnings.push({
        code: 'SCANNED_PAGES',
        message: `${imageOnly.length} page(s) contain only images and could not be read (page ${list}).`,
      });
    }

    removeMarginals(pages);

    const body =
      median(pages.flatMap((p) => p.lines.flatMap((l) => l.spans.map((s) => s.size)))) || 10;
    const blocks: Block[] = [];
    // Heading-like lines whose text repeats (labels inside figures, "Input Layer 5" five
    // times) do not take part in ranking heading sizes.
    const candidates = pages.flatMap((p) =>
      p.lines.filter((l, i) => isHeadingLine(l, body, p.lines[i + 1])),
    );
    const repeats = new Map<string, number>();
    for (const l of candidates) repeats.set(l.text, (repeats.get(l.text) ?? 0) + 1);
    const levelOf = headingLevels(
      candidates
        .filter((l) => (repeats.get(l.text) ?? 0) < 3)
        .map((l) => ({ size: l.size, bold: l.bold })),
      body,
    );
    let titleCandidate: { size: number; text: string } | null = null;
    let sectionLevel = 2;
    // Metadata titles are often junk: "Untitled", a file name, or a fragment like ", May 4".
    const usableMeta =
      /^[\p{L}\p{N}]/u.test(metaTitle) &&
      (metaTitle.match(/\p{L}/gu)?.length ?? 0) >= 4 &&
      !/^untitled|^microsoft (word|powerpoint)|\.(pdf|docx?)$/i.test(metaTitle);
    const title = usableMeta ? metaTitle : '';

    for (const page of pages) {
      // 1. Ruled tables are cut out first; their lines are not seen again.
      const ruled = findRuledTables(page);
      const inRuled = (l: Line) =>
        ruled.some(
          (t) =>
            l.y > t.rect.y0 &&
            l.y < t.rect.y1 + 1 &&
            l.x0 >= t.rect.x0 - 4 &&
            l.x1 <= t.rect.x1 + 4,
        );
      const free = page.lines.filter((l) => !inRuled(l));

      // 2. Reading order regions (columns), then blocks per region.
      type Item = { y: number; order: number; block: Block };
      const items: Item[] = ruled.map((t) => {
        const { header, rows } = splitTable(t.grid, t.headerRows);
        return {
          y: t.y,
          order: 0,
          block: { kind: 'table', header, rows, loc: { page: page.pageNo } } as Block,
        };
      });
      let order = 1;
      const regions = readingOrder(free);
      const regionBlocks: Block[] = [];

      for (const region of regions) {
        const tables = findAlignedTables(region);
        let k = 0;
        let para: Line[] = [];
        let list: { ordered: boolean; items: string[]; x: number } | null = null;
        const flushPara = () => {
          if (para.length) {
            regionBlocks.push({
              kind: 'paragraph',
              text: joinWrappedLines(para.map((l) => l.text)),
              loc: { page: page.pageNo },
            });
          }
          para = [];
        };
        const flushList = () => {
          if (list?.items.length)
            regionBlocks.push({
              kind: 'list',
              ordered: list.ordered,
              items: list.items,
              loc: { page: page.pageNo },
            });
          list = null;
        };

        while (k < region.length) {
          const table = tables.find((t) => t.start === k);
          if (table) {
            flushPara();
            flushList();
            const { header, rows } = splitTable(table.grid, table.headerRows);
            regionBlocks.push({ kind: 'table', header, rows, loc: { page: page.pageNo } });
            k = table.end;
            continue;
          }
          const line = region[k]!;
          const prev = region[k - 1];
          const next = region[k + 1];
          const gapAbove = prev ? line.y - prev.y : Infinity;

          const numbered = NUMBERED_HEADING.exec(line.text);
          if (
            numbered &&
            line.spans.length <= 2 &&
            line.text.length <= 80 &&
            !/[.:;,]$/.test(line.text) &&
            gapAbove > line.size * 1.2 &&
            line.size < body * 1.12
          ) {
            // "3.1 Encoder and Decoder Stacks" at body size: level from the numbering depth.
            flushPara();
            flushList();
            const depth = (numbered[1] ?? '').split('.').filter(Boolean).length;
            regionBlocks.push({
              kind: 'heading',
              level: Math.min(6, sectionLevel + depth - 1),
              text: line.text,
              loc: { page: page.pageNo },
            });
            k++;
            continue;
          }
          if (isHeadingLine(line, body, next) && (gapAbove > line.size * 1.2 || !prev)) {
            flushPara();
            flushList();
            // Multi-line headings: following lines with the same style.
            let text = line.text;
            while (
              region[k + 1] &&
              region[k + 1]!.size === line.size &&
              region[k + 1]!.bold === line.bold &&
              region[k + 1]!.y - region[k]!.y < line.size * 1.6 &&
              isHeadingLine(region[k + 1]!, body, region[k + 2])
            ) {
              k++;
              text += ` ${region[k]!.text}`;
            }
            const level = levelOf({ size: line.size, bold: line.bold });
            if (/^\d{1,2}\.?\s+\p{Lu}/u.test(text)) sectionLevel = level; // "2 Methods": numbered subsections go below it
            if (
              page.pageNo <= 2 &&
              line.size >= body * 1.3 &&
              (!titleCandidate || line.size > titleCandidate.size)
            ) {
              titleCandidate = { size: line.size, text };
            }
            regionBlocks.push({ kind: 'heading', level, text, loc: { page: page.pageNo } });
            k++;
            continue;
          }

          const bullet = BULLET.exec(line.text);
          if (bullet) {
            flushPara();
            const ordered = !/^[•◦▪‣●○■□–-]/.test(line.text);
            if (!list || list.ordered !== ordered) {
              flushList();
              list = { ordered, items: [], x: line.x0 };
            }
            list.items.push(line.text.slice(bullet[0].length));
            k++;
            continue;
          }
          if (list && line.x0 > list.x + 4 && gapAbove < line.size * 1.8) {
            // Continuation of the current list item (indented, close below).
            const last = list.items.length - 1;
            list.items[last] = joinWrappedLines([list.items[last] ?? '', line.text]);
            k++;
            continue;
          }
          flushList();
          // Layout-preserving fallback: a line of figures that was not recognised as part of a
          // table keeps its cells together on one line instead of being re-flowed into prose.
          if (isFigureRow(line)) {
            flushPara();
            const rows: string[] = [];
            while (
              k < region.length &&
              isFigureRow(region[k]!) &&
              !tables.some((t) => t.start === k)
            ) {
              rows.push(region[k]!.spans.map((sp) => sp.text).join(' | '));
              k++;
            }
            regionBlocks.push({
              kind: 'paragraph',
              text: rows.join('\n'),
              loc: { page: page.pageNo },
            });
            continue;
          }
          // New paragraph on a large gap or an indented first line.
          const lastLine = para.at(-1);
          const disjoint = !!lastLine && (line.x1 < lastLine.x0 || line.x0 > lastLine.x1);
          if (
            para.length &&
            (gapAbove > line.size * 1.9 ||
              disjoint ||
              (line.x0 > para[0]!.x0 + line.size * 1.5 && para.length > 1))
          ) {
            flushPara();
          }
          para.push(line);
          k++;
        }
        flushPara();
        flushList();
      }
      for (const block of regionBlocks)
        items.push({ y: Number.MAX_SAFE_INTEGER, order: order++, block });

      // Ruled tables are placed among the text by vertical position.
      const ordered: Block[] = [];
      const textBlocks = items.filter((it) => it.order > 0).map((it) => it.block);
      const ruledItems = items.filter((it) => it.order === 0).sort((a, b) => a.y - b.y);
      // Interleave: a ruled table goes before the first text block that starts below it.
      const textY = regions.flat();
      let ti = 0;
      for (const block of textBlocks) {
        const firstY = blockTop(block, textY);
        while (ti < ruledItems.length && ruledItems[ti]!.y < firstY)
          ordered.push(ruledItems[ti++]!.block);
        ordered.push(block);
      }
      while (ti < ruledItems.length) ordered.push(ruledItems[ti++]!.block);
      blocks.push(...ordered);
    }

    mergeTablesAcrossPages(blocks);
    attachCaptions(blocks);

    return {
      format: 'pdf',
      title: title || titleCandidate?.text || undefined,
      pageCount: doc.numPages,
      blocks,
      warnings,
      parser: PARSER_ID,
    };
  } finally {
    await task.destroy();
  }
};

/** A line carrying three or more separate figures (a table row the detector did not claim). */
function isFigureRow(line: Line): boolean {
  const figures = line.text.split(/\s+/).filter((t) => isNumericLike(t) && /\d/.test(t)).length;
  return figures >= 3 && figures >= line.text.split(/\s+/).length * 0.3;
}

/** Header rows from bold styling when the PDF tells us, else from content. */
function splitTable(grid: string[][], boldRows: number): { header: string[][]; rows: string[][] } {
  if (boldRows > 0 && boldRows < grid.length)
    return { header: grid.slice(0, boldRows), rows: grid.slice(boldRows) };
  return splitHeader(grid);
}

/** Approximate top of a block: the y of the first line whose text starts the block. */
function blockTop(block: Block, lines: Line[]): number {
  const probe =
    block.kind === 'heading' || block.kind === 'paragraph'
      ? block.text.slice(0, 20)
      : block.kind === 'list'
        ? (block.items[0] ?? '').slice(0, 20)
        : block.kind === 'table'
          ? ([...(block.header[0] ?? []), ...(block.rows[0] ?? [])][0] ?? '').slice(0, 20)
          : '';
  const line = probe ? lines.find((l) => l.text.includes(probe)) : undefined;
  return line?.y ?? Number.MAX_SAFE_INTEGER;
}

/** A table that continues on the next page (same column count, no header repeated) is joined. */
function mergeTablesAcrossPages(blocks: Block[]): void {
  for (let i = blocks.length - 1; i > 0; i--) {
    const cur = blocks[i];
    const prev = blocks[i - 1];
    if (cur?.kind !== 'table' || prev?.kind !== 'table') continue;
    const prevEnd = prev.locEnd?.page ?? prev.loc.page;
    if (cur.loc.page === undefined || prevEnd === undefined || cur.loc.page !== prevEnd + 1)
      continue;
    const width = (t: typeof cur) => t.header[0]?.length ?? t.rows[0]?.length ?? 0;
    if (width(cur) !== width(prev)) continue;
    const repeatedHeader =
      cur.header.length > 0 && JSON.stringify(cur.header) === JSON.stringify(prev.header);
    prev.rows.push(...(repeatedHeader || cur.header.length === 0 ? [] : cur.header), ...cur.rows);
    prev.locEnd = { page: cur.loc.page };
    blocks.splice(i, 1);
  }
}

/** "Table 3: Revenue by region" right before a table becomes its caption. */
function attachCaptions(blocks: Block[]): void {
  for (let i = 1; i < blocks.length; i++) {
    const cur = blocks[i];
    const prev = blocks[i - 1];
    if (
      cur?.kind === 'table' &&
      prev?.kind === 'paragraph' &&
      /^(table|tab\.)\s*\d+/i.test(prev.text) &&
      prev.text.length <= 200
    ) {
      cur.caption = prev.text;
      blocks.splice(i - 1, 1);
      i--;
    }
  }
}
