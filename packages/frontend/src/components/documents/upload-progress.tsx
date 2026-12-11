'use client';

import { CheckCircle2Icon, Loader2Icon, XCircleIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import type { UploadItem } from '@/features/documents/hooks';

/** Per-file upload rows: progress while sending, then done or the reason it failed. */
export function UploadProgress({
  items,
  onDismiss,
}: {
  items: UploadItem[];
  onDismiss: (key: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="space-y-2" aria-label="Uploads">
      {items.map((item) => (
        <li key={item.key} className="flex items-center gap-3 rounded-lg border p-3 text-sm">
          {item.state === 'error' ? (
            <XCircleIcon className="size-4 shrink-0 text-destructive" aria-hidden />
          ) : item.state === 'done' ? (
            <CheckCircle2Icon className="size-4 shrink-0 text-primary" aria-hidden />
          ) : (
            <Loader2Icon
              className="size-4 shrink-0 animate-spin text-muted-foreground"
              aria-hidden
            />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <p className="truncate font-medium">{item.name}</p>
            {item.state === 'error' ? (
              <p className="text-xs text-destructive" role="alert">
                {item.error}{' '}
                {item.documentId ? (
                  <Link
                    href={`/documents/${item.documentId}`}
                    className="underline underline-offset-2"
                  >
                    Open the existing document
                  </Link>
                ) : null}
              </p>
            ) : item.state === 'done' ? (
              <p className="text-xs text-muted-foreground">Uploaded. Processing has started.</p>
            ) : (
              <div
                className="h-1.5 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label={`Uploading ${item.name}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(item.progress * 100)}
              >
                <div
                  className="h-full bg-primary transition-[width]"
                  style={{ width: `${item.progress * 100}%` }}
                />
              </div>
            )}
          </div>
          {item.state === 'error' ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Dismiss ${item.name}`}
              onClick={() => onDismiss(item.key)}
            >
              <XIcon />
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
