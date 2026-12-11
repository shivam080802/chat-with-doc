import type { Metadata } from 'next';
import { ChatPanel } from '@/components/chat/chat-panel';

export const metadata: Metadata = { title: 'Chat' };

export default async function ConversationPage({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  return <ChatPanel conversationId={conversationId} />;
}
