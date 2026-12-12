'use client';

import { Loader2Icon, PaperclipIcon, SendIcon, SquareIcon, XIcon } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ACCEPT_ATTRIBUTE } from '@/features/documents/constants';
import { useUploads } from '@/features/documents/hooks';

const MAX_CHARS = 4000;

interface ComposerProps {
  /** Sends the question; the box is cleared at once (a failed answer offers its own retry). */
  onSend: (text: string) => void;
  onStop: () => void;
  /** An answer is being written: sending waits, stopping is offered. */
  busy: boolean;
  /** A file uploaded here (or a duplicate of one already uploaded) joins the chat. */
  onAttached: (documentId: string) => void;
  /** Why the chat cannot be asked yet (an attached document is not ready), or null. */
  blockedReason: string | null;
  /** The chat's attached documents, shown above the input. */
  attachments?: ReactNode;
}

export function Composer({
  onSend,
  onStop,
  busy,
  onAttached,
  blockedReason,
  attachments,
}: ComposerProps) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  // Chips show uploads in flight; once a file is uploaded it moves to the chat's header.
  const uploads = useUploads({ autoDismiss: false });
  const { dismiss } = uploads;
  const reported = useRef(new Set<string>());

  useEffect(() => {
    for (const item of uploads.items) {
      if (!item.documentId || reported.current.has(item.key)) continue;
      if (item.state !== 'done' && item.state !== 'error') continue;
      reported.current.add(item.key);
      if (item.state === 'error') {
        // A duplicate: the existing document is attached instead.
        toast.info(`“${item.name}” was already uploaded, so that document is attached.`);
      }
      onAttached(item.documentId);
      dismiss(item.key);
    }
  }, [uploads.items, onAttached, dismiss]);

  const uploading = uploads.items.filter(
    (item) => item.state === 'uploading' || item.state === 'queued',
  );
  const reason = uploading.length
    ? `Waiting for “${uploading[0]!.name}” to finish uploading…`
    : blockedReason;

  const trimmed = text.trim();
  const canSend = !busy && !reason && trimmed.length > 0 && trimmed.length <= MAX_CHARS;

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
      {attachments}
      {uploads.items.length ? (
        <ul className="flex flex-wrap gap-2" aria-label="Attachments">
          {uploads.items.map((item) => {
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
      <p className="text-xs text-muted-foreground empty:hidden" role="status" aria-live="polite">
        {reason}
      </p>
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
