'use client';

import { Loader2Icon, PaperclipIcon, SendIcon, SquareIcon, XIcon } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { StatusBadge } from '@/components/documents/status-badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ACCEPT_ATTRIBUTE, isProcessing } from '@/features/documents/constants';
import { useDocuments, useUploads } from '@/features/documents/hooks';

const MAX_CHARS = 4000;

interface ComposerProps {
  /** Sends the question; the box is cleared at once (a failed answer offers its own retry). */
  onSend: (text: string) => void;
  onStop: () => void;
  /** An answer is being written: sending waits, stopping is offered. */
  busy: boolean;
  /** A document attached here finished uploading (the chat may add it to its scope). */
  onUploaded?: (documentId: string) => void;
}

export function Composer({ onSend, onStop, busy, onUploaded }: ComposerProps) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  // Attachments stay visible with their live processing status.
  const uploads = useUploads({ autoDismiss: false });
  const documents = useDocuments();
  const statusOf = (documentId?: string) =>
    documentId ? documents.data?.find((d) => d.id === documentId)?.latestVersion.status : undefined;

  const reported = useRef(new Set<string>());
  useEffect(() => {
    for (const item of uploads.items) {
      if (item.documentId && !reported.current.has(item.documentId)) {
        reported.current.add(item.documentId);
        onUploaded?.(item.documentId);
      }
    }
  }, [uploads.items, onUploaded]);

  const processing = uploads.items.filter((item) => {
    const status = statusOf(item.documentId);
    return (
      item.state === 'uploading' || item.state === 'queued' || (status && isProcessing(status))
    );
  });

  const trimmed = text.trim();
  const canSend = !busy && trimmed.length > 0 && trimmed.length <= MAX_CHARS;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    onSend(trimmed);
    setText('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form onSubmit={submit} className="space-y-2 border-t p-3">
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
                    type="button"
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
      {processing.length ? (
        <p className="text-xs text-muted-foreground">
          Answers include an attached document once it is ready.
        </p>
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
          value={text}
          maxLength={MAX_CHARS}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          className="max-h-48 min-h-9 resize-none"
        />
        {busy ? (
          <Button type="button" size="icon" variant="outline" aria-label="Stop" onClick={onStop}>
            <SquareIcon />
          </Button>
        ) : (
          <Button type="submit" size="icon" disabled={!canSend} aria-label="Send message">
            <SendIcon />
          </Button>
        )}
      </div>
    </form>
  );
}
