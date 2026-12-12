"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import Image from "next/image";
import {
  X,
  SendHorizontal,
  Smile,
  CheckCheck,
} from "lucide-react";
import { motion } from "motion/react";
import { DrawerPortal } from "@/components/drawer-shell";
import { TwitterVerifiedBadge } from "@/components/twitter-verified-badge";
import { AppleEmojiPicker } from "@/components/apple-emoji-picker";
import { AppleEmojiText } from "@/components/apple-emoji";
import { useChat } from "./chat-context";
import type { ChatConversation, ChatFriend, ChatMessage } from "./types";
import { cn } from "@/lib/utils";

export interface ChatConversationDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  friend: ChatFriend;
}

export function ChatConversationDrawer({
  isOpen,
  onClose,
  friend,
}: ChatConversationDrawerProps) {
  const { conversations, sendMessage, startConversation, loadMessages } = useChat();
  const [inputText, setInputText] = useState("");
  const [isEmojiPickerOpen, setIsEmojiPickerOpen] = useState(false);
  const [resolvedConvId, setResolvedConvId] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const startPromiseRef = useRef<Promise<ChatConversation | null> | null>(null);
  const conversationRef = useRef<ChatConversation | null>(null);

  const handleKey = friend.handle.toLowerCase();

  // The real conversation for this friend: the one startConversation resolved, or an
  // inbox row matched by user id / handle. `friend.id` alone is unreliable, callers
  // outside /chat pass the username there, not the user id.
  const conversation = useMemo(() => {
    return (
      conversations.find(
        (c) =>
          c.id === resolvedConvId ||
          c.friend.id === friend.id ||
          (friend.userId && c.friend.userId === friend.userId) ||
          c.friend.handle.toLowerCase() === handleKey,
      ) || null
    );
  }, [conversations, friend, resolvedConvId, handleKey]);

  useEffect(() => {
    conversationRef.current = conversation;
  }, [conversation]);

  const displayFriend = conversation?.friend ?? friend;
  const messages: ChatMessage[] = conversation?.messages ?? [];

  // Open/create the real conversation and load its first page. When a matching
  // conversation is already in the inbox we just (re)load its messages, no POST.
  // Deps stay on scalar friend fields: callers pass a fresh object every render.
  useEffect(() => {
    if (!isOpen) return;
    const existing = conversationRef.current;
    if (existing) {
      void loadMessages(existing.id);
      return;
    }
    if (startPromiseRef.current) return;
    let cancelled = false;
    const work = startConversation({
      ...(friend.userId ? { peerUserId: friend.userId } : {}),
      peerUsername: friend.handle.replace(/^@+/, ""),
      preview: {
        name: friend.name,
        handle: friend.handle,
        avatar: friend.avatar,
        isVerified: friend.isVerified,
      },
    })
      .then((conv) => {
        if (!cancelled && conv) setResolvedConvId(conv.id);
        return conv;
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setStartError(err instanceof Error ? err.message : "Could not open this chat.");
        }
        return null;
      });
    startPromiseRef.current = work;
    return () => {
      cancelled = true;
    };
  }, [isOpen, friend.id, friend.userId, friend.handle, friend.name, friend.avatar, friend.isVerified, startConversation, loadMessages]);

  const handleClose = () => {
    setResolvedConvId(null);
    setStartError(null);
    startPromiseRef.current = null;
    onClose();
  };

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
      }, 100);
    }
  }, [isOpen, messages.length]);

  const handleSend = () => {
    const text = inputText.trim();
    if (!text) return;
    setInputText("");
    setIsEmojiPickerOpen(false);
    void (async () => {
      // `opening-*` ids are awaited inside sendEncryptedPayload; a still-in-flight
      // startConversation is awaited here so a fast first message isn't dropped.
      const target = conversationRef.current?.id ?? (await startPromiseRef.current)?.id;
      if (target) await sendMessage(target, text).catch(() => {});
    })();
  };

  const handleSelectEmoji = (emoji: string) => {
    setInputText((prev) => prev + emoji);
    inputRef.current?.focus();
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={handleClose} zIndex="z-[110]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={`Chat with ${displayFriend.name}`}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
        }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col h-[640px] max-h-[88dvh] transform-gpu select-none"
      >
        {/* Native drag pill */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        {/* Top Header */}
        <div className="flex items-center justify-between px-5 pt-2.5 pb-2.5 border-b border-border/70 shrink-0 bg-card">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="relative size-9 rounded-full overflow-hidden border border-border/70 shrink-0 bg-muted">
              {displayFriend.avatar ? (
                <Image
                  src={displayFriend.avatar}
                  alt={displayFriend.name}
                  width={36}
                  height={36}
                  className="size-full object-cover"
                  unoptimized
                />
              ) : (
                <div className="size-full flex items-center justify-center font-bold text-foreground text-[13px]">
                  {displayFriend.name[0]}
                </div>
              )}
              {displayFriend.isOnline && (
                <span className="absolute bottom-0 right-0 size-2.5 rounded-full bg-success ring-2 ring-card z-10" />
              )}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[15px] font-bold tracking-tight text-foreground truncate">
                  {displayFriend.name}
                </span>
                {displayFriend.isVerified && <TwitterVerifiedBadge className="size-3.5 shrink-0" />}
              </div>
              <div className="text-[11px] text-muted-foreground fazer-mono truncate">
                {displayFriend.handle}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            aria-label="Close"
            className="size-8 rounded-full bg-muted/70 hover:bg-muted active:scale-95 text-muted-foreground hover:text-foreground flex items-center justify-center transition-all cursor-pointer shrink-0"
          >
            <X className="size-4 stroke-[2.2]" />
          </button>
        </div>

        {/* Messages Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 thin-scrollbar bg-slate-50/50 dark:bg-transparent">
          {/* E2E Security Badge */}
          <div className="mx-auto max-w-xs p-2.5 rounded-xl bg-card border border-border/60 text-center shadow-2xs mb-2">
            <div className="text-[11px] font-semibold text-foreground mb-0.5">
              End-to-End Encrypted
            </div>
            <p className="text-[10.5px] text-muted-foreground leading-relaxed">
              Messages and peer transactions are private between you and {displayFriend.name}.
            </p>
          </div>

          {startError ? (
            <p className="text-center text-[12px] font-medium text-destructive px-4 py-2">
              {startError}
            </p>
          ) : conversation?.messagesLoadError ? (
            <p className="text-center text-[12px] font-medium text-destructive px-4 py-2">
              Couldn&apos;t load messages. Close and try again.
            </p>
          ) : !conversation || !conversation.messagesLoaded ? (
            <p className="text-center text-[12px] text-muted-foreground px-4 py-2">
              Loading messages…
            </p>
          ) : null}

          {/* Messages */}
          {messages.map((msg) => {
            const isOutgoing = msg.isOutgoing;
            return (
              <div
                key={msg.id}
                className={cn(
                  "flex items-end gap-2 group",
                  isOutgoing ? "justify-end" : "justify-start"
                )}
              >
                {!isOutgoing && (
                  <div className="size-6.5 rounded-full overflow-hidden shrink-0 mb-1 border border-border/60 bg-muted">
                    {displayFriend.avatar ? (
                      <Image
                        src={displayFriend.avatar}
                        alt=""
                        width={26}
                        height={26}
                        className="size-full object-cover"
                        unoptimized
                      />
                    ) : (
                      <div className="size-full flex items-center justify-center text-[10px] font-bold">
                        {displayFriend.name[0]}
                      </div>
                    )}
                  </div>
                )}

                <div className="max-w-[78%] space-y-0.5">
                  <div
                    className={cn(
                      "px-3.5 py-2 rounded-[18px] text-[13px] leading-relaxed break-words select-text shadow-2xs",
                      isOutgoing
                        ? "bg-[#0066ff] text-white rounded-br-[4px]"
                        : "bg-card border border-border/70 text-foreground rounded-bl-[4px]"
                    )}
                  >
                    <AppleEmojiText
                      text={
                        msg.text ??
                        (msg.payment ? `Sent ${msg.payment.amount} ${msg.payment.token}` : null)
                      }
                    />
                  </div>

                  <div
                    className={cn(
                      "flex items-center gap-1 text-[10px] text-muted-foreground px-1",
                      isOutgoing ? "justify-end" : "justify-start"
                    )}
                  >
                    <span>{msg.timestamp}</span>
                    {isOutgoing && (
                      <CheckCheck className="size-3 text-[#0066ff] stroke-[2.2]" />
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          <div ref={messagesEndRef} />
        </div>

        {/* Input Bar */}
        <div className="p-3 border-t fazer-hairline bg-card shrink-0 relative">
          <AppleEmojiPicker
            isOpen={isEmojiPickerOpen}
            onClose={() => setIsEmojiPickerOpen(false)}
            onSelectEmoji={handleSelectEmoji}
            className="bottom-full mb-2 left-2 right-2 sm:right-auto sm:left-4"
          />

          <div className="flex items-center gap-2">
            <div className="flex-1 h-10 px-3 rounded-full bg-muted/60 dark:bg-muted/30 border border-border/80 flex items-center gap-2 focus-within:border-foreground/30 focus-within:bg-card transition-all">
              <button
                type="button"
                onClick={() => setIsEmojiPickerOpen((prev) => !prev)}
                className={cn(
                  "transition-colors p-0.5 rounded cursor-pointer",
                  isEmojiPickerOpen
                    ? "text-[#0066ff] dark:text-[#388bfd]"
                    : "text-muted-foreground hover:text-foreground"
                )}
                title="Add emoji"
              >
                <Smile className="size-4 stroke-[2]" />
              </button>

              <input
                ref={inputRef}
                type="text"
                placeholder={`Message ${displayFriend.name}...`}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                className="flex-1 bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground/80 outline-none border-none min-w-0"
              />

              <button
                type="button"
                onClick={handleSend}
                disabled={!inputText.trim()}
                className={cn(
                  "p-1 rounded-full transition-all shrink-0",
                  inputText.trim()
                    ? "text-[#0066ff] dark:text-primary hover:scale-105 active:scale-95 cursor-pointer"
                    : "text-muted-foreground/40 cursor-default"
                )}
                title="Send message"
              >
                <SendHorizontal className="size-4 stroke-[2.2]" />
              </button>
            </div>
          </div>
        </div>
      </motion.div>
    </DrawerPortal>
  );
}

