'use client';

import { AlertTriangleIcon, FileTextIcon } from 'lucide-react';
import Link from 'next/link';
import { DeleteDocumentButton } from '@/components/documents/delete-document-button';
import { StatusBadge } from '@/components/documents/status-badge';
import { versionFacts } from '@/components/documents/format';
import type { DocumentSummary } from '@/lib/types';

export function DocumentList({ documents }: { documents: DocumentSummary[] }) {
  if (documents.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border p-10 text-center">
        <FileTextIcon className="size-6 text-muted-foreground" aria-hidden />
        <p className="text-sm font-medium">No documents yet</p>
        <p className="text-sm text-muted-foreground">
          Upload a document to start asking questions about it.
        </p>
      </div>
    );
  }

  return (
    <ul className="divide-y rounded-xl border">
      {documents.map((doc) => {
        const latest = doc.latestVersion;
        return (
          <li key={doc.id} className="flex items-start justify-between gap-4 p-4">
            <div className="min-w-0 space-y-1">
              <Link
                href={`/documents/${doc.id}`}
                className="block truncate text-sm font-medium underline-offset-2 hover:underline focus-visible:underline"
              >
                {doc.title}
              </Link>
              <p className="text-xs text-muted-foreground">
                {doc.currentVersion ? `Current: v${doc.currentVersion.versionNo} · ` : ''}
                {versionFacts(latest)}
              </p>
              {latest.error ? (
                <p className="text-xs text-destructive">{latest.error.message}</p>
              ) : null}
              {latest.warnings.map((warning) => (
                <p
                  key={warning.code}
                  className="flex items-center gap-1 text-xs text-muted-foreground"
                >
                  <AlertTriangleIcon className="size-3 shrink-0" aria-hidden />
                  {warning.message}
                </p>
              ))}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <StatusBadge status={latest.status} />
              <DeleteDocumentButton documentId={doc.id} title={doc.title} compact />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
