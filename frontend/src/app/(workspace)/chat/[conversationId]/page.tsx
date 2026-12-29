'use client';

import { useParams } from 'next/navigation';
import { ChatWorkspace } from '@/features/chat/ChatWorkspace';

export default function ActiveChatPage() {
  const params = useParams<{ conversationId: string }>();
  return <ChatWorkspace conversationId={params.conversationId} />;
}
