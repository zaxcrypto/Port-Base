"use client";

import { useEffect, useState } from "react";
import { useNetworkMode } from "@/lib/network-mode-client";
import { motion, AnimatePresence } from "motion/react";
import Image from "next/image";
import {
  X,
  CreditCard,
  Phone,
  Search,
  MessageSquare,
  ChevronDown,
  Check,
  ExternalLink,
  Trash2,
  UserX,
  ArrowLeft,
  ArrowUpRight,
  Lock,
} from "lucide-react";
import { DrawerPortal } from "@/components/drawer-shell";
import { Switch } from "@/components/ui/switch";
import { TwitterVerifiedBadge } from "@/components/twitter-verified-badge";
import { UserProfileDrawer, type FazerUserProfileData } from "@/components/user-profile-drawer";
import { ChatConversationDrawer } from "@/features/chat/chat-conversation-drawer";
import { AssetTokenIcon } from "@/components/asset-token-icon";
import { BlockedUserBadge } from "@/components/blocked-user-badge";
import { txUrl } from "@/lib/explorer";
import type { ChatAutoDeleteOption, ChatFriend } from "@/features/chat/types";
import { useChat } from "@/features/chat/chat-context";
import { cn } from "@/lib/utils";

export interface ContactPaymentItem {
  id: string;
  dateGroup: string; // e.g., "1 October" or "2 October"
  type: "sent" | "received";
  amount: string; // e.g., "100"
  token: string;
  recipient: {
    name: string;
    handle: string;
    avatar: string;
    isBlocked?: boolean;
  };
  chain: string; // "Arc Testnet"
  dateTime: string; // "Oct 1, 2026, 09:47 AM"
  txHash: string;
}

export interface ChatContactProfileDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  conversationId?: string;
  friend: ChatFriend;
  isMuted?: boolean;
  isLocked?: boolean;
  autoDeleteSeconds?: number | null;
  payments?: ContactPaymentItem[];
  onOpenSendModal?: () => void;
  onStartCall?: () => void;
  onSearchInChat?: () => void;
  onOpenMessage?: () => void;
  onClearChat?: () => void;
  onBlockUser?: () => void;
}

function secondsToAutoDelete(secs: number | null | undefined): ChatAutoDeleteOption {
  if (!secs) return "off";
  if (secs <= 86_400) return "24h";
  if (secs <= 604_800) return "7d";
  if (secs <= 2_592_000) return "30d";
  return "90d";
}

