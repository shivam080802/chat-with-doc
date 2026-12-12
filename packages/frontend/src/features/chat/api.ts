import { api } from '@/lib/api';
import type { Conversation, ConversationDetail, MessageSource } from '@/lib/types';

export const chatApi = {
  list: () => api.get<Conversation[]>('/conversations').then((res) => res.data),

  get: (id: string) => api.get<ConversationDetail>(`/conversations/${id}`).then((res) => res.data),

  create: (input: { documentIds?: string[] }) =>
    api.post<Conversation>('/conversations', input).then((res) => res.data),

  update: (id: string, input: { title?: string; documentIds?: string[] | null }) =>
    api.patch<Conversation>(`/conversations/${id}`, input).then((res) => res.data),

  remove: (id: string) => api.delete(`/conversations/${id}`).then(() => undefined),

  sources: (conversationId: string, messageId: string) =>
    api
      .get<MessageSource[]>(`/conversations/${conversationId}/messages/${messageId}/sources`)
      .then((res) => res.data),
};
