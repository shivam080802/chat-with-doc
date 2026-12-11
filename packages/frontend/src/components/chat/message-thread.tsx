import { CitationChip } from '@/components/chat/citation-chip';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import type { Message } from '@/lib/types';

const NOT_FOUND = "I can't find that in your documents.";

function AssistantNotice({ message }: { message: Message }) {
  // An ungrounded answer is shown as the explicit "not found" state, never as a confident reply.
  if (!message.grounded || message.citations.length === 0) {
    return <p className="text-sm text-muted-foreground">{NOT_FOUND}</p>;
  }
  return (
    <>
      <p className="whitespace-pre-wrap text-sm">{message.content}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {message.citations.map((c) => (
          <CitationChip key={c.chunkId} citation={c} />
        ))}
      </div>
    </>
  );
}

export function MessageThread({ messages }: { messages: Message[] }) {
  if (messages.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-1 p-8 text-center">
        <p className="text-sm font-medium">Ask a question about your documents</p>
        <p className="text-sm text-muted-foreground">
          Every answer shows the sources it came from.
        </p>
      </div>
    );
  }

  return (
    <ScrollArea className="flex-1">
      <ol className="space-y-4 p-4">
        {messages.map((message) => (
          <li key={message.id} className={cn('flex', message.role === 'user' && 'justify-end')}>
            <div
              className={cn(
                'max-w-[85%] rounded-2xl px-4 py-2.5',
                message.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-muted',
              )}
            >
              {message.role === 'user' ? (
                <p className="whitespace-pre-wrap text-sm">{message.content}</p>
              ) : (
                <AssistantNotice message={message} />
              )}
            </div>
          </li>
        ))}
      </ol>
    </ScrollArea>
  );
}
