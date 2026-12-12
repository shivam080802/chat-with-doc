'use client';

import { ExternalLinkIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { documentsApi } from '@/features/documents/api';
import { ApiError } from '@/lib/api';

/** Fetches a short-lived signed link and opens the original file in a new tab. */
export function OpenOriginalButton({
  documentId,
  versionId,
  label = 'Open original',
}: {
  documentId: string;
  /** A specific version's file; the current one when omitted. */
  versionId?: string;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    // Open the tab synchronously (popup blockers), then point it at the signed URL.
    const tab = window.open('', '_blank');
    setBusy(true);
    try {
      const url = await documentsApi.fileUrl(documentId, versionId);
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else {
        window.location.href = url;
      }
    } catch (error) {
      tab?.close();
      toast.error(error instanceof ApiError ? error.message : 'Could not open the file.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="outline" size="sm" onClick={open} disabled={busy}>
      <ExternalLinkIcon />
      {label}
    </Button>
  );
}
