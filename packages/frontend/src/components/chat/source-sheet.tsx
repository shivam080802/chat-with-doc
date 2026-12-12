'use client';

import { AlertCircleIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { pagesLabel } from '@/components/chat/citation-chip';
import { ChunkText } from '@/components/documents/chunk-card';
import { Badge } from '@/components/ui/badge';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useMessageSources } from '@/features/chat/hooks';
import { cn } from '@/lib/utils';

/** The passages an answer cites, with the selected source scrolled into view. */
export function SourceSheet({
  conversationId,
  messageId,
  activeN,
  onClose,
}: {
  conversationId: string;
  messageId: string | null;
  activeN: number | null;
  onClose: () => void;
}) {
  const open = messageId !== null && activeN !== null;
  const sources = useMessageSources(conversationId, messageId ?? 'none', open);
  const active = useRef<HTMLElement>(null);

  useEffect(() => {
    if (open && sources.data) active.current?.scrollIntoView({ block: 'start' });
  }, [open, sources.data, activeN]);

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Sources</SheetTitle>
          <SheetDescription>The passages this answer was written from.</SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-4 overflow-y-auto px-4 pb-6">
          {sources.isPending ? (
            <div className="space-y-2">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : sources.isError ? (
            <p className="flex items-center gap-2 text-sm text-destructive">
              <AlertCircleIcon className="size-4" aria-hidden /> {sources.error.message}
            </p>
          ) : (
            sources.data.map((source) => {
              const pages = pagesLabel(source);
              return (
                <section
                  key={source.n}
                  ref={source.n === activeN ? active : undefined}
                  aria-label={`Source ${source.n}`}
                  className={cn(
                    'scroll-mt-4 space-y-2 rounded-lg border p-3',
                    source.n === activeN && 'border-primary ring-1 ring-primary',
                  )}
                >
                  <header className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-semibold">[{source.n}]</span>
                    {source.available ? (
                      <Link
                        href={`/documents/${source.documentId}`}
                        className="font-medium hover:underline"
                      >
                        {source.documentTitle}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">This source was removed.</span>
                    )}
                    {source.available ? (
                      <Badge variant="outline">
                        v{source.versionNo}
                        {pages ? ` · ${pages}` : ''}
                      </Badge>
                    ) : null}
                    {source.available && !source.isCurrentVersion ? (
                      <Badge variant="secondary">Older version</Badge>
                    ) : null}
                  </header>
                  {source.sectionPath ? (
                    <p className="text-xs text-muted-foreground">{source.sectionPath}</p>
                  ) : null}
                  {source.passages.map((p) => (
                    <div key={p.chunkId} className="rounded-md bg-muted/50 p-2">
                      <ChunkText kind={p.kind} text={p.text} />
                    </div>
                  ))}
                </section>
              );
            })
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
