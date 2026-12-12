'use client';

import { Loader2Icon, UploadIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ACCEPT_ATTRIBUTE } from '@/features/documents/constants';
import { useUploads } from '@/features/documents/hooks';

/** Uploads a file as the next version of a document. */
export function UploadVersionButton({ documentId }: { documentId: string }) {
  const input = useRef<HTMLInputElement>(null);
  const uploads = useUploads({ documentId, autoDismiss: true });
  const active = uploads.items.find((i) => i.state === 'uploading' || i.state === 'queued');
  const failed = uploads.items.find((i) => i.state === 'error');
  const { dismiss } = uploads;

  useEffect(() => {
    if (!failed) return;
    toast.error(failed.error ?? 'Upload failed.');
    dismiss(failed.key);
  }, [failed, dismiss]);

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={Boolean(active)}
        onClick={() => input.current?.click()}
      >
        {active ? <Loader2Icon className="animate-spin" /> : <UploadIcon />}
        {active ? `Uploading ${Math.round(active.progress * 100)}%` : 'Upload new version'}
      </Button>
      <input
        ref={input}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) uploads.add([file]);
          event.target.value = '';
        }}
      />
    </>
  );
}
