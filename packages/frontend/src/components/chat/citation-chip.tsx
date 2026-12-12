import { FileTextIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Citation } from '@/lib/types';

export function pagesLabel(c: Pick<Citation, 'pageStart' | 'pageEnd'>): string | null {
  if (c.pageStart == null) return null;
  return c.pageEnd != null && c.pageEnd !== c.pageStart
    ? `pp. ${c.pageStart}–${c.pageEnd}`
    : `p. ${c.pageStart}`;
}

/** One source behind an answer: document, version and page. Opens the cited passage. */
export function CitationChip({
  citation,
  onOpen,
}: {
  citation: Citation;
  onOpen?: (n: number) => void;
}) {
  const pages = pagesLabel(citation);
  const label = citation.available
    ? `Source ${citation.n}: ${citation.documentTitle}, version ${citation.versionNo}${pages ? `, ${pages}` : ''}`
    : `Source ${citation.n} is no longer available`;
  return (
    <button
      type="button"
      onClick={onOpen ? () => onOpen(citation.n) : undefined}
      disabled={!onOpen || !citation.available}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-left text-xs',
        'transition-colors enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        'disabled:cursor-default',
        !citation.available && 'opacity-60',
      )}
    >
      <span className="font-medium">[{citation.n}]</span>
      <FileTextIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      <span className="truncate">
        {citation.available ? citation.documentTitle : 'Source removed'}
      </span>
      {citation.available ? (
        <span className="shrink-0 text-muted-foreground">
          v{citation.versionNo}
          {pages ? ` · ${pages}` : ''}
          {citation.isCurrentVersion ? '' : ' · older version'}
        </span>
      ) : null}
    </button>
  );
}

/** The inline `[n]` marker inside answer text. */
export function CitationMarker({
  n,
  citation,
  onOpen,
}: {
  n: number;
  citation?: Citation;
  onOpen?: (n: number) => void;
}) {
  if (!citation) return null; // invalid markers are dropped
  return (
    <button
      type="button"
      onClick={onOpen ? () => onOpen(n) : undefined}
      disabled={!onOpen || !citation.available}
      title={citation.documentTitle ?? 'Source removed'}
      aria-label={`Source ${n}`}
      className="mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded bg-primary/10 px-1 align-text-top text-[0.65rem] font-semibold text-primary enabled:hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {n}
    </button>
  );
}
