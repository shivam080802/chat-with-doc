import type { Block, ParsedDocument } from '../ingestion/parsed-document.js';
import type { DocumentFormat } from './document-version.entity.js';

/** One block of a reading view, in document order. Plain text only: never HTML. */
export type PreviewBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; caption?: string; header: string[][]; rows: string[][] }
  | { kind: 'code'; text: string };

/** A sheet of a workbook, or the whole document for other formats (`name` null). */
export interface PreviewSection {
  name: string | null;
  blocks: PreviewBlock[];
}

export interface DocumentPreviewDto {
  versionId: string;
  versionNo: number;
  filename: string;
  format: DocumentFormat;
  /**
   * `file`: show the original bytes (`GET /documents/{id}/content`) in the browser's own
   * viewer (PDF). `blocks`: a reading view built by the same parser the search index uses.
   */
  mode: 'file' | 'blocks';
  sections: PreviewSection[];
  /** The reading view was cut at the size limit; the original file has the rest. */
  truncated: boolean;
}

/** Formats the browser can show as they are. */
export const FILE_PREVIEW_FORMATS: ReadonlySet<DocumentFormat> = new Set(['pdf']);

/** Characters of text a reading view carries at most (keeps the response a few MB). */
const MAX_PREVIEW_CHARS = 1_500_000;

function toPreviewBlock(block: Block): PreviewBlock {
  switch (block.kind) {
    case 'heading':
      return { kind: 'heading', level: block.level, text: block.text };
    case 'paragraph':
      return { kind: 'paragraph', text: block.text };
    case 'list':
      return { kind: 'list', ordered: block.ordered, items: block.items };
    case 'table':
      return {
        kind: 'table',
        ...(block.caption ? { caption: block.caption } : {}),
        header: block.header,
        rows: block.rows,
      };
    case 'code':
      return { kind: 'code', text: block.text };
  }
}

function size(block: PreviewBlock): number {
  switch (block.kind) {
    case 'list':
      return block.items.reduce((n, item) => n + item.length, 0);
    case 'table':
      return [...block.header, ...block.rows].reduce(
        (n, row) => n + row.reduce((m, cell) => m + cell.length + 1, 0),
        0,
      );
    default:
      return block.text.length;
  }
}

/**
 * The reading view of a parsed document: its blocks in order, grouped by sheet for
 * spreadsheets, cut at a size limit. Same parser as the index, so what the user reads here
 * is what search sees.
 */
export function buildPreview(parsed: ParsedDocument): {
  sections: PreviewSection[];
  truncated: boolean;
} {
  const sections: PreviewSection[] = [];
  let used = 0;
  let truncated = false;
  for (const block of parsed.blocks) {
    let preview = toPreviewBlock(block);
    const name = block.loc.sheet ?? null;
    let section = sections.at(-1);
    if (!section || section.name !== name) {
      section = { name, blocks: [] };
      sections.push(section);
    }
    // A sheet's own title heading repeats the tab the viewer already shows.
    if (
      preview.kind === 'heading' &&
      section.blocks.length === 0 &&
      name !== null &&
      preview.text === name
    ) {
      continue;
    }
    const cost = size(preview);
    if (used + cost > MAX_PREVIEW_CHARS) {
      truncated = true;
      // One huge table (a big sheet) still shows the rows that fit.
      if (preview.kind === 'table') {
        const rows: string[][] = [];
        let room = MAX_PREVIEW_CHARS - used - size({ ...preview, rows: [] });
        for (const row of preview.rows) {
          room -= row.reduce((m, cell) => m + cell.length + 1, 0);
          if (room < 0) break;
          rows.push(row);
        }
        if (rows.length) {
          preview = { ...preview, rows };
          section.blocks.push(preview);
        }
      }
      break;
    }
    used += cost;
    section.blocks.push(preview);
  }
  return { sections: sections.filter((s) => s.blocks.length > 0), truncated };
}
