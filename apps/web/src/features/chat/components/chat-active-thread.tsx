"use client";

import { useState, useRef, useEffect } from "react";
import Image from "next/image";
import {
  ChevronLeft,
  ChevronUp,
  X,
  Minus,
  CheckCircle2,
  Lock,
  Smile,
  SendHorizontal,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
} from "lucide-react";
import { useChat } from "../chat-context";
import { ChatPayWizard } from "../chat-pay-wizard";
import { ChatE2eePinWizard } from "../chat-e2ee-pin-wizard";
import { initialThreadState } from "../conversation-map";
import { dedupeSecurityNotices } from "../message-merge";
import { useWatchdogThreadState } from "../use-thread-watchdog";
import type { ChatConversation } from "../types";
import { primaryChainIdForMode } from "@/lib/chain";
import { txUrl } from "@/lib/explorer";
import { cn } from "@/lib/utils";

interface ChatActiveThreadProps {
  conversation: ChatConversation;
  onBack: () => void;
  onClose: () => void;
  onMinimize: () => void;
}

export function ChatActiveThread({
  conversation,
  onBack,
  onClose,
  onMinimize,
}: ChatActiveThreadProps) {
  const { sendMessage, sendTyping, retryThreadLoad, resendMessage, e2eeStatus } = useChat();
  const [inputText, setInputText] = useState("");
  const [isPayOpen, setIsPayOpen] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [isUnlockOpen, setIsUnlockOpen] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Same watchdog as the full-page thread: a loading stretch past the watchdog window
  // escalates to the retryable error state, skeletons are never the terminal state here either.
  const rawThreadState = initialThreadState(conversation);
  const { threadState, resetWatchdog } = useWatchdogThreadState(rawThreadState, conversation.id);

  // Locked keys never render hollow "Encrypted message" bubbles here: the same canonical
  // unlock wizard the /chat gate uses, surfaced inline instead of fake content.
  const isE2eeLocked = e2eeStatus === "needs_unlock" || e2eeStatus === "needs_setup";

  const scrollToBottom = (behavior: ScrollBehavior = "smooth") => {
    messagesEndRef.current?.scrollIntoView({ behavior });
  };

  useEffect(() => {
    scrollToBottom("auto");
  }, [conversation.id]);

  useEffect(() => {
    scrollToBottom("smooth");
  }, [conversation.messages.length]);

  const handleSend = () => {
    const trimmed = inputText.trim();
    if (!trimmed) return;
    setInputText("");
    setSendError(null);
    sendTyping(conversation.id, false);
    void sendMessage(conversation.id, trimmed).catch((err) => {
      setSendError(err instanceof Error ? err.message : "Could not send message.");
    });
  };

  const friend = conversation.friend;

  return (
    <div className="flex flex-col h-full bg-card select-none">
      {/* Header matching Image 3 */}
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-border/60 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {/* Back button */}
          <button
            type="button"
            onClick={onBack}
            className="size-8 rounded-full hover:bg-muted text-foreground flex items-center justify-center transition-colors cursor-pointer shrink-0 -ml-1"
            title="Back to messages"
          >
            <ChevronLeft className="size-5 -ml-0.5 stroke-[2.2]" />
          </button>

          {/* Friend avatar & name */}
          <div className="relative size-8 rounded-full overflow-hidden shrink-0 border border-border/50">
            <Image
              src={friend.avatar}
              alt={friend.name}
              width={32}
              height={32}
              className="size-full object-cover"
              unoptimized
            />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[13.5px] font-semibold text-foreground truncate">
                {friend.name}
              </span>
              {friend.isVerified ? (
                <CheckCircle2 className="size-3.5 fill-[#0066ff] text-white shrink-0" />
              ) : null}
            </div>
            {friend.isTyping ? (
              <span className="text-[11px] text-primary font-medium block leading-tight">typing…</span>
            ) : friend.isOnline ? (
              <span className="text-[11px] text-success font-medium block leading-tight">online</span>
            ) : null}
          </div>
        </div>

        {/* Window controls */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onMinimize}
            className="size-7 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground flex items-center justify-center transition-colors cursor-pointer"
            title="Minimize"
          >
            <Minus className="size-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="size-7 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground flex items-center justify-center transition-colors cursor-pointer"
            title="Close"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      {/* Messages Scroll View */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-4 space-y-3 thin-scrollbar">
        {/* Subtle E2E Encryption badge */}
        <div className="flex items-center justify-center gap-1 text-[11px] font-medium text-muted-foreground/80 py-1 select-none">
          <Lock className="size-3 text-muted-foreground stroke-[2]" />
          <span>E2E Encrypted</span>
        </div>

        {isE2eeLocked ? (
          <div className="flex flex-col items-center gap-2 py-8">
            <div className="size-9 rounded-full bg-muted/70 flex items-center justify-center">
              <Lock className="size-4 text-muted-foreground stroke-[2.2]" />
            </div>
            <span className="text-[12px] text-muted-foreground">Unlock chat to read messages</span>
            <button
              type="button"
              onClick={() => setIsUnlockOpen(true)}
              className="h-8 px-4 rounded-full bg-theme-btn text-white text-[12px] font-medium hover:opacity-95 active:scale-95 transition-all cursor-pointer"
            >
              Unlock
            </button>
          </div>
        ) : threadState === "error" && conversation.messages.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-6">
            <span className="text-[12px] text-muted-foreground">Couldn&apos;t load messages</span>
            <button
              type="button"
              onClick={() => {
                resetWatchdog();
                retryThreadLoad(conversation.id);
              }}
              className="h-8 px-4 rounded-full bg-muted/60 text-[12px] font-medium text-foreground hover:bg-muted active:scale-95 transition-all cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : threadState === "loading" && conversation.messages.length === 0 ? (
          <div className="space-y-3 py-2" aria-label="Loading encrypted messages">
            <div className="flex justify-start">
              <div className="h-9 w-40 rounded-[18px] rounded-bl-[4px] bg-muted/70 animate-pulse" />
            </div>
            <div className="flex justify-end">
              <div className="h-9 w-48 rounded-[18px] rounded-br-[4px] bg-muted/70 animate-pulse" />
            </div>
            <div className="flex justify-start">
              <div className="h-11 w-52 rounded-[18px] rounded-bl-[4px] bg-muted/70 animate-pulse" />
            </div>
            <div className="flex justify-end">
              <div className="h-8 w-32 rounded-[18px] rounded-br-[4px] bg-muted/70 animate-pulse" />
            </div>
          </div>
        ) : null}

        {/* Locked keys hide the bubbles too, same privacy bar as the /chat gate. */}
        {!isE2eeLocked && dedupeSecurityNotices(conversation.messages).map((msg, idx, list) => {
          const isOutgoing = msg.isOutgoing;
          const showAvatar =
            !isOutgoing &&
            (idx === list.length - 1 ||
              list[idx + 1]?.isOutgoing);

          return (
            <div key={msg.id} className="space-y-1">
              {/* Optional Date Grouping */}
              {msg.dateGroup && idx === 0 ? (
                <div className="text-center text-[11px] text-muted-foreground/60 py-1">
                  {msg.timestamp}
                </div>
              ) : null}

              {/* Message Bubble Row */}
              <div
                className={cn(
                  "flex items-end gap-2",
                  isOutgoing ? "justify-end" : "justify-start"
                )}
              >
                {/* Incoming avatar (only on left for friend) */}
                {!isOutgoing ? (
                  <div className="size-7 rounded-full overflow-hidden shrink-0 border border-border/40 mb-0.5">
                    {showAvatar ? (
                      <Image
                        src={friend.avatar}
                        alt=""
                        width={28}
                        height={28}
                        className="size-full object-cover"
                        unoptimized
                      />
                    ) : (
                      <div className="size-full" />
                    )}
                  </div>
                ) : null}

                {/* Bubble Content: Text or Payment */}
                {msg.payment ? (() => {
                  const pay = msg.payment;
                  const statusLabel =
                    pay.status === "claimed" || pay.status === "completed"
                      ? "Claimed"
                      : pay.status === "refunded"
                        ? "Refunded"
                        : "Pending claim";
                  const verifiedExplorerUrl =
                    pay.explorerUrl ??
                    (pay.txRef && /^0x[0-9a-fA-F]{64}$/.test(pay.txRef)
                      ? txUrl(pay.txRef, primaryChainIdForMode(pay.networkMode), pay.networkMode)
                      : null);
                  return (
                  <div className="rounded-2xl border border-border/80 bg-slate-900 text-white dark:bg-secondary p-3.5 shadow-sm max-w-[240px] space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-1.5 font-semibold text-success">
                        <CheckCircle2 className="size-3.5 fill-success text-slate-900 stroke-[2]" />
                        <span>{statusLabel} - {pay.network}</span>
                      </div>
                      {verifiedExplorerUrl ? (
                        <a
                          href={verifiedExplorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-slate-400 hover:text-white inline-flex items-center gap-0.5 cursor-pointer text-[10.5px]"
                        >
                          <span>Explorer</span>
                          <ExternalLink className="size-2.5" />
                        </a>
                      ) : null}
                    </div>

                    <div className="text-[17px] font-bold text-white tracking-tight">
                      ${pay.amount} {pay.token} {isOutgoing ? "Sent" : "Received"}
                    </div>

                    <div className="flex items-center justify-between text-[10.5px] text-slate-400 pt-1 border-t border-slate-800">
                      <span className="truncate max-w-[110px]">{pay.txRef ? `${pay.txRef.slice(0, 6)}...${pay.txRef.slice(-4)}` : pay.network}</span>
                      <div className="flex items-center gap-1">
                        <span>{msg.timestamp}</span>
                        {msg.status === "read" || msg.status === "delivered" ? (
                          <CheckCheck className={cn("size-3 stroke-[2.5]", msg.status === "read" ? "text-[#38bdf8]" : "text-slate-400")} />
                        ) : msg.status === "waiting_peer" || msg.status === "sending" ? (
                          <Clock className="size-3 text-slate-400 stroke-[2.5]" aria-label="Waiting for recipient" />
                        ) : (
                          <Check className="size-3 text-success stroke-[2.5]" />
                        )}
                      </div>
                    </div>
                  </div>
                  );
                })() : (
                  /* Standard Chat Bubble */
                  <div className="flex flex-col items-end gap-1 max-w-[78%]">
                    <div
                      className={cn(
                        "px-3.5 py-2 rounded-[18px] text-[13px] leading-relaxed max-w-full break-words select-text",
                        isOutgoing
                          ? "bg-[#0066ff] text-white rounded-br-[4px] shadow-xs"
                          : "bg-muted/80 text-foreground rounded-bl-[4px]",
                        msg.status === "failed" && "opacity-70"
                      )}
                    >
                      {msg.text}
                    </div>
                    {msg.status === "failed" && msg.clientId ? (
                      <button
                        type="button"
                        onClick={() => void resendMessage(conversation.id, msg.clientId!).catch(() => undefined)}
                        className="text-[11px] font-medium text-destructive hover:underline px-1"
                      >
                        Failed · Tap to retry
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={messagesEndRef} />
      </div>

      {/* Bottom Input Area */}
      <div className="p-3 border-t fazer-hairline bg-card shrink-0 space-y-1.5">
        {sendError ? (
          <p role="alert" className="text-[11.5px] font-medium text-destructive px-1">
            {sendError}
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setIsPayOpen(true)}
            className="h-10 px-3.5 rounded-full bg-theme-btn hover:opacity-95 active:scale-95 text-white text-[13px] font-semibold tracking-tight flex items-center justify-center gap-1 shrink-0 select-none cursor-pointer transition-all shadow-none! [box-shadow:none]!"
            title="Pay with USDC"
          >
            <span>Pay</span>
            <ChevronUp className="size-3.5 stroke-[2.5]" />
          </button>

          {/* Right: Message Input Capsule */}
          <div className="flex-1 h-10 px-3 rounded-full bg-muted/60 dark:bg-muted/30 border border-border/80 flex items-center gap-2 focus-within:border-foreground/30 focus-within:bg-card transition-all">
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground transition-colors p-0.5 rounded cursor-pointer"
              title="Add emoji"
            >
              <Smile className="size-4.5 stroke-[2]" />
            </button>

            <input
              type="text"
              placeholder="Message..."
              value={inputText}
              maxLength={2000}
              onChange={(e) => {
                const val = e.target.value;
                if (val.length <= 2000) {
                  setInputText(val);
                  sendTyping(conversation.id, val.trim().length > 0);
                }
              }}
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
              <SendHorizontal className="size-4.5 stroke-[2.2]" />
            </button>
          </div>
        </div>
      </div>

      <ChatPayWizard isOpen={isPayOpen} onClose={() => setIsPayOpen(false)} conversation={conversation} />
      <ChatE2eePinWizard
        isOpen={isUnlockOpen}
        mode={e2eeStatus === "needs_unlock" ? "unlock" : "setup"}
        onClose={() => setIsUnlockOpen(false)}
        onDone={() => setIsUnlockOpen(false)}
      />
    </div>
  );
}

