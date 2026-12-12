'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AttachedDocuments } from '@/components/chat/attached-documents';
import { Composer } from '@/components/chat/composer';
import { MessageThread } from '@/components/chat/message-thread';
import { SourceSheet } from '@/components/chat/source-sheet';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { chatApi } from '@/features/chat/api';
import { blockedReason } from '@/features/chat/attachments';
import {
  conversationKey,
  conversationsKey,
  useAnswerStream,
  useConversation,
} from '@/features/chat/hooks';
import { useDocuments } from '@/features/documents/hooks';
import { ApiError } from '@/lib/api';
import type { ConversationDetail, DocumentSummary } from '@/lib/types';

/**
 * Thread + composer for one conversation, or a new one (`conversationId` absent): the
 * conversation is created on the first question or attachment, and the URL moves to it once
 * answered. Files attached here become what the chat searches (none: all documents), and
 * asking waits until they are processed.
 */
export function ChatPanel({ conversationId }: { conversationId?: string }) {
  const router = useRouter();
  const client = useQueryClient();
  const [createdId, setCreatedId] = useState<string | null>(null);
  const activeId = conversationId ?? createdId ?? undefined;
  const conversation = useConversation(activeId);
  const stream = useAnswerStream();
  const [source, setSource] = useState<{ messageId: string; n: number } | null>(null);
  const lastQuestion = useRef('');
  const documents = useDocuments();
  const [scopeBusy, setScopeBusy] = useState(false);

  const scope = conversation.data?.documentIds ?? null;
  const attached = (scope ?? [])
    .map((id) => documents.data?.find((d) => d.id === id))
    .filter((d): d is DocumentSummary => d !== undefined);
  const blocked = blockedReason(attached);

  // The id attachments go to, current even between creating a chat and the next render.
  const idRef = useRef(activeId);
  useEffect(() => {
    idRef.current = activeId;
  }, [activeId]);

  const saveScope = useCallback(
    async (id: string, documentIds: string[] | null) => {
      const saved = await chatApi.update(id, { documentIds });
      client.setQueryData<ConversationDetail>(conversationKey(id), (detail) =>
        detail ? { ...detail, ...saved } : detail,
      );
    },
    [client],
  );

  // Uploads finish one at a time; attaching them in order keeps each one in the scope.
  const attachChain = useRef<Promise<void>>(Promise.resolve());
  const attach = useCallback(
    (documentId: string) => {
      attachChain.current = attachChain.current.then(async () => {
        try {
          const id = idRef.current;
          if (!id) {
            const created = await chatApi.create({ documentIds: [documentId] });
            client.setQueryData<ConversationDetail>(conversationKey(created.id), {
              ...created,
              messages: [],
            });
            idRef.current = created.id;
            setCreatedId(created.id);
            void client.invalidateQueries({ queryKey: conversationsKey, exact: true });
            return;
          }
          const current =
            client.getQueryData<ConversationDetail>(conversationKey(id))?.documentIds ?? [];
          if (!current.includes(documentId)) await saveScope(id, [...current, documentId]);
        } catch (err) {
          toast.error(
            err instanceof ApiError ? err.message : 'Could not attach the document to this chat',
          );
        }
      });
    },
    [client, saveScope],
  );

  const changeScope = (documentIds: string[] | null) => {
    if (!activeId) return;
    setScopeBusy(true);
    saveScope(activeId, documentIds)
      .catch((err: unknown) =>
        toast.error(err instanceof ApiError ? err.message : 'Could not update this chat'),
      )
      .finally(() => setScopeBusy(false));
  };
  const removeAttachment = (documentId: string) => {
    const rest = (scope ?? []).filter((id) => id !== documentId);
    changeScope(rest.length ? rest : null);
  };

  const ask = async (question: string) => {
    lastQuestion.current = question;
    let id = activeId;
    if (!id) {
      try {
        const created = await chatApi.create({});
        id = created.id;
        client.setQueryData<ConversationDetail>(conversationKey(id), { ...created, messages: [] });
        setCreatedId(id);
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Could not start the conversation');
        return;
      }
    }
    const result = await stream.send(id, question);
    if (!conversationId) {
      void client.invalidateQueries({ queryKey: conversationsKey, exact: true });
      if (result === 'done') router.replace(`/chat/${id}`);
    }
  };

  if (conversationId && conversation.isError) {
    const notFound = conversation.error instanceof ApiError && conversation.error.status === 404;
    return (
      <section className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border p-8 text-center">
        <p className="text-sm font-medium">
          {notFound ? 'This conversation does not exist.' : 'The conversation could not be loaded.'}
        </p>
        {notFound ? (
          <Button asChild variant="outline" size="sm">
            <Link href="/chat">Start a new chat</Link>
          </Button>
        ) : (
          <Button variant="outline" size="sm" onClick={() => void conversation.refetch()}>
            Try again
          </Button>
        )}
      </section>
    );
  }

  const loading = Boolean(conversationId) && conversation.isPending;

  return (
    <section
      aria-label="Conversation"
      className="flex h-[calc(100dvh-10rem)] min-h-[28rem] flex-1 flex-col rounded-xl border"
    >
      <header className="flex items-center gap-3 border-b px-4 py-2.5">
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">
          {loading ? <Skeleton className="h-4 w-40" /> : (conversation.data?.title ?? 'New chat')}
        </h1>
      </header>
      {loading ? (
        <div className="flex-1 space-y-4 p-4">
          <Skeleton className="ml-auto h-10 w-1/2" />
          <Skeleton className="h-24 w-3/4" />
        </div>
      ) : (
        <MessageThread
          messages={conversation.data?.messages ?? []}
          draft={stream.draft}
          onOpenSource={(messageId, n) => setSource({ messageId, n })}
          onRetry={() => void ask(lastQuestion.current)}
          onDismiss={stream.dismiss}
        />
      )}
      <Composer
        onSend={(text) => void ask(text)}
        onStop={stream.stop}
        busy={stream.busy}
        onAttached={attach}
        blockedReason={blocked}
        attachments={
          <AttachedDocuments
            scope={scope}
            documents={documents.data ?? []}
            onRemove={removeAttachment}
            onClear={() => changeScope(null)}
            disabled={scopeBusy || stream.busy}
          />
        }
      />
      {activeId ? (
        <SourceSheet
          conversationId={activeId}
          messageId={source?.messageId ?? null}
          activeN={source?.n ?? null}
          onClose={() => setSource(null)}
        />
      ) : null}
    </section>
  );
}
