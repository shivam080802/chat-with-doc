'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { chatApi } from '@/features/chat/api';
import { streamAnswer } from '@/features/chat/stream';
import { ApiError } from '@/lib/api';
import type {
  AnswerStage,
  ChatEvent,
  Citation,
  Conversation,
  ConversationDetail,
  Message,
} from '@/lib/types';

export const conversationsKey = ['conversations'] as const;
export const conversationKey = (id: string) => ['conversations', id] as const;
const sourcesKey = (conversationId: string, messageId: string) =>
  ['conversations', conversationId, 'sources', messageId] as const;

export function useConversations() {
  return useQuery({ queryKey: conversationsKey, queryFn: chatApi.list });
}

export function useConversation(id: string | undefined) {
  return useQuery({
    queryKey: conversationKey(id ?? 'none'),
    queryFn: () => chatApi.get(id!),
    enabled: Boolean(id),
  });
}

/** The passages behind an answer's citations, fetched when a citation is first opened. */
export function useMessageSources(conversationId: string, messageId: string, enabled: boolean) {
  return useQuery({
    queryKey: sourcesKey(conversationId, messageId),
    queryFn: () => chatApi.sources(conversationId, messageId),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useDeleteConversation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: chatApi.remove,
    onSuccess: (_, id) => {
      client.setQueryData<Conversation[]>(conversationsKey, (list) =>
        list?.filter((c) => c.id !== id),
      );
      client.removeQueries({ queryKey: conversationKey(id) });
    },
  });
}

export function useUpdateConversation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; title?: string; documentIds?: string[] | null }) =>
      chatApi.update(input.id, { title: input.title, documentIds: input.documentIds }),
    onSuccess: (conversation) => {
      client.setQueryData<ConversationDetail>(conversationKey(conversation.id), (detail) =>
        detail ? { ...detail, ...conversation } : detail,
      );
      void client.invalidateQueries({ queryKey: conversationsKey, exact: true });
    },
  });
}

/** The answer being written: shown below the thread until it is saved. */
export interface Draft {
  question: string;
  /** The question is saved and shown in the thread. */
  saved: boolean;
  stage: AnswerStage | null;
  sources: Citation[];
  text: string;
  stopped: boolean;
  error: { code: string; message: string; retryable: boolean } | null;
}

const emptyDraft = (question: string): Draft => ({
  question,
  saved: false,
  stage: null,
  sources: [],
  text: '',
  stopped: false,
  error: null,
});

/**
 * Sends questions and follows the streamed answer. The saved question and answer are put
 * into the conversation cache as they arrive, so the thread never refetches mid-answer.
 */
export function useAnswerStream() {
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Leaving the page stops the answer (the server keeps what was written, marked stopped).
  useEffect(() => () => abortRef.current?.abort(), []);

  const append = useCallback(
    (conversationId: string, message: Message, conversation?: Conversation) => {
      client.setQueryData<ConversationDetail>(conversationKey(conversationId), (detail) => {
        if (!detail) return detail;
        if (detail.messages.some((m) => m.id === message.id)) return detail;
        return { ...detail, ...conversation, messages: [...detail.messages, message] };
      });
    },
    [client],
  );

  const removeMessage = useCallback(
    (conversationId: string, messageId: string) => {
      client.setQueryData<ConversationDetail>(conversationKey(conversationId), (detail) =>
        detail
          ? { ...detail, messages: detail.messages.filter((m) => m.id !== messageId) }
          : detail,
      );
    },
    [client],
  );

  const send = useCallback(
    async (conversationId: string, question: string): Promise<'done' | 'failed' | 'stopped'> => {
      const controller = new AbortController();
      abortRef.current = controller;
      setDraft(emptyDraft(question));
      const run: {
        outcome: 'done' | 'error' | null;
        error: Draft['error'];
        userMessageId: string | null;
        text: string;
      } = { outcome: null, error: null, userMessageId: null, text: '' };

      const onEvent = (event: ChatEvent) => {
        switch (event.type) {
          case 'start':
            run.userMessageId = event.userMessage.id;
            append(conversationId, event.userMessage, event.conversation);
            setDraft((d) => d && { ...d, saved: true });
            break;
          case 'status':
            setDraft((d) => d && { ...d, stage: event.stage });
            break;
          case 'sources':
            setDraft((d) => d && { ...d, sources: event.sources });
            break;
          case 'delta':
            run.text += event.text;
            setDraft((d) => d && { ...d, text: d.text + event.text });
            break;
          case 'done':
            run.outcome = 'done';
            append(conversationId, event.message, event.conversation);
            setDraft(null);
            void client.invalidateQueries({ queryKey: conversationsKey, exact: true });
            break;
          case 'error':
            run.outcome = 'error';
            run.error = { code: event.code, message: event.message, retryable: event.retryable };
            break;
        }
      };

      try {
        await streamAnswer(conversationId, question, onEvent, controller.signal);
        if (run.outcome === null) {
          run.error = {
            code: 'CONNECTION_LOST',
            message: 'The connection was lost before the answer finished.',
            retryable: true,
          };
        }
      } catch (err) {
        if (controller.signal.aborted) {
          setDraft((d) => d && { ...d, stage: null, stopped: true });
          // The server keeps a partial answer marked "stopped"; show it once it is stored.
          setTimeout(() => {
            void client
              .invalidateQueries({ queryKey: conversationKey(conversationId) })
              .then(() => setDraft(null));
          }, 800);
          return 'stopped';
        }
        run.error =
          err instanceof ApiError
            ? { code: err.code, message: err.message, retryable: err.status !== 404 }
            : { code: 'UNKNOWN_ERROR', message: 'Something went wrong', retryable: true };
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }

      if (run.outcome === 'done') return 'done';
      const error = run.error;
      if (run.text.trim()) {
        // Part of the answer was written: the server keeps it, marked incomplete.
        await client.invalidateQueries({ queryKey: conversationKey(conversationId) });
        setDraft(null);
        if (error) toast.error(error.message);
      } else {
        // Nothing was answered: the server dropped the question; offer to retry it here.
        if (run.userMessageId) removeMessage(conversationId, run.userMessageId);
        setDraft((d) => d && { ...d, saved: false, stage: null, error });
      }
      return 'failed';
    },
    [append, client, removeMessage],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);
  const dismiss = useCallback(() => setDraft(null), []);

  return { draft, send, stop, dismiss, busy: draft !== null && !draft.error && !draft.stopped };
}
