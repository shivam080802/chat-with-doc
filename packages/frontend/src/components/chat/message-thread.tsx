'use client';

import {
  AlertCircleIcon,
  Loader2Icon,
  RotateCcwIcon,
  SearchXIcon,
  SquareIcon,
  XIcon,
} from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { AnswerContent } from '@/components/chat/answer-content';
import { CitationChip, CitationMarker } from '@/components/chat/citation-chip';
import { Button } from '@/components/ui/button';
import type { Draft } from '@/features/chat/hooks';
import { cn } from '@/lib/utils';
import type { AnswerStage, Citation, Message } from '@/lib/types';

const STAGE_LABEL: Record<AnswerStage, string> = {
  rewriting: 'Reading the conversation…',
  searching: 'Searching your documents…',
  generating: 'Writing the answer…',
};

/** Citations in the order their markers first appear in the text. */
function citedInText(text: string, sources: Citation[]): Citation[] {
  const byN = new Map(sources.map((s) => [s.n, s]));
  const seen = new Set<number>();
  const out: Citation[] = [];
  for (const match of text.matchAll(/\[(\d+)\]/g)) {
    const n = Number(match[1]);
    const source = byN.get(n);
    if (source && !seen.has(n)) {
      seen.add(n);
      out.push(source);
    }
  }
  return out;
}

function Sources({ citations, onOpen }: { citations: Citation[]; onOpen?: (n: number) => void }) {
  if (citations.length === 0) return null;
  return (
    <div className="mt-3 space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">Sources</p>
      <ul className="flex flex-wrap gap-1.5">
        {citations.map((c) => (
          <li key={c.n} className="max-w-full">
            <CitationChip citation={c} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Answer({
  text,
  citations,
  onOpen,
}: {
  text: string;
  citations: Citation[];
  onOpen?: (n: number) => void;
}) {
  const byN = new Map(citations.map((c) => [c.n, c]));
  return (
    <AnswerContent
      text={text}
      renderCitation={(n) => <CitationMarker n={n} citation={byN.get(n)} onOpen={onOpen} />}
    />
  );
}

function AssistantMessage({
  message,
  onOpenSource,
}: {
  message: Message;
  onOpenSource: (messageId: string, n: number) => void;
}) {
  const open = (n: number) => onOpenSource(message.id, n);
  if (message.status === 'abstained') {
    // Not found in the documents: an explicit state, never a confident-looking answer.
    return (
      <div>
        <div className="flex items-start gap-2 text-muted-foreground">
          <SearchXIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <Answer text={message.content} citations={message.citations} onOpen={open} />
          </div>
        </div>
        <Sources citations={message.citations} onOpen={open} />
      </div>
    );
  }
  return (
    <div>
      <Answer text={message.content} citations={message.citations} onOpen={open} />
      {message.status === 'interrupted' ? (
        <p className="mt-2 text-xs text-muted-foreground">Stopped before the answer finished.</p>
      ) : null}
      {message.truncated ? (
        <p className="mt-2 text-xs text-muted-foreground">
          The answer was cut short. Ask a narrower question for the rest.
        </p>
      ) : null}
      <Sources citations={message.citations} onOpen={open} />
    </div>
  );
}

function Bubble({ role, children }: { role: 'user' | 'assistant'; children: ReactNode }) {
  return (
    <li className={cn('flex', role === 'user' && 'justify-end')}>
      <div
        className={cn(
          'max-w-[85%] min-w-0 rounded-2xl px-4 py-2.5',
          role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-muted',
        )}
      >
        {children}
      </div>
    </li>
  );
}

function DraftAnswer({
  draft,
  onRetry,
  onDismiss,
}: {
  draft: Draft;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  if (draft.error && !draft.text) {
    return (
      <div role="alert" className="space-y-2">
        <p className="flex items-start gap-2 text-sm text-destructive">
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{draft.error.message}</span>
        </p>
        <div className="flex gap-2">
          {draft.error.retryable ? (
            <Button size="sm" variant="outline" onClick={onRetry}>
              <RotateCcwIcon /> Try again
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            <XIcon /> Dismiss
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div aria-live="polite" aria-busy={!draft.stopped}>
      {draft.text ? (
        <Answer text={draft.text} citations={draft.sources} />
      ) : draft.stopped ? null : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2Icon className="size-4 animate-spin" aria-hidden />
          {draft.stage ? STAGE_LABEL[draft.stage] : 'Sending…'}
        </p>
      )}
      {draft.stopped ? (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <SquareIcon className="size-3" aria-hidden /> Stopped.
        </p>
      ) : null}
      <Sources citations={citedInText(draft.text, draft.sources)} />
    </div>
  );
}

export function MessageThread({
  messages,
  draft,
  onOpenSource,
  onRetry,
  onDismiss,
}: {
  messages: Message[];
  draft: Draft | null;
  onOpenSource: (messageId: string, n: number) => void;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const draftLength = draft?.text.length ?? -1;

  // Follow new content, unless the user has scrolled up to read.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (nearBottom || draftLength <= 0) end.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, draftLength]);

  if (messages.length === 0 && !draft) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-1 p-8 text-center">
        <p className="text-sm font-medium">Ask a question about your documents</p>
        <p className="text-sm text-muted-foreground">
          Every answer shows the sources it came from. Follow-up questions keep the context.
        </p>
      </div>
    );
  }

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
      <ol className="space-y-4 p-4" aria-label="Messages">
        {messages.map((message) => (
          <Bubble key={message.id} role={message.role}>
            {message.role === 'user' ? (
              <p className="text-sm whitespace-pre-wrap">{message.content}</p>
            ) : (
              <AssistantMessage message={message} onOpenSource={onOpenSource} />
            )}
          </Bubble>
        ))}
        {draft && !draft.saved ? (
          <Bubble role="user">
            <p className="text-sm whitespace-pre-wrap">{draft.question}</p>
          </Bubble>
        ) : null}
        {draft ? (
          <Bubble role="assistant">
            <DraftAnswer draft={draft} onRetry={onRetry} onDismiss={onDismiss} />
          </Bubble>
        ) : null}
      </ol>
      <div ref={end} />
    </div>
  );
}
