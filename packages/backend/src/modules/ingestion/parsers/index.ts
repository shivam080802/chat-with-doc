import type { DocumentFormat } from '../../documents/document-version.entity.js';
import type { DocumentParser } from '../parsed-document.js';
import { parseCsv } from './csv.parser.js';
import { parseDocx } from './docx.parser.js';
import { parseMarkdown } from './markdown.parser.js';
import { parsePdf } from './pdf.parser.js';
import { parseText } from './text.parser.js';
import { parseXlsx } from './xlsx.parser.js';

/** One parser per format. Adding a format = one parser + one entry here + detection in `file-type.ts`. */
export const parsers: Record<DocumentFormat, DocumentParser> = {
  pdf: parsePdf,
  docx: parseDocx,
  md: parseMarkdown,
  txt: parseText,
  csv: parseCsv,
  xlsx: parseXlsx,
};
