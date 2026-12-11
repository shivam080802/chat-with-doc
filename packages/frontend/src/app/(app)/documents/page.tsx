import type { Metadata } from 'next';
import { DocumentList } from '@/components/documents/document-list';
import { UploadDropzone } from '@/components/documents/upload-dropzone';

export const metadata: Metadata = { title: 'Documents' };

export default function DocumentsPage() {
  // Phase 2 loads the user's documents from the API.
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
        <p className="text-sm text-muted-foreground">
          Upload documents, then ask questions about them in Chat.
        </p>
      </div>
      <UploadDropzone />
      <DocumentList documents={[]} />
    </div>
  );
}