export function ChatContactProfileDrawer({
  isOpen,
  onClose,
  conversationId,
  friend,
  isMuted: initialMuted = false,
  isLocked: initialLocked = false,
  autoDeleteSeconds,
  payments: customPayments,
  onOpenSendModal,
  onStartCall,
  onSearchInChat,
  onOpenMessage,
  onClearChat,
  onBlockUser,
}: ChatContactProfileDrawerProps) {
  const { updateConversationState, getSafetyNumber, refreshConversations } = useChat();
  const [networkMode] = useNetworkMode();
  // Navigation view: "profile" | "payments" | "auto-delete"
  const [currentView, setCurrentView] = useState<"profile" | "payments" | "auto-delete">("profile");

  // Notification & privacy toggles backed directly by real conversation state
  const messageNotifs = !initialMuted;
  const [callNotifs, setCallNotifs] = useState(true);
  const chatLocked = initialLocked;
  const autoDeleteTime: ChatAutoDeleteOption = secondsToAutoDelete(autoDeleteSeconds);
  const [isSafetyOpen, setIsSafetyOpen] = useState(false);
  const [safetyNumber, setSafetyNumber] = useState<string | null>(null);
  // Unlocking proves the Chat Lock PIN server-side now, so switching the lock off collects it inline.
  const [unlockPinOpen, setUnlockPinOpen] = useState(false);
  const [unlockPin, setUnlockPin] = useState("");
  const [unlockPinError, setUnlockPinError] = useState<string | null>(null);
  const [unlockPinBusy, setUnlockPinBusy] = useState(false);

  useEffect(() => {
    if (!isOpen || !isSafetyOpen) return;
    let cancelled = false;
    void getSafetyNumber(friend).then((sn) => {
      if (!cancelled) setSafetyNumber(sn);
    });
    return () => {
      cancelled = true;
    };
  }, [friend, getSafetyNumber, isOpen, isSafetyOpen]);

  // Full Fazer Profile Drawer modal & Message Conversation Drawer
  const [isFullProfileOpen, setIsFullProfileOpen] = useState(false);
  const [isConversationDrawerOpen, setIsConversationDrawerOpen] = useState(false);

  // Accordion state for expanded payment item (default NOT open)
  const [expandedPaymentId, setExpandedPaymentId] = useState<string | null>(null);

  const payments: ContactPaymentItem[] = customPayments ?? [];

  // Group payments by dateGroup (e.g. "2 October", "1 October")
  const dateGroups = Array.from(new Set(payments.map((p) => p.dateGroup)));

  // Profile drawer data derived from real friend fields
  const fullProfileData: FazerUserProfileData = {
    // Only a verified peer's handle is a real Fazer ID, unverified peers carry the @user_xxxxxx
    // fallback, which must never be resolved as a username for wallet data.
    username: friend.isVerified ? friend.handle.replace(/^@/, "") : null,
    handle: friend.handle.replace("@", ""),
    name: friend.name,
    avatarUrl: friend.avatar,
    bio: friend.bio ?? null,
    walletAddress: "",
    balanceUsdc: "0.00",
    chain: networkMode === "mainnet" ? "Base" : "Arc Testnet",
    socials: {},
  };

  const autoDeleteLabels: Record<typeof autoDeleteTime, string> = {
    off: "Off",
    "24h": "24 Hours",
    "7d": "7 Days",
    "30d": "30 Days",
    "90d": "90 Days",
  };

  const handleResetAndClose = () => {
    setCurrentView("profile");
    setExpandedPaymentId(null);
    onClose();
  };

  return (
    <>
      <DrawerPortal isOpen={isOpen} onClose={handleResetAndClose} zIndex="z-[100]">
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={`${friend.name} Profile`}
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{
            y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
          }}
          className="relative z-10 w-full max-w-xl bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col h-[85dvh] max-h-[85dvh] transform-gpu"
        >
          {/* Top native drag pill */}
          <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

          {/* Header Bar: Dynamic Back button for Payments view */}
          <div className="flex items-center justify-between px-5 sm:px-6 pt-3 pb-3 border-b border-border/50 shrink-0">
            {currentView === "payments" ? (
              <button
                type="button"
                onClick={() => setCurrentView("profile")}
                className="size-8.5 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-all cursor-pointer shrink-0"
                aria-label="Back to Contact Info"
              >
                <ArrowLeft className="size-4 stroke-[2.2]" />
              </button>
            ) : (
              <div className="size-8.5 shrink-0 pointer-events-none" aria-hidden="true" />
            )}

            <h2 className="text-[17px] font-bold tracking-tight text-foreground text-center">
              {currentView === "payments"
                ? "Payment History"
                : currentView === "auto-delete"
                ? "Auto Delete Messages"
                : "Contact Info"}
            </h2>

            <button
              type="button"
              onClick={handleResetAndClose}
              className="size-8.5 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
              aria-label="Close"
            >
              <X className="size-4 stroke-[2.2]" />
            </button>
          </div>

          {/* Body Section with smooth view transition */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain thin-scrollbar px-4 sm:px-6 py-5">
            <AnimatePresence mode="wait">
              {currentView === "profile" ? (
                /* ========================================================= */
                /* VIEW 1: CONTACT PROFILE MAIN VIEW                         */
                /* ========================================================= */
                <motion.div
                  key="view-profile"
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.16 }}
                  className="space-y-5"
                >
                  {/* 1. Hero Identity: Avatar + Name + Fazer ID + View Full Profile */}
                  <div className="flex flex-col items-center text-center space-y-2">
                    {/* Profile Avatar */}
                    <div className="relative size-24 rounded-full overflow-hidden border-2 border-border/80 shadow-xs">
                      <Image
                        src={friend.avatar}
                        alt={friend.name}
                        width={96}
                        height={96}
                        className="size-full object-cover"
                        unoptimized
                      />
                    </div>

                    {/* Name & Blue Tick */}
                    <div className="flex items-center gap-1.5 justify-center mt-1">
                      <h3 className="text-[18px] font-bold text-foreground tracking-tight">
                        {friend.name}
                      </h3>
                      {friend.isVerified && <TwitterVerifiedBadge className="size-4 shrink-0" />}
                    </div>

                    {/* Fazer ID */}
                    <p className="text-[13px] font-medium text-muted-foreground">
                      {friend.handle}
                    </p>

                    {/* View Full Profile link button */}
                    <button
                      type="button"
                      onClick={() => setIsFullProfileOpen(true)}
                      className="mt-1 text-[12.5px] font-semibold text-[#0066ff] hover:underline cursor-pointer transition-colors inline-flex items-center gap-1"
                    >
                      <span>View Full Profile</span>
                      <ExternalLink className="size-3 stroke-[2.2]" />
                    </button>
                  </div>

                  {/* 2. Action Buttons Row: [Message] [Pay] [Call] [Search] (Centered, compact medium size) */}
                  <div className="flex items-center justify-center gap-2.5 pt-1">
                    {/* Message Button */}
                    <button
                      type="button"
                      onClick={() => {
                        if (onOpenMessage) {
                          onOpenMessage();
                        } else {
                          setIsConversationDrawerOpen(true);
                        }
                      }}
                      className="w-18.5 h-12 rounded-[20px] bg-muted/40 hover:bg-muted/70 border border-border/60 flex flex-col items-center justify-center gap-1 text-foreground transition-all active:scale-95 cursor-pointer select-none"
                    >
                      <MessageSquare className="size-4 stroke-[2.2]" />
                      <span className="text-[11px] font-semibold">Message</span>
                    </button>

                    {/* Pay Button */}
                    <button
                      type="button"
                      onClick={() => onOpenSendModal?.()}
                      className="w-18.5 h-12 rounded-[20px] bg-muted/40 hover:bg-muted/70 border border-border/60 flex flex-col items-center justify-center gap-1 text-foreground transition-all active:scale-95 cursor-pointer select-none"
                    >
                      <CreditCard className="size-4 stroke-[2.2]" />
                      <span className="text-[11px] font-semibold">Pay</span>
                    </button>

                    {/* Call Button */}
                    <button
                      type="button"
                      onClick={() => onStartCall?.()}
                      className="w-18.5 h-12 rounded-[20px] bg-muted/40 hover:bg-muted/70 border border-border/60 flex flex-col items-center justify-center gap-1 text-foreground transition-all active:scale-95 cursor-pointer select-none"
                    >
                      <Phone className="size-4 stroke-[2.2]" />
                      <span className="text-[11px] font-semibold">Call</span>
                    </button>

                    {/* Search in Chat Button */}
                    <button
                      type="button"
                      onClick={() => {
                        onSearchInChat?.();
                        onClose();
                      }}
                      className="w-18.5 h-12 rounded-[20px] bg-muted/40 hover:bg-muted/70 border border-border/60 flex flex-col items-center justify-center gap-1 text-foreground transition-all active:scale-95 cursor-pointer select-none"
                    >
                      <Search className="size-4 stroke-[2.2]" />
                      <span className="text-[11px] font-semibold">Search</span>
                    </button>
                  </div>

                  {/* 3. Preferences Section: Notifications & Controls */}
                  <div className="p-4 rounded-[24px] bg-muted/30 border border-border/60 space-y-4">
                    <span className="text-[13px] font-semibold text-foreground block">
                      Preferences
                    </span>

                    {/* Message Notifications Toggle */}
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <span className="text-[14px] font-semibold text-foreground block">
                          Message Notifications
                        </span>
                        <span className="text-[11.5px] text-muted-foreground">
                          Alerts for incoming chat messages
                        </span>
                      </div>
                      <Switch
                        checked={messageNotifs}
                        onCheckedChange={(checked) => {
                          if (conversationId) void updateConversationState(conversationId, { isMuted: !checked });
                        }}
                        aria-label="Toggle message notifications"
                      />
                    </div>

                    <div className="h-px bg-border/40" />

                    {/* Call Notifications Toggle */}
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <span className="text-[14px] font-semibold text-foreground block">
                          Call Notifications
                        </span>
                        <span className="text-[11.5px] text-muted-foreground">
                          Ringtone for incoming voice calls
                        </span>
                      </div>
                      <Switch
                        checked={callNotifs}
                        onCheckedChange={setCallNotifs}
                        aria-label="Toggle call notifications"
                      />
                    </div>

                    <div className="h-px bg-border/40" />

                    {/* Chat Lock Toggle */}
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <span className="text-[14px] font-semibold text-foreground block">
                          Chat Lock
                        </span>
                        <span className="text-[11.5px] text-muted-foreground">
                          Protect this thread behind PIN / Passkey
                        </span>
                      </div>
                      <Switch
                        checked={chatLocked}
                        onCheckedChange={(checked) => {
                          if (!conversationId) return;
                          if (checked) {
                            setUnlockPinOpen(false);
                            setUnlockPin("");
                            setUnlockPinError(null);
                            void updateConversationState(conversationId, { isLocked: true });
                          } else {
                            setUnlockPin("");
                            setUnlockPinError(null);
                            setUnlockPinOpen(true);
                          }
                        }}
                        aria-label="Toggle chat lock"
                      />
                    </div>

                    {unlockPinOpen ? (
                      <form
                        className="mt-1 space-y-2.5"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!conversationId || unlockPin.length < 4 || unlockPinBusy) return;
                          setUnlockPinBusy(true);
                          setUnlockPinError(null);
                          try {
                            const res = await updateConversationState(conversationId, { isLocked: false, lockPin: unlockPin });
                            if (res && !res.ok) {
                              setUnlockPinError(res.status === 403 ? "Incorrect Chat Lock PIN." : "Couldn't unlock. Try again.");
                              void refreshConversations();
                              return;
                            }
                            setUnlockPinOpen(false);
                            setUnlockPin("");
                          } finally {
                            setUnlockPinBusy(false);
                          }
                        }}
                      >
                        <input
                          type="password"
                          inputMode="numeric"
                          maxLength={8}
                          placeholder="Chat Lock PIN"
                          value={unlockPin}
                          onChange={(e) => {
                            setUnlockPin(e.target.value.replace(/\D/g, "").slice(0, 8));
                            setUnlockPinError(null);
                          }}
                          autoFocus
                          aria-label="Chat Lock PIN"
                          className="w-full h-11 px-4 rounded-2xl bg-muted/40 border border-border text-center text-[16px] fazer-mono tracking-[0.3em] text-foreground outline-none focus:border-foreground/40"
                        />
                        {unlockPinError ? (
                          <p role="alert" className="text-[12.5px] font-medium text-destructive text-center">
                            {unlockPinError}
                          </p>
                        ) : null}
                        <div className="flex gap-2">
                          <button
                            type="submit"
                            disabled={unlockPinBusy || unlockPin.length < 4}
                            className="flex-1 h-10 rounded-full bg-theme-btn text-white text-[13.5px] font-semibold hover:opacity-95 disabled:opacity-40 cursor-pointer"
                          >
                            {unlockPinBusy ? "Unlocking…" : "Unlock chat"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setUnlockPinOpen(false);
                              setUnlockPin("");
                              setUnlockPinError(null);
                            }}
                            disabled={unlockPinBusy}
                            className="h-10 px-4 rounded-full bg-muted text-[13.5px] font-semibold text-foreground hover:bg-muted/80 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : null}

                    <div className="h-px bg-border/40" />

                    {/* Verify E2EE Safety Number */}
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={() => setIsSafetyOpen((prev) => !prev)}
                        className="w-full flex items-center justify-between gap-4 text-left cursor-pointer"
                      >
                        <div className="min-w-0">
                          <span className="text-[14px] font-semibold text-foreground flex items-center gap-1.5">
                            <Lock className="size-3.5 text-muted-foreground" />
                            <span>Encryption Safety Number</span>
                          </span>
                          <span className="text-[11.5px] text-muted-foreground block">
                            Verify end-to-end keys with {friend.name}
                          </span>
                        </div>
                        <ChevronDown
                          className={cn(
                            "size-4 text-muted-foreground transition-transform duration-200 stroke-[2.2] shrink-0",
                            isSafetyOpen && "rotate-180",
                          )}
                        />
                      </button>
                      {isSafetyOpen ? (
                        <div className="p-3 rounded-2xl bg-card border border-border/60 text-center">
                          {safetyNumber ? (
                            <p className="fazer-mono text-[12px] leading-relaxed tracking-wider text-foreground break-words">
                              {safetyNumber}
                            </p>
                          ) : (
                            <p className="text-[12px] text-muted-foreground">
                              Waiting for {friend.name} to activate E2EE keys.
                            </p>
                          )}
                        </div>
                      ) : null}
                    </div>

                    <div className="h-px bg-border/40" />

                    {/* Message Auto Delete Row with Right-Side Option Slide trigger */}
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <span className="text-[14px] font-semibold text-foreground block">
                          Message Auto Delete
                        </span>
                        <span className="text-[11.5px] text-muted-foreground">
                          Auto-expire messages after chosen duration
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => setCurrentView("auto-delete")}
                        className="h-9 px-3 rounded-[14px] bg-card hover:bg-muted/80 border border-border/70 flex items-center gap-2 text-foreground transition-all cursor-pointer select-none active:scale-95 shrink-0"
                      >
                        <span className="text-[13px] font-medium text-foreground">
                          {autoDeleteLabels[autoDeleteTime]}
                        </span>
                        <ChevronDown className="size-4 text-muted-foreground -rotate-90 stroke-[2.2]" />
                      </button>
                    </div>
                  </div>

                  {/* 4. Dedicated Payments Navigation Card (Above Clear Chat) */}
                  <button
                    type="button"
                    onClick={() => setCurrentView("payments")}
                    className="w-full h-13 px-4 rounded-[20px] bg-muted/40 hover:bg-muted/70 border border-border/60 flex items-center justify-between text-foreground transition-all active:scale-98 cursor-pointer select-none group"
                  >
                    <div className="flex items-center gap-3">
                      <div className="size-8.5 rounded-full bg-muted flex items-center justify-center border border-border/60 text-foreground">
                        <CreditCard className="size-4 stroke-[2]" />
                      </div>
                      <span className="text-[14px] font-semibold text-foreground">
                        Payments History
                      </span>
                    </div>
                    <ChevronDown className="size-4 text-muted-foreground group-hover:text-foreground transition-transform -rotate-90 stroke-[2.2]" />
                  </button>

                  {/* 5. Danger Actions in Red Font: Clear Chat & Block User */}
                  <div className="p-3 rounded-[24px] bg-muted/20 border border-border/50 space-y-1">
                    {/* Clear Chat */}
                    <button
                      type="button"
                      onClick={() => {
                        onClearChat?.();
                        onClose();
                      }}
                      className="w-full flex items-center gap-3 px-4 py-3 rounded-[18px] text-[13.5px] font-semibold text-destructive hover:bg-destructive/10 active:scale-[0.98] transition-all cursor-pointer text-left"
                    >
                      <Trash2 className="size-4.5 stroke-[2] shrink-0" />
                      <span>Clear Chat</span>
                    </button>

                    {/* Block User */}
                    <button
                      type="button"
                      onClick={() => {
                        onBlockUser?.();
                        onClose();
                      }}
                      className="w-full flex items-center gap-3 px-4 py-3 rounded-[18px] text-[13.5px] font-semibold text-destructive hover:bg-destructive/10 active:scale-[0.98] transition-all cursor-pointer text-left"
                    >
                      <UserX className="size-4.5 stroke-[2] shrink-0" />
                      <span>Block User</span>
                    </button>
                  </div>
                </motion.div>
              ) : currentView === "payments" ? (
                /* ========================================================= */
                /* VIEW 2: DEDICATED PAYMENTS HISTORY SECTION                */
                /* ========================================================= */
                <motion.div
                  key="view-payments"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 10 }}
                  transition={{ duration: 0.16 }}
                  className="space-y-6 select-none"
                >
                  {payments.length === 0 ? (
                    <div className="py-12 text-center text-[13.5px] text-muted-foreground">
                      No payments in this chat yet.
                    </div>
                  ) : null}
                  {dateGroups.map((dateGroup) => {
                    const groupItems = payments.filter((p) => p.dateGroup === dateGroup);

                    return (
                      <div key={dateGroup} className="space-y-2">
                        {/* Date Header: e.g. "1 October" / "2 October" */}
                        <div className="px-2">
                          <span className="text-[12.5px] font-bold text-muted-foreground uppercase tracking-wider">
                            {dateGroup}
                          </span>
                        </div>

                        {/* Payment Cards under this Date */}
                        <div className="space-y-2.5">
                          {groupItems.map((p) => {
                            const isExpanded = expandedPaymentId === p.id;
                            const isSent = p.type === "sent";

                            return (
                              <div
                                key={p.id}
                                className={cn(
                                  "rounded-[22px] transition-all duration-200 overflow-hidden border",
                                  isExpanded
                                    ? "bg-card border-border/90 shadow-none"
                                    : "bg-muted/30 hover:bg-muted/60 border-border/50"
                                )}
                              >
                                {/* Collapsed single line header: (fazer chat profile) (Sent/Received) (usdc logo) 100 USDC */}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedPaymentId((prev) => (prev === p.id ? null : p.id))
                                  }
                                  aria-expanded={isExpanded}
                                  className="w-full p-3.5 flex items-center justify-between gap-3 text-left cursor-pointer transition-colors"
                                >
                                  {/* Left: Contact Avatar + Sent / Received badge */}
                                  <div className="flex items-center gap-3 min-w-0">
                                    <div className="relative size-10 rounded-full overflow-hidden shrink-0 border border-border/80">
                                      <Image
                                        src={p.recipient.avatar}
                                        alt={p.recipient.name}
                                        width={40}
                                        height={40}
                                        className="size-full object-cover"
                                        unoptimized
                                      />
                                    </div>
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="text-[14px] font-bold text-foreground block truncate">
                                          {p.recipient.name}
                                        </span>
                                        {(friend.isBlocked || p.recipient.isBlocked) && (
                                          <BlockedUserBadge />
                                        )}
                                      </div>
                                      <span
                                        className={cn(
                                          "text-[11.5px] font-semibold block capitalize",
                                          isSent ? "text-muted-foreground" : "text-success"
                                        )}
                                      >
                                        {isSent ? "Sent" : "Received"}
                                      </span>
                                    </div>
                                  </div>

                                  {/* Right: (usdc logo) Amount + Chevron */}
                                  <div className="flex items-center gap-2 shrink-0">
                                    <div className="flex items-center gap-1.5 font-bold text-[15px] fazer-num text-foreground">
                                      <AssetTokenIcon symbol={p.token} size={18} className="size-4.5 shrink-0" />
                                      <span>
                                        {isSent ? `-${p.amount}` : `+${p.amount}`}{" "}
                                        <span className="text-[12px] font-semibold text-muted-foreground">
                                          {(p.token ?? "USDC").toUpperCase()}
                                        </span>
                                      </span>
                                    </div>

                                    <ChevronDown
                                      className={cn(
                                        "size-4 text-muted-foreground transition-transform duration-200 stroke-[2.2]",
                                        isExpanded && "rotate-180 text-foreground"
                                      )}
                                    />
                                  </div>
                                </button>

                                {/* Expandable Details: default NOT open */}
                                <AnimatePresence initial={false}>
                                  {isExpanded && (
                                    <motion.div
                                      initial={{ height: 0, opacity: 0 }}
                                      animate={{ height: "auto", opacity: 1 }}
                                      exit={{ height: 0, opacity: 0 }}
                                      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                                      className="overflow-hidden"
                                    >
                                      <div className="border-t fazer-hairline p-4 space-y-3 text-[13px] bg-muted/10">
                                        {/* Recipient */}
                                        <div className="flex items-center justify-between gap-3">
                                          <span className="text-muted-foreground font-medium">
                                            {isSent ? "Recipient" : "Sender"}
                                          </span>
                                          <div className="flex items-center gap-1.5 font-semibold text-foreground">
                                            <div className="size-4.5 rounded-full overflow-hidden shrink-0 border border-border/60">
                                              <Image
                                                src={p.recipient.avatar}
                                                alt={p.recipient.name}
                                                width={18}
                                                height={18}
                                                className="size-full object-cover"
                                                unoptimized
                                              />
                                            </div>
                                            <span>{p.recipient.name}</span>
                                            {(friend.isBlocked || p.recipient.isBlocked) && (
                                              <BlockedUserBadge />
                                            )}
                                          </div>
                                        </div>

                                        {/* Tx Hash / Explorer (Moved right under Recipient) */}
                                        {p.txHash ? (
                                          <div className="flex items-center justify-between gap-3">
                                            <span className="text-muted-foreground font-medium">Tx Hash</span>
                                            <a
                                              href={txUrl(p.txHash)}
                                              target="_blank"
                                              rel="noreferrer"
                                              className="inline-flex items-center gap-1 font-semibold text-[#0066ff] hover:underline"
                                            >
                                              <span>View on Explorer</span>
                                              <ArrowUpRight className="size-3.5 stroke-[2.2]" />
                                            </a>
                                          </div>
                                        ) : null}

                                        {/* Amount */}
                                        <div className="flex items-center justify-between gap-3">
                                          <span className="text-muted-foreground font-medium">Amount</span>
                                          <span className="font-semibold text-foreground fazer-num">
                                            {p.amount}.00 USDC
                                          </span>
                                        </div>

                                        {/* Chain */}
                                        <div className="flex items-center justify-between gap-3">
                                          <span className="text-muted-foreground font-medium">Chain</span>
                                          <div className="flex items-center gap-1.5 font-semibold text-foreground">
                                            <Image
                                              src={/base/i.test(p.chain) ? "/brand/base.svg" : "/brand/arc.svg"}
                                              alt={/base/i.test(p.chain) ? "Base" : "Arc"}
                                              width={16}
                                              height={16}
                                              className="size-4 shrink-0"
                                            />
                                            <span>{p.chain}</span>
                                          </div>
                                        </div>

                                        {/* Date/Time */}
                                        <div className="flex items-center justify-between gap-3">
                                          <span className="text-muted-foreground font-medium">Date/Time</span>
                                          <span className="font-medium text-foreground fazer-num">
                                            {p.dateTime}
                                          </span>
                                        </div>

                                        {/* Bottom Status Confirmation Banner (Clean Monochrome Porcelain / Fazer Standard) */}
                                        <div className="mt-2.5 px-4 py-2.5 rounded-[18px] bg-muted/40 dark:bg-muted/20 border border-border/60 text-center">
                                          <p className="text-[12.5px] font-semibold text-foreground tracking-tight">
                                            {isSent
                                              ? `Successfully Sent ${p.amount} USDC`
                                              : `Successfully You Received Payment from this user`}
                                          </p>
                                        </div>
                                      </div>
                                    </motion.div>
                                  )}
                                </AnimatePresence>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </motion.div>
              ) : (
                /* ========================================================= */
                /* VIEW 3: AUTO DELETE MESSAGES SUB-VIEW SLIDE               */
                /* ========================================================= */
                <motion.div
                  key="view-auto-delete"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 10 }}
                  transition={{ duration: 0.16 }}
                  className="space-y-4 select-none"
                >

                  <div className="space-y-2">
                    {(
                      [
                        { id: "off", title: "Off", desc: "Messages do not expire" },
                        { id: "24h", title: "24 Hours", desc: "Disappears after 1 day" },
                        { id: "7d", title: "7 Days", desc: "Disappears after 1 week" },
                        { id: "30d", title: "30 Days", desc: "Disappears after 1 month" },
                        { id: "90d", title: "90 Days", desc: "Disappears after 3 months" },
                      ] as const
                    ).map((opt) => {
                      const isSelected = autoDeleteTime === opt.id;

                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            if (conversationId) void updateConversationState(conversationId, { autoDeleteTime: opt.id });
                            setCurrentView("profile");
                          }}
                          className={cn(
                            "w-full flex items-center justify-between p-4 rounded-[20px] border transition-all cursor-pointer text-left",
                            isSelected
                              ? "bg-card border-foreground/30 shadow-xs"
                              : "bg-muted/30 border-border/50 hover:bg-muted/60"
                          )}
                        >
                          <div>
                            <span className="text-[14px] font-semibold text-foreground block">
                              {opt.title}
                            </span>
                            <span className="text-[12px] text-muted-foreground block mt-0.5">
                              {opt.desc}
                            </span>
                          </div>

                          {isSelected && (
                            <div className="size-6 rounded-full bg-[#0066ff] text-white flex items-center justify-center shrink-0">
                              <Check className="size-3.5 stroke-[2.6]" />
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </motion.div>
      </DrawerPortal>

      {/* Full Fazer Profile Drawer (when user clicks 'View Full Profile') */}
      <UserProfileDrawer
        isOpen={isFullProfileOpen}
        onClose={() => setIsFullProfileOpen(false)}
        user={fullProfileData}
      />

      {/* Message Chat Drawer in Canonical FAZER_WIZARD Slide-Up Sheet */}
      <ChatConversationDrawer
        isOpen={isConversationDrawerOpen}
        onClose={() => setIsConversationDrawerOpen(false)}
        friend={friend}
      />
    </>
  );
}
