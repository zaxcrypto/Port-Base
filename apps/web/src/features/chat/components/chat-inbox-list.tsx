"use client";

import { useState } from "react";
import Image from "next/image";
import { CheckCircle2, SquarePen, X, Minus } from "lucide-react";
import { useChat } from "../chat-context";
import { NewChatWizard } from "../new-chat-wizard";
import { cn } from "@/lib/utils";

interface ChatInboxListProps {
  onSelectConversation: (id: string) => void;
  onClose: () => void;
  onMinimize: () => void;
}

export function ChatInboxList({
  onSelectConversation,
  onClose,
  onMinimize,
}: ChatInboxListProps) {
  const { conversations, isLoadingConversations, conversationsLoadError, refreshConversations } = useChat();
  const [isNewChatOpen, setIsNewChatOpen] = useState(false);

  return (
    <div className="flex flex-col h-full bg-card select-none">
      {/* Inbox Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border/60 shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-[16px] font-bold tracking-tight text-foreground">
            Messages
          </span>
          {conversations.length > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-muted text-muted-foreground">
              {conversations.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onMinimize}
            className="size-7.5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground flex items-center justify-center transition-colors cursor-pointer"
            title="Minimize"
          >
            <Minus className="size-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="size-7.5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground flex items-center justify-center transition-colors cursor-pointer"
            title="Close"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      {/* Conversations Scroll List */}
      <div className="flex-1 min-h-0 overflow-y-auto fazer-divide thin-scrollbar relative">
        {conversationsLoadError && conversations.length > 0 ? (
          <div className="flex items-center justify-between gap-3 px-4 py-2 bg-muted/50 border-b border-border/40">
            <span className="text-[11.5px] text-muted-foreground truncate">
              Couldn&apos;t refresh chats
            </span>
            <button
              type="button"
              onClick={() => void refreshConversations()}
              className="text-[11.5px] font-semibold text-theme-btn shrink-0 cursor-pointer active:scale-95 transition-transform"
            >
              Retry
            </button>
          </div>
        ) : null}
        {isLoadingConversations && conversations.length === 0 ? (
          <div className="p-4 space-y-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3 animate-pulse">
                <div className="size-12 rounded-full bg-muted shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-28 rounded-full bg-muted" />
                  <div className="h-3 w-44 rounded-full bg-muted/70" />
                </div>
              </div>
            ))}
          </div>
        ) : conversations.length === 0 ? (
          <div className="py-16 px-6 text-center space-y-3">
            <p className="text-[13.5px] font-medium text-muted-foreground">
              {conversationsLoadError ? "Couldn't load chats" : "No encrypted chats yet"}
            </p>
            <button
              type="button"
              onClick={() => (conversationsLoadError ? void refreshConversations() : setIsNewChatOpen(true))}
              className="px-4 py-2 rounded-full bg-theme-btn text-white text-[13px] font-semibold cursor-pointer shadow-none! [box-shadow:none]!"
            >
              {conversationsLoadError ? "Retry" : "Start New Chat"}
            </button>
          </div>
        ) : null}
        {conversations.map((c) => {
          const hasUnread = Boolean(c.unreadCount && c.unreadCount > 0);
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => onSelectConversation(c.id)}
              className={cn(
                "flex items-center gap-3 w-full px-4 py-3 text-left transition-colors hover:bg-muted/50 active:bg-muted/80 cursor-pointer select-none",
                hasUnread && "bg-muted/20"
              )}
            >
              {/* Avatar */}
              <div className="relative size-12 rounded-full overflow-hidden shrink-0 border border-border/80">
                <Image
                  src={c.friend.avatar}
                  alt={c.friend.name}
                  width={48}
                  height={48}
                  className="size-full object-cover"
                  unoptimized
                />
                {c.friend.isOnline && (
                  <span
                    className="absolute bottom-0 right-0 size-3 rounded-full bg-success border-2 border-card"
                    title="Online"
                  />
                )}
              </div>

              {/* Friend Info & Snippet */}
              <div className="flex-1 min-w-0 pr-1 space-y-1">
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[14px] font-semibold text-foreground truncate">
                      {c.friend.name}
                    </span>
                    {c.friend.isVerified && (
                      <CheckCircle2 className="size-3.5 text-blue-500 shrink-0" />
                    )}
                  </div>
                  <span className="text-[11px] text-muted-foreground shrink-0 font-medium">
                    {c.lastMessageTime}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-1 mt-0.5">
                  <p
                    className={cn(
                      "text-[12px] truncate",
                      c.friend.isTyping
                        ? "text-primary font-semibold"
                        : hasUnread
                          ? "text-foreground font-semibold"
                          : "text-muted-foreground"
                    )}
                  >
                    {c.friend.isTyping ? "typing…" : c.lastMessage}
                  </p>
                  {hasUnread && (
                    <span className="size-4.5 rounded-full bg-blue-600 text-white text-[10px] font-bold flex items-center justify-center shrink-0">
                      {c.unreadCount}
                    </span>
                  )}
                </div>
              </div>
            </button>
          );
        })}

        {/* Floating compose button matching reference */}
        <div className="sticky bottom-3 right-3 flex justify-end px-3 pointer-events-none">
          <button
            type="button"
            onClick={() => setIsNewChatOpen(true)}
            className="size-10.5 rounded-full bg-card hover:bg-muted border border-border/80 text-foreground flex items-center justify-center pointer-events-auto transition-transform hover:scale-105 active:scale-95 cursor-pointer shadow-none"
            title="New message"
          >
            <SquarePen className="size-4.5 stroke-[2.2]" />
          </button>
        </div>
      </div>

      <NewChatWizard
        isOpen={isNewChatOpen}
        onClose={() => setIsNewChatOpen(false)}
        onStarted={(convId) => onSelectConversation(convId)}
      />
    </div>
  );
}

