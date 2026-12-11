/**
 * What the upload accepts. Mirrors the API (`modules/documents/file-type.ts` and
 * `MAX_UPLOAD_MB`); the API enforces it, this only gives quick feedback before uploading.
 */
export const ACCEPTED_EXTENSIONS = ['pdf', 'docx', 'xlsx', 'csv', 'md', 'markdown', 'txt'] as const;
export const ACCEPT_ATTRIBUTE = ACCEPTED_EXTENSIONS.map((ext) => `.${ext}`).join(',');
export const MAX_UPLOAD_MB = 50;
export const ACCEPTED_LABEL = `PDF, Word (.docx), Excel (.xlsx), CSV, Markdown or text, up to ${MAX_UPLOAD_MB} MB`;

const LEGACY: Record<string, string> = {
  doc: 'Legacy Word files (.doc) are not supported. Save as .docx first.',
  xls: 'Legacy Excel files (.xls) are not supported. Save as .xlsx first.',
};

/** A reason the file cannot be uploaded, or null when it looks fine. */
export function checkFile(file: File): string | null {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(file.name)?.[1] ?? '').toLowerCase();
  if (LEGACY[ext]) return LEGACY[ext];
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(ext))
    return `Unsupported file type. Accepted: ${ACCEPTED_LABEL}.`;
  if (file.size === 0) return 'The file is empty.';
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return `Files can be at most ${MAX_UPLOAD_MB} MB.`;
  return null;
}

export const isProcessing = (status: string) =>
  status === 'uploaded' || status === 'parsing' || status === 'embedding';
