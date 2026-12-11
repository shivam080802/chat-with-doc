import { fileTypeFromBuffer } from 'file-type';
import type { DocumentFormat } from './document-version.entity.js';

/**
 * Accepted uploads. The extension says what the user claims; the first bytes must agree:
 * magic bytes for PDF and the Office zips, a text check for TXT / Markdown / CSV.
 */
export const EXTENSIONS: Record<string, DocumentFormat> = {
  pdf: 'pdf',
  docx: 'docx',
  xlsx: 'xlsx',
  md: 'md',
  markdown: 'md',
  txt: 'txt',
  csv: 'csv',
};

const LEGACY: Record<string, string> = {
  doc: 'Legacy Word files (.doc) are not supported. Save the file as .docx and upload it again.',
  xls: 'Legacy Excel files (.xls) are not supported. Save the file as .xlsx and upload it again.',
};

const TEXT_MIME: Record<string, string> = {
  md: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
};

/** How many leading bytes the check needs (Office zips list their parts near the start). */
export const SNIFF_BYTES = 256 * 1024;

export type Detection =
  { ok: true; format: DocumentFormat; mime: string } | { ok: false; message: string };

export const extensionOf = (filename: string) =>
  (/\.([A-Za-z0-9]+)$/.exec(filename)?.[1] ?? '').toLowerCase();

/** Checks the extension before any byte is read. */
export function checkExtension(filename: string): Detection | null {
  const ext = extensionOf(filename);
  if (LEGACY[ext]) return { ok: false, message: LEGACY[ext] };
  if (!EXTENSIONS[ext])
    return {
      ok: false,
      message: 'Unsupported file type. Upload PDF, DOCX, XLSX, CSV, Markdown or text files.',
    };
  return null;
}

/** Text: no NUL bytes (unless UTF-16 with a byte-order mark) and few control characters. */
function looksLikeText(head: Uint8Array): boolean {
  if (head.length === 0) return false;
  const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
  if (utf16) return true;
  let control = 0;
  for (const b of head) {
    if (b === 0) return false;
    if (b < 9 || (b > 13 && b < 32)) control++;
  }
  return control <= head.length * 0.01;
}

export async function detectFormat(filename: string, head: Uint8Array): Promise<Detection> {
  const early = checkExtension(filename);
  if (early) return early;
  const ext = extensionOf(filename);
  const format = EXTENSIONS[ext]!;
  const mismatch: Detection = {
    ok: false,
    message: `The file content does not match its .${ext} extension.`,
  };
  const sniffed = await fileTypeFromBuffer(head).catch(() => undefined);

  switch (format) {
    case 'pdf':
      return sniffed?.ext === 'pdf' ? { ok: true, format, mime: sniffed.mime } : mismatch;
    case 'docx':
    case 'xlsx':
      // A generic zip result means the parts list was past the sniffed window: the parser decides.
      if (sniffed?.ext === format) return { ok: true, format, mime: sniffed.mime };
      return sniffed?.ext === 'zip' ? { ok: true, format, mime: 'application/zip' } : mismatch;
    default:
      return !sniffed && looksLikeText(head)
        ? { ok: true, format, mime: TEXT_MIME[format] ?? 'text/plain' }
        : mismatch;
  }
}
