'use client';

import { AlertTriangleIcon, ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ChunkCard } from '@/components/documents/chunk-card';
import { DeleteDocumentButton } from '@/components/documents/delete-document-button';
import { DocumentPreview } from '@/components/documents/document-preview';
import { versionFacts } from '@/components/documents/format';
import { OpenOriginalButton } from '@/components/documents/open-original-button';
import { StatusBadge } from '@/components/documents/status-badge';
import { UploadVersionButton } from '@/components/documents/upload-version-button';
import { VersionHistory } from '@/components/documents/version-history';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { isProcessing } from '@/features/documents/constants';
import { useDocument, useDocumentChunks } from '@/features/documents/hooks';
import { ApiError } from '@/lib/api';

const VIEWS = [
  { key: 'preview', label: 'Preview' },
  { key: 'extracted', label: 'Extracted content' },
] as const;
type View = (typeof VIEWS)[number]['key'];

/** Document metadata, the document itself, and its extracted content (what search sees). */
export function DocumentDetailView({ id }: { id: string }) {
  const router = useRouter();
  const [view, setView] = useState<View>('preview');
  const document = useDocument(id);
  const versionId = document.data?.currentVersion?.id ?? null;
  const chunks = useDocumentChunks(id, versionId);

  if (document.isPending) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading document">
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (document.isError) {
    const notFound = document.error instanceof ApiError && document.error.status === 404;
    return (
      <div
        className="flex flex-col items-center gap-3 rounded-xl border p-8 text-center"
        role="alert"
      >
        <p className="text-sm">
          {notFound ? 'This document does not exist.' : 'Could not load this document.'}
        </p>
        <Button asChild variant="outline" size="sm">
          <Link href="/documents">Back to documents</Link>
        </Button>
      </div>
    );
  }

  const doc = document.data;
  const latest = doc.latestVersion;
  const current = doc.currentVersion;
  // A newer version may be processing (or have failed) while an older one still answers.
  const pendingNewer = current && latest.id !== current.id ? latest : null;
  // The file is stored from the moment it is uploaded, so even a version still processing
  // can be previewed; answers keep using the current one.
  const shown = current ?? latest;
  const items = chunks.data?.pages.flatMap((page) => page.items) ?? [];
  const total = chunks.data?.pages[0]?.total ?? 0;

  return (
    <div className="space-y-6">
      <Link
        href="/documents"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
      >
        <ArrowLeftIcon className="size-4" aria-hidden />
        Documents
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="truncate text-2xl font-semibold tracking-tight">{doc.title}</h1>
          <p className="text-sm text-muted-foreground">
            {(current ?? latest).filename} · v{(current ?? latest).versionNo} ·{' '}
            {versionFacts(current ?? latest)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={(current ?? latest).status} />
          <OpenOriginalButton documentId={doc.id} />
          <UploadVersionButton documentId={doc.id} />
          <DeleteDocumentButton
            documentId={doc.id}
            title={doc.title}
            onDeleted={() => router.replace('/documents')}
          />
        </div>
      </div>

      {pendingNewer && isProcessing(pendingNewer.status) ? (
        <p className="rounded-lg border p-3 text-sm text-muted-foreground" role="status">
          Version {pendingNewer.versionNo} is being processed. Answers keep using version{' '}
          {current?.versionNo} until it is ready.
        </p>
      ) : null}

      {latest.error ? (
        <p
          className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive"
          role="alert"
        >
          {latest.error.message}
        </p>
      ) : null}
      {latest.warnings.map((warning) => (
        <p
          key={warning.code}
          className="flex items-center gap-2 rounded-lg border p-3 text-sm text-muted-foreground"
        >
          <AlertTriangleIcon className="size-4 shrink-0" aria-hidden />
          {warning.message}
        </p>
      ))}

      <VersionHistory documentId={doc.id} versions={doc.versions} />

      <div role="tablist" aria-label="Document view" className="flex gap-1 border-b pb-2">
        {VIEWS.map((v) => (
          <Button
            key={v.key}
            role="tab"
            id={`view-tab-${v.key}`}
            aria-selected={view === v.key}
            aria-controls={`view-panel-${v.key}`}
            variant={view === v.key ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => setView(v.key)}
          >
            {v.label}
          </Button>
        ))}
      </div>

      {view === 'preview' ? (
        <section
          role="tabpanel"
          id="view-panel-preview"
          aria-labelledby="view-tab-preview"
          className="space-y-3"
        >
          <p className="text-sm text-muted-foreground">
            Version {shown.versionNo} · {shown.filename}
          </p>
          <DocumentPreview documentId={doc.id} versionId={shown.id} title={doc.title} />
        </section>
      ) : (
        <section
          role="tabpanel"
          id="view-panel-extracted"
          aria-labelledby="view-tab-extracted"
          className="space-y-3"
        >
          <p className="text-sm text-muted-foreground">
            How the current version was read and split for search
            {total ? ` (${total} chunks)` : ''}.
          </p>
          {!versionId ? (
            <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
              {isProcessing(latest.status)
                ? 'The document is still being processed…'
                : 'No content is available for this document.'}
            </p>
          ) : chunks.isPending ? (
            <Skeleton className="h-32 w-full" />
          ) : chunks.isError ? (
            <div className="flex items-center gap-3 rounded-lg border p-4 text-sm" role="alert">
              Could not load the content.
              <Button variant="outline" size="sm" onClick={() => void chunks.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <>
              {items.map((chunk) => (
                <ChunkCard key={chunk.id} chunk={chunk} />
              ))}
              {chunks.hasNextPage ? (
                <Button
                  variant="outline"
                  onClick={() => void chunks.fetchNextPage()}
                  disabled={chunks.isFetchingNextPage}
                  className="w-full"
                >
                  {chunks.isFetchingNextPage
                    ? 'Loading…'
                    : `Show more (${items.length} of ${total})`}
                </Button>
              ) : null}
            </>
          )}
        </section>
      )}
    </div>
  );
}
