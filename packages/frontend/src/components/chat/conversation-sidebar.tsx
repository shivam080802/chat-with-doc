import { PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import type { Conversation } from '@/lib/types';

export function ConversationSidebar({ conversations = [] }: { conversations?: Conversation[] }) {
  return (
    <aside aria-label="Conversations" className="w-full shrink-0 space-y-3 md:w-64">
      <Button asChild variant="outline" className="w-full justify-start">
        <Link href="/chat">
          <PlusIcon /> New chat
        </Link>
      </Button>
      {conversations.length === 0 ? (
        <p className="px-1 text-sm text-muted-foreground">No conversations yet.</p>
      ) : (
        <ul className="space-y-1">
          {conversations.map((c) => (
            <li key={c.id}>
              <Link
                href={`/chat/${c.id}`}
                className="block truncate rounded-md px-2 py-1.5 text-sm hover:bg-muted"
              >
                {c.title}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
