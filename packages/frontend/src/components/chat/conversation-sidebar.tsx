'use client';

import { MessageSquareIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useConversations, useDeleteConversation } from '@/features/chat/hooks';
import { cn } from '@/lib/utils';

export function ConversationSidebar() {
  const params = useParams<{ conversationId?: string }>();
  const router = useRouter();
  const conversations = useConversations();
  const remove = useDeleteConversation();

  const onDelete = (id: string) =>
    remove.mutate(id, {
      onSuccess: () => {
        if (params.conversationId === id) router.push('/chat');
      },
      onError: (err) => toast.error(err.message),
    });

  return (
    <aside aria-label="Conversations" className="w-full shrink-0 space-y-3 md:w-64">
      <Button asChild variant="outline" className="w-full justify-start">
        <Link href="/chat">
          <PlusIcon /> New chat
        </Link>
      </Button>
      {conversations.isPending ? (
        <div className="space-y-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : conversations.isError ? (
        <p className="px-1 text-sm text-destructive">
          Conversations could not be loaded.{' '}
          <button type="button" className="underline" onClick={() => void conversations.refetch()}>
            Retry
          </button>
        </p>
      ) : conversations.data.length === 0 ? (
        <p className="px-1 text-sm text-muted-foreground">No conversations yet.</p>
      ) : (
        <ul className="max-h-[60dvh] space-y-0.5 overflow-y-auto">
          {conversations.data.map((c) => {
            const active = params.conversationId === c.id;
            return (
              <li key={c.id} className="group flex items-center gap-1">
                <Link
                  href={`/chat/${c.id}`}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted',
                    active && 'bg-muted font-medium',
                  )}
                >
                  <MessageSquareIcon
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <span className="truncate">{c.title}</span>
                </Link>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Delete conversation ${c.title}`}
                      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <Trash2Icon />
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete this conversation?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Its messages are deleted permanently. Your documents are not affected.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction onClick={() => onDelete(c.id)}>Delete</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
