"use client";

import { usePathname } from "next/navigation";
import { ChatE2eePinWizard } from "../chat-e2ee-pin-wizard";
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
    e2eeStatus,
  } = useChat();

  // Same strict gate as the chat page: chat content may only exist behind a confirmed
  // ready E2EE key. While the bootstrap is unresolved or the key needs setup/unlock, the
  // window mounts a neutral skeleton plus the PIN wizard - never inbox rows, threads,
  // the composer, or any contact metadata. Dismissing the wizard closes the window.
  const isChatLocked = e2eeStatus !== "ready";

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
            {!isChatLocked && activeConversation ? activeConversation.friend.name : "Messages"}
          </span>
          {!isChatLocked && totalUnreadCount > 0 ? (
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
      {isChatLocked ? (
        <div className="flex-1 min-h-0 flex flex-col p-4 space-y-4" aria-hidden="true">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="flex items-center gap-3 animate-pulse">
              <div className="size-11 rounded-full bg-muted shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-28 rounded-full bg-muted" />
                <div className="h-3 w-40 rounded-full bg-muted/70" />
              </div>
            </div>
          ))}
        </div>
      ) : activeConversation ? (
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
      <ChatE2eePinWizard
        isOpen={isChatLocked && !isMinimized && (e2eeStatus === "needs_setup" || e2eeStatus === "needs_unlock")}
        mode={e2eeStatus === "needs_unlock" ? "unlock" : "setup"}
        onClose={closeChat}
      />
    </div>
  );
}

