"use client";

import { usePathname } from "next/navigation";
import { useChat } from "../chat-context";
import { ChatInboxList } from "./chat-inbox-list";
import { ChatActiveThread } from "./chat-active-thread";
import { MessageCircle, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";

export function DesktopChatWindow() {
  const {
    isOpen,
    isMinimized,
    setIsMinimized,
    closeChat,
    activeConversation,
    setActiveConversationId,
    totalUnreadCount,
  } = useChat();

  if (!isOpen) return null;

  // Minimized Bar State
  if (isMinimized) {
    return (
      <button
        type="button"
        onClick={() => setIsMinimized(false)}
        className={cn(
          "fixed bottom-5 right-6 z-50 hidden md:flex items-center justify-between gap-3 px-4 py-2.5",
          "w-[300px] rounded-full bg-card border border-border shadow-xl backdrop-blur-md cursor-pointer select-none",
          "hover:bg-muted/50 transition-all hover:scale-[1.01] active:scale-95"
        )}
      >
        <div className="flex items-center gap-2">
          <MessageCircle className="size-4.5 text-foreground stroke-[2.2]" />
          <span className="text-[13.5px] font-semibold text-foreground">
            {activeConversation ? activeConversation.friend.name : "Messages"}
          </span>
          {totalUnreadCount > 0 ? (
            <span className="px-1.5 py-0.2 rounded-full bg-destructive text-white text-[10px] font-bold">
              {totalUnreadCount}
            </span>
          ) : null}
        </div>
        <ChevronUp className="size-4 text-muted-foreground" />
      </button>
    );
  }

  return (
    <div
      className={cn(
        "fixed bottom-5 right-6 z-50 hidden md:flex flex-col",
        "w-[350px] sm:w-[370px] h-[520px] max-h-[82vh]",
        "rounded-[24px] bg-card border border-border shadow-[0_12px_40px_rgba(0,0,0,0.18)]",
        "overflow-hidden select-none animate-in fade-in zoom-in-95 duration-200"
      )}
    >
      {activeConversation ? (
        <ChatActiveThread
          conversation={activeConversation}
          onBack={() => setActiveConversationId(null)}
          onClose={closeChat}
          onMinimize={() => setIsMinimized(true)}
        />
      ) : (
        <ChatInboxList
          onSelectConversation={(id) => setActiveConversationId(id)}
          onClose={closeChat}
          onMinimize={() => setIsMinimized(true)}
        />
      )}
    </div>
  );
}

