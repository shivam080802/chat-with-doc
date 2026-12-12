'use client';

import { FileTextIcon, XIcon } from 'lucide-react';
import { StatusBadge } from '@/components/documents/status-badge';
import { Button } from '@/components/ui/button';
import { attachmentState } from '@/features/chat/attachments';
import type { DocumentSummary } from '@/lib/types';

/**
 * What the chat searches: nothing is shown for "all documents"; attached documents appear as
 * chips that can be removed (removing the last one searches all documents again).
 */
export function AttachedDocuments({
  scope,
  documents,
  onRemove,
  onClear,
  disabled,
}: {
  /** The conversation's documents; null means all of the user's documents. */
  scope: string[] | null;
  documents: DocumentSummary[];
  onRemove: (documentId: string) => void;
  onClear: () => void;
  disabled?: boolean;
}) {
  if (scope === null) return null;

  if (scope.length === 0) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>The attached documents were deleted.</span>
        <Button type="button" variant="outline" size="xs" onClick={onClear} disabled={disabled}>
          Search all documents
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="text-xs text-muted-foreground">Searching</span>
      <ul className="flex min-w-0 flex-wrap gap-1.5" aria-label="Attached documents">
        {scope.map((id) => {
          const doc = documents.find((d) => d.id === id);
          const title = doc?.title ?? 'Document';
          const state = doc ? attachmentState(doc) : 'ready';
          return (
            <li
              key={id}
              className="flex max-w-56 items-center gap-1.5 rounded-md border py-0.5 pr-0.5 pl-2 text-xs"
            >
              <FileTextIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate" title={title}>
                {title}
              </span>
              {doc && state !== 'ready' ? <StatusBadge status={doc.latestVersion.status} /> : null}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${title} from this chat`}
                onClick={() => onRemove(id)}
                disabled={disabled}
              >
                <XIcon />
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
