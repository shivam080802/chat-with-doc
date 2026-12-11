/**
 * Renders table blocks as chunk text. Two forms:
 *
 * - Markdown pipe table (header row, separator, rows): compact and readable for narrow tables.
 * - Record form, one row per line: "Region: EMEA · Q1: 1.2 · Q2: 1.4". Used for wide tables
 *   and spreadsheets, where a value far from its header in a pipe table loses its meaning for
 *   embedding and keyword search.
 */

const clean = (cell: string) => cell.replace(/\s+/g, ' ').trim();
const escapePipe = (cell: string) => clean(cell).replace(/\|/g, '\\|');

/**
 * One label per column from (possibly several) header rows: grouped labels ("2026" over
 * "Q1 Q2") spread right over the columns below them, then each column joins its labels top to
 * bottom: "2026 Q1". Column 0 never spreads (it labels the row headings, not a group).
 */
export function columnLabels(header: string[][], width: number): string[] {
  const rows = header.map((r) => Array.from({ length: width }, (_, c) => clean(r[c] ?? '')));
  // A label spreads only into columns that have labels below it and none above it (a column
  // already under another group label keeps that one).
  const original = rows.map((r) => [...r]);
  for (let r = 0; r < rows.length - 1; r++) {
    const row = rows[r]!;
    const below = (c: number) => original.slice(r + 1).some((lower) => lower[c]);
    const above = (c: number) => original.slice(0, r).some((upper) => upper[c]);
    // Only a group row spreads: the rows below it label more columns than it does.
    const own = original[r]!.filter(Boolean).length;
    const under = Array.from({ length: width }, (_, c) => c).filter(below).length;
    if (own >= under) continue;
    let carry = '';
    for (let c = 0; c < width; c++) {
      if (original[r]![c]) carry = c > 0 ? original[r]![c]! : '';
      else if (carry && below(c) && !above(c)) row[c] = carry;
      else if (above(c)) carry = '';
    }
  }
  return Array.from({ length: width }, (_, c) => {
    const parts: string[] = [];
    for (const row of rows) {
      const value = row[c];
      if (value && parts.at(-1) !== value) parts.push(value);
    }
    return parts.join(' ');
  });
}

/** Markdown pipe table. A table without a header is written as bare pipe rows. */
export function renderMarkdown(labels: string[] | null, rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.map(escapePipe).join(' | ')} |`;
  const body = rows.map(line);
  if (!labels || labels.every((l) => !l)) return body.join('\n');
  return [line(labels), `| ${labels.map(() => '---').join(' | ')} |`, ...body].join('\n');
}

/** Record form: "Label: value · Label: value", empty cells skipped, one row per line. */
export function renderRecord(labels: string[] | null, row: string[]): string {
  const filled = row.filter((c) => clean(c));
  if (filled.length === 1 && clean(row[0] ?? '')) return clean(row[0]!); // a section row: "Assets"
  const parts: string[] = [];
  row.forEach((cell, c) => {
    const value = clean(cell);
    if (!value) return;
    const label = labels?.[c];
    parts.push(label && label !== value ? `${label}: ${value}` : value);
  });
  return parts.join(' · ');
}
