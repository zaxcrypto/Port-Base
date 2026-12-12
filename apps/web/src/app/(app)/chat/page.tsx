"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { ChatPageView } from "@/features/chat/chat-page-view";
import { useChat } from "@/features/chat/chat-context";

function ChatPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const conversationId = searchParams.get("conversation");
  const { activeConversationId, setActiveConversationId } = useChat();

  useEffect(() => {
    if (!conversationId) return;
    setActiveConversationId(conversationId);
    router.replace("/chat", { scroll: false });
  }, [conversationId, router, setActiveConversationId]);

  return (
    <>
      <PageHeader
        title="Chat"
        hideOnMobile={Boolean(activeConversationId)}
      />
      <div className="flex-1 min-h-0 flex flex-col px-0 xl:px-0 overflow-hidden h-full">
        <ChatPageView />
      </div>
    </>
  );
}

export default function ChatPage() {
  return (
    <Suspense fallback={null}>
      <ChatPageContent />
    </Suspense>
  );
}

