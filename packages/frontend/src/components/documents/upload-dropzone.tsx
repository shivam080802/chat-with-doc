import { UploadIcon } from 'lucide-react';

interface UploadDropzoneProps {
  /** Phase 2 enables uploads. Until then the dropzone is shown but inert. */
  disabled?: boolean;
  /** Short description of what is accepted, e.g. "PDF, TXT or MD up to 50 MB". */
  hint?: string;
}

export function UploadDropzone({
  disabled = true,
  hint = 'PDF, TXT or MD up to 50 MB',
}: UploadDropzoneProps) {
  return (
    <div
      aria-disabled={disabled}
      className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-8 text-center aria-disabled:opacity-60"
    >
      <UploadIcon className="size-6 text-muted-foreground" aria-hidden />
      <p className="text-sm font-medium">Drop files here to upload</p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
