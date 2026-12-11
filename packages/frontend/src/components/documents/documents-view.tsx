'use client';

import { DocumentList } from '@/components/documents/document-list';
import { UploadDropzone } from '@/components/documents/upload-dropzone';
import { UploadProgress } from '@/components/documents/upload-progress';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useDocuments, useUploads } from '@/features/documents/hooks';

/** Upload area, upload progress and the document list (refreshing while files process). */
export function DocumentsView() {
  const documents = useDocuments();
  const uploads = useUploads();

  return (
    <>
      <UploadDropzone onFiles={uploads.add} />
      <UploadProgress items={uploads.items} onDismiss={uploads.dismiss} />
      {documents.isPending ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading documents">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : documents.isError ? (
        <div
          className="flex flex-col items-center gap-3 rounded-xl border p-8 text-center"
          role="alert"
        >
          <p className="text-sm">{documents.error.message || 'Could not load your documents.'}</p>
          <Button variant="outline" size="sm" onClick={() => void documents.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <DocumentList documents={documents.data} />
      )}
    </>
  );
}
