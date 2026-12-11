'use client';

import { Loader2Icon, PaperclipIcon, SendIcon, XIcon } from 'lucide-react';
import { useRef } from 'react';
import { StatusBadge } from '@/components/documents/status-badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ACCEPT_ATTRIBUTE } from '@/features/documents/constants';
import { useDocuments, useUploads } from '@/features/documents/hooks';

interface ComposerProps {
  /** Phase 4 enables sending questions. Attaching documents works now. */
  sendDisabled?: boolean;
}

export function Composer({ sendDisabled = true }: ComposerProps) {
  const input = useRef<HTMLInputElement>(null);
  // Attachments stay visible with their live processing status.
  const uploads = useUploads({ autoDismiss: false });
  const documents = useDocuments();
  const statusOf = (documentId?: string) =>
    documentId ? documents.data?.find((d) => d.id === documentId)?.latestVersion.status : undefined;

  return (
    <div className="space-y-2 border-t p-3">
      {uploads.items.length ? (
        <ul className="flex flex-wrap gap-2" aria-label="Attachments">
          {uploads.items.map((item) => {
            const status = statusOf(item.documentId);
            return (
              <li
                key={item.key}
                className="flex max-w-xs items-center gap-2 rounded-md border px-2 py-1 text-xs"
              >
                {item.state === 'uploading' || item.state === 'queued' ? (
                  <Loader2Icon className="size-3 shrink-0 animate-spin" aria-hidden />
                ) : null}
                <span className="truncate" title={item.error ?? item.name}>
                  {item.name}
                </span>
                {item.state === 'error' ? (
                  <span className="text-destructive">{item.error}</span>
                ) : status ? (
                  <StatusBadge status={status} />
                ) : item.state === 'uploading' ? (
                  <span className="text-muted-foreground">{Math.round(item.progress * 100)}%</span>
                ) : null}
                {item.state === 'error' || item.state === 'done' ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Dismiss ${item.name}`}
                    onClick={() => uploads.dismiss(item.key)}
                  >
                    <XIcon />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="flex items-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Upload a document"
          onClick={() => input.current?.click()}
        >
          <PaperclipIcon />
        </Button>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT_ATTRIBUTE}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(event) => {
            if (event.target.files?.length) uploads.add([...event.target.files]);
            event.target.value = '';
          }}
        />
        <Textarea
          aria-label="Message"
          placeholder="Ask about your documents…"
          rows={1}
          disabled={sendDisabled}
          className="min-h-9 resize-none"
        />
        <Button type="button" size="icon" disabled={sendDisabled} aria-label="Send message">
          <SendIcon />
        </Button>
      </div>
    </div>
  );
}
