"use client";

import Image from "next/image";
import { usePathname } from "next/navigation";
import { MessageCircle } from "lucide-react";
import { useChat } from "../chat-context";
import { cn } from "@/lib/utils";

export function DesktopChatLauncher() {
  const { isOpen, openChat, conversations, totalUnreadCount, e2eeStatus } = useChat();

  // Contact metadata (avatars, unread counts) belongs behind the same strict gate as the
  // chat pages: while the E2EE bootstrap is unresolved or the key needs setup/unlock, the
  // launcher stays a neutral entry point into the gated window and leaks nothing.
  const isChatLocked = e2eeStatus !== "ready";

  if (isOpen) return null;

  // Take top 3 friend avatars for the overlapping display
  const topFriends = isChatLocked ? [] : conversations.slice(0, 3).map((c) => c.friend);

  return (
    <button
      type="button"
      onClick={() => openChat()}
      className={cn(
        "fixed bottom-5 right-6 z-40 hidden md:flex items-center gap-2.5 px-3.5 py-2",
        "rounded-full bg-card/95 hover:bg-card border border-border/80 shadow-[0_8px_28px_rgba(0,0,0,0.12)]",
        "backdrop-blur-md select-none transition-all hover:scale-[1.02] active:scale-95 cursor-pointer group"
      )}
      aria-label="Open messages"
    >
      {/* Messages Icon with unread badge */}
      <div className="relative flex items-center justify-center">
        <MessageCircle className="size-5 text-foreground stroke-[2.2] transition-transform group-hover:scale-105" />
        {!isChatLocked && totalUnreadCount > 0 ? (
          <span className="absolute -top-1.5 -right-2 min-w-4 h-4 px-1 rounded-full bg-destructive text-white text-[9.5px] font-bold flex items-center justify-center shadow-xs">
            {totalUnreadCount > 9 ? "9+" : totalUnreadCount}
          </span>
        ) : null}
      </div>

      <span className="text-[13.5px] font-semibold tracking-tight text-foreground">
        Messages
      </span>

      {/* Overlapping Friend Avatars */}
      <div className="flex items-center -space-x-2 pl-0.5">
        {topFriends.map((f, i) => (
          <div
            key={f.id}
            className="relative size-6.5 rounded-full border-2 border-card overflow-hidden shrink-0 shadow-2xs"
            style={{ zIndex: 10 - i }}
          >
            <Image
              src={f.avatar}
              alt={f.name}
              width={26}
              height={26}
              className="size-full object-cover"
              unoptimized
            />
          </div>
        ))}
      </div>
    </button>
  );
}

