import Papa from 'papaparse';
import type { DocumentParser } from '../parsed-document.js';
import { ParseError } from '../parsed-document.js';
import { splitHeader, tidyGrid } from './table-utils.js';
import { decodeText } from './text.parser.js';

/**
 * CSV / TSV via papaparse: delimiter auto-detection (`,` `;` tab `|`), quoted fields with
 * embedded newlines, header detection, empty rows and columns dropped. One table block; the
 * chunker turns it into row groups with the header repeated.
 */
export const parseCsv: DocumentParser = async ({ bytes, filename, limits }) => {
  const text = decodeText(bytes);
  if (!text.trim()) throw new ParseError('EMPTY', 'The file is empty.');

  const result = Papa.parse<string[]>(text, {
    delimitersToGuess: [',', ';', '\t', '|'],
    skipEmptyLines: 'greedy',
  });
  const grid = tidyGrid(result.data);
  if (grid.length === 0) throw new ParseError('EMPTY', 'The file has no data rows.');

  const warnings = [];
  let rows = grid;
  const cells = grid.length * (grid[0]?.length ?? 0);
  if (cells > limits.maxCells) {
    const keep = Math.max(1, Math.floor(limits.maxCells / Math.max(1, grid[0]?.length ?? 1)));
    rows = grid.slice(0, keep);
    warnings.push({
      code: 'TRUNCATED',
      message: `Only the first ${keep.toLocaleString('en-US')} rows were indexed (the file is very large).`,
    });
  }
  const { header, rows: body } = splitHeader(rows);
  const sheet = filename.replace(/\.[^.]+$/, '');
  return {
    format: 'csv',
    blocks: [
      {
        kind: 'table',
        header,
        rows: body,
        loc: { sheet, row: 1 },
        locEnd: { sheet, row: rows.length },
      },
    ],
    warnings,
    parser: 'csv@1',
  };
};
