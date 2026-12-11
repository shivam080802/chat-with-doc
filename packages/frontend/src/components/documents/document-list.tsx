import { FileTextIcon } from 'lucide-react';
import { StatusBadge } from '@/components/documents/status-badge';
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
      {documents.map((doc) => (
        <li key={doc.id} className="flex items-center justify-between gap-4 p-4">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{doc.title}</p>
            <p className="text-xs text-muted-foreground">
              {doc.currentVersion ? `Current: v${doc.currentVersion.versionNo}` : 'Not ready yet'}
              {doc.latestVersion.id !== doc.currentVersion?.id
                ? ` · v${doc.latestVersion.versionNo} ${doc.latestVersion.status === 'failed' ? 'failed' : 'processing'}`
                : ''}
            </p>
          </div>
          <StatusBadge status={doc.latestVersion.status} />
        </li>
      ))}
    </ul>
  );
}
