import type { ReactNode } from 'react';
import { ConversationSidebar } from '@/components/chat/conversation-sidebar';

export default function ChatLayout({ children }: { children: ReactNode }) {
  // Phase 4 loads the user's conversations for the sidebar.
  return (
    <div className="flex flex-1 flex-col gap-6 md:flex-row">
      <ConversationSidebar />
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
