"use client";

import { useEffect, useState } from "react";
import { motion } from "motion/react";
import Image from "next/image";
import { ArrowLeft, Search, X } from "lucide-react";
import { DrawerPortal } from "@/components/drawer-shell";
import { TwitterVerifiedBadge } from "@/components/twitter-verified-badge";
import { useChat } from "./chat-context";

interface SearchUserItem {
  username: string;
  handle: string;
  displayName: string;
  avatarUrl: string;
  verified?: boolean;
}

export interface NewChatWizardProps {
  isOpen: boolean;
  onClose: () => void;
  onStarted?: (conversationId: string) => void;
}

export function NewChatWizard({ isOpen, onClose, onStarted }: NewChatWizardProps) {
  const { startConversation } = useChat();
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<SearchUserItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!isOpen || !trimmed) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/users/search?q=${encodeURIComponent(trimmed)}`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = (await res.json()) as { users: SearchUserItem[] };
        if (!cancelled) setUsers(data.users ?? []);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, query]);

  const visibleUsers = query.trim() ? users : [];

  const handleSelect = (u: SearchUserItem) => {
    setQuery("");
    setUsers([]);
    setLoading(false);
    setError(null);
    onClose();
    void startConversation({
      peerUsername: u.username,
      preview: {
        name: u.displayName,
        handle: u.handle,
        avatar: u.avatarUrl,
        isVerified: u.verified,
      },
    })
      .then((conv) => {
        if (conv) onStarted?.(conv.id);
      })
      .catch(() => {});
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-[100]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="New Encrypted Chat"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col h-[min(480px,80dvh)] transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            aria-label="Back"
          >
            <ArrowLeft className="size-4 stroke-[2.2]" />
          </button>

          <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
            New Chat
          </h2>

          <button
            type="button"
            onClick={onClose}
            className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="px-5 sm:px-6 pt-4 pb-2 shrink-0">
          <div className="relative flex items-center">
            <Search className="size-4 text-muted-foreground absolute left-3.5 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => {
                const next = e.target.value;
                setQuery(next);
                if (!next.trim()) {
                  setUsers([]);
                  setLoading(false);
                  setError(null);
                }
              }}
              placeholder="Search @username or name…"
              autoFocus
              className="w-full h-11 pl-10 pr-4 rounded-full bg-muted/50 border border-border/60 text-[14px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground/30 transition-colors"
            />
          </div>
          {error ? (
            <p role="alert" className="mt-2 text-[12.5px] font-medium text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar px-3 sm:px-4 pb-6 fazer-divide">
          {loading ? (
            <div className="space-y-3 p-2">
              {[0, 1, 2, 3].map((idx) => (
                <div key={idx} className="flex items-center gap-3 px-2 py-2 animate-pulse">
                  <div className="size-11 rounded-full bg-muted shrink-0" />
                  <div className="space-y-2 flex-1">
                    <div className="h-3.5 w-32 rounded-full bg-muted" />
                    <div className="h-3 w-24 rounded-full bg-muted/70" />
                  </div>
                </div>
              ))}
            </div>
          ) : visibleUsers.length === 0 ? (
            <div className="h-full flex items-center justify-center px-6 text-center text-[13.5px] text-muted-foreground">
              {query.trim() ? "No Fazer users found." : "Type a @username to start an encrypted chat."}
            </div>
          ) : (
            visibleUsers.map((u) => (
              <button
                key={u.username}
                type="button"
                onClick={() => handleSelect(u)}
                className="w-full flex items-center justify-between gap-3 px-3 py-3 rounded-2xl hover:bg-muted/50 active:bg-muted/70 transition-colors text-left cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative size-11 rounded-full overflow-hidden border border-border/70 shrink-0 bg-muted">
                    <Image
                      src={u.avatarUrl}
                      alt={u.displayName}
                      width={44}
                      height={44}
                      className="size-full object-cover"
                      unoptimized
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[14.5px] font-semibold text-foreground truncate">
                        {u.displayName}
                      </span>
                      <TwitterVerifiedBadge className="size-3.5 shrink-0" />
                    </div>
                    <p className="text-[12.5px] text-muted-foreground truncate">@{u.username}</p>
                  </div>
                </div>
              </button>
            ))
          )}
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
