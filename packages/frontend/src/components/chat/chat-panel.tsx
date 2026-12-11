import { Composer } from '@/components/chat/composer';
import { MessageThread } from '@/components/chat/message-thread';
import type { Message } from '@/lib/types';

/** Thread + composer. Phase 4 loads messages for `conversationId` and streams new answers. */
export function ChatPanel({ messages = [] }: { conversationId?: string; messages?: Message[] }) {
  return (
    <section
      aria-label="Conversation"
      className="flex min-h-[28rem] flex-1 flex-col rounded-xl border"
    >
      <MessageThread messages={messages} />
      <Composer />
    </section>
  );
}
