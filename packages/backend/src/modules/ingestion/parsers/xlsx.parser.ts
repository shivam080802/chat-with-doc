import ExcelJS from 'exceljs';
import type { IngestionWarning } from '../../documents/document-version.entity.js';
import type { Block, DocumentParser } from '../parsed-document.js';
import { ParseError } from '../parsed-document.js';
import { splitHeader, tidyGrid } from './table-utils.js';

function cellText(cell: ExcelJS.Cell): string {
  // Merged cells repeat their master's value so every row keeps its label.
  const source = cell.isMerged && cell.master ? cell.master : cell;
  const value = source.value;
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if ('richText' in value) return value.richText.map((r) => r.text).join('');
    if ('formula' in value || 'sharedFormula' in value) {
      const result = (value as ExcelJS.CellFormulaValue).result;
      if (result instanceof Date) return result.toISOString().slice(0, 10);
      if (result && typeof result === 'object' && 'error' in result) return '';
      if (result === undefined || result === null) {
        // No cached value (the file was written by a tool that does not calculate): the formula.
        const formula = (value as ExcelJS.CellFormulaValue).formula;
        return formula ? `=${formula}` : '';
      }
      return String(result);
    }
    if ('text' in value) return String(value.text);
    if ('error' in value) return '';
  }
  return source.text ?? String(value);
}

/** Splits a sheet into tables at fully empty rows (sheets often stack several tables). */
function splitRegions(rows: { rowNo: number; cells: string[] }[]) {
  const regions: { rowNo: number; cells: string[] }[][] = [];
  let current: { rowNo: number; cells: string[] }[] = [];
  for (const row of rows) {
    if (row.cells.every((c) => !c.trim())) {
      if (current.length) regions.push(current);
      current = [];
    } else {
      current.push(row);
    }
  }
  if (current.length) regions.push(current);
  return regions;
}

/**
 * XLSX via exceljs. Each visible sheet becomes a heading (the sheet name) followed by its
 * tables. Merged cells are filled from their master cell, formulas use their cached result,
 * dates are ISO formatted. A single-cell row above a table becomes its caption. Hidden sheets
 * are skipped; a cell budget bounds memory and index size.
 */
export const parseXlsx: DocumentParser = async ({ bytes, limits }) => {
  const workbook = new ExcelJS.Workbook();
  try {
    // exceljs declares its own `Buffer` (an ArrayBuffer); a copy of exactly these bytes satisfies it.
    await workbook.xlsx.load(bytes.slice().buffer);
  } catch {
    throw new ParseError(
      'UNREADABLE',
      'The spreadsheet could not be read. It may be damaged or password-protected.',
    );
  }

  const blocks: Block[] = [];
  const warnings: IngestionWarning[] = [];
  let cellBudget = limits.maxCells;
  let truncated = false;
  let hidden = 0;

  for (const sheet of workbook.worksheets) {
    if (sheet.state !== 'visible') {
      hidden++;
      continue;
    }
    if (cellBudget <= 0) {
      truncated = true;
      break;
    }
    const rows: { rowNo: number; cells: string[] }[] = [];
    sheet.eachRow({ includeEmpty: true }, (row, rowNo) => {
      if (cellBudget <= 0) {
        truncated = true;
        return;
      }
      const cells: string[] = [];
      for (let col = 1; col <= sheet.columnCount; col++)
        cells[col - 1] = cellText(row.getCell(col));
      cellBudget -= cells.length;
      rows.push({ rowNo, cells });
    });

    const regions = splitRegions(rows).filter((r) => r.length > 0);
    if (regions.length === 0) continue;
    blocks.push({ kind: 'heading', level: 1, text: sheet.name, loc: { sheet: sheet.name } });

    for (const region of regions) {
      let body = region;
      let caption: string | undefined;
      const firstFilled = region[0]?.cells.filter((c) => c.trim()) ?? [];
      // A lone title row (possibly merged across the table) above the data.
      if (region.length > 2 && (firstFilled.length === 1 || new Set(firstFilled).size === 1)) {
        caption = firstFilled[0];
        body = region.slice(1);
      }
      const grid = tidyGrid(body.map((r) => r.cells));
      if (grid.length === 0) continue;
      if (grid.length === 1 && (grid[0]?.length ?? 0) <= 2) {
        // A note or a key/value line, not a table.
        blocks.push({
          kind: 'paragraph',
          text: (grid[0] ?? []).join(': '),
          loc: { sheet: sheet.name, row: body[0]?.rowNo },
        });
        continue;
      }
      const { header, rows: dataRows } = splitHeader(grid);
      blocks.push({
        kind: 'table',
        caption,
        header,
        rows: dataRows,
        loc: { sheet: sheet.name, row: body[0]?.rowNo },
        locEnd: { sheet: sheet.name, row: body.at(-1)?.rowNo },
      });
    }
  }

  if (blocks.length === 0) throw new ParseError('EMPTY', 'The spreadsheet has no data.');
  if (truncated) {
    warnings.push({
      code: 'TRUNCATED',
      message: 'The workbook is very large; only the first part was indexed.',
    });
  }
  if (hidden) {
    warnings.push({ code: 'HIDDEN_SHEETS', message: `${hidden} hidden sheet(s) were skipped.` });
  }
  return {
    format: 'xlsx',
    title: workbook.title || undefined,
    blocks,
    warnings,
    parser: 'xlsx@1',
  };
};
