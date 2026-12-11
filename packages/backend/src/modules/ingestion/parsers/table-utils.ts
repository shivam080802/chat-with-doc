import { isNumericLike, normalizeInline } from '../text-normalize.js';

/** Drops rows and columns that are empty everywhere, and pads ragged rows to the same width. */
export function tidyGrid(grid: string[][]): string[][] {
  const rows = grid
    .map((r) => r.map((c) => normalizeInline(c ?? '')))
    .filter((r) => r.some((c) => c));
  const width = Math.max(0, ...rows.map((r) => r.length));
  const keep: number[] = [];
  for (let col = 0; col < width; col++) {
    if (rows.some((r) => (r[col] ?? '') !== '')) keep.push(col);
  }
  return rows.map((r) => keep.map((col) => r[col] ?? ''));
}

// Years, quarters, halves, fiscal years and month names are labels in headers, not data.
const LABEL_NUMBER =
  /^(?:(?:19|20)\d{2}|q[1-4](?:\s+(?:19|20)\d{2})?|h[12]|fy\s?\d{2,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+\d{1,4})?)$/i;
const isDataValue = (cell: string) => isNumericLike(cell) && !LABEL_NUMBER.test(cell.trim());

/** True when some cell holds a data value (a number that is not a year, quarter or month). */
export const hasDataValues = (grid: string[][]) => grid.some((row) => row.some(isDataValue));

/**
 * How many leading rows form the header: rows without data values (years, quarters and month
 * names count as labels) above rows that have them. Up to three rows, so grouped headers like
 * "2025" over "Q1 Q2" are kept. Text-only tables get a one-row header when the first row is
 * a set of distinct labels.
 */
export function headerDepth(grid: string[][]): number {
  if (grid.length < 2) return 0;
  let depth = 0;
  while (depth < Math.min(3, grid.length - 1)) {
    const filled = (grid[depth] ?? []).filter((c) => c);
    if (filled.length === 0 || filled.some(isDataValue)) break;
    depth++;
  }
  const bodyHasData = grid.slice(depth).some((row) => row.some(isDataValue));
  if (depth > 0 && bodyHasData) {
    // A header row must label most columns (otherwise it is a title or a section row).
    const width = grid[0]?.length ?? 0;
    const labelled = new Set(
      grid.slice(0, depth).flatMap((row) => row.map((c, i) => (c ? i : -1)).filter((i) => i >= 0)),
    );
    if (labelled.size >= Math.ceil(width / 2)) return depth;
  }
  const first = grid[0] ?? [];
  const filled = first.filter((c) => c);
  if (
    filled.length === first.length &&
    filled.length >= 2 &&
    new Set(filled).size === filled.length &&
    !filled.some(isDataValue)
  ) {
    return 1;
  }
  return 0;
}

/** Splits a grid into header rows and body rows (see `headerDepth`). */
export function splitHeader(grid: string[][]): { header: string[][]; rows: string[][] } {
  const depth = headerDepth(grid);
  return { header: grid.slice(0, depth), rows: grid.slice(depth) };
}
