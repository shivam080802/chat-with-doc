import type { DocumentFormat, IngestionWarning } from '../documents/document-version.entity.js';

/**
 * The contract between parsers and the chunker. Every parser, whatever the file type, returns
 * this shape; the chunker never sees the original format. Swapping a parser touches nothing else.
 */

/** Where a block came from. Pages for PDF, sheet/row for spreadsheets, line for text formats. */
export interface Loc {
  page?: number;
  sheet?: string;
  row?: number;
  line?: number;
}

export type Block =
  | { kind: 'heading'; level: number; text: string; loc: Loc }
  | { kind: 'paragraph'; text: string; loc: Loc }
  | { kind: 'list'; ordered: boolean; items: string[]; loc: Loc }
  | {
      kind: 'table';
      caption?: string;
      /** Header rows (usually one). Empty when the table has no recognisable header. */
      header: string[][];
      rows: string[][];
      loc: Loc;
      /** Last row's location when the table spans pages or many sheet rows. */
      locEnd?: Loc;
    }
  | { kind: 'code'; lang?: string; text: string; loc: Loc };

export interface ParsedDocument {
  format: DocumentFormat;
  /** From file metadata or the first top-level heading; the caller falls back to the filename. */
  title?: string;
  pageCount?: number;
  blocks: Block[];
  warnings: IngestionWarning[];
  /** Parser id and version, stored on the version (lets us re-ingest after parser upgrades). */
  parser: string;
}

/** A parse failure the user can act on. `code` is stored, `message` is shown. */
export class ParseError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ParseError';
  }
}

export interface ParserInput {
  bytes: Uint8Array;
  filename: string;
  limits: { maxPages: number; maxCells: number };
}

export type DocumentParser = (input: ParserInput) => Promise<ParsedDocument>;
