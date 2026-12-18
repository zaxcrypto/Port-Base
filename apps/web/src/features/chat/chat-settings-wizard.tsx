"use client";

import { useMemo, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  Bell,
  Phone,
  Shield,
  Timer,
  User,
  UserX,
  Lock,
  CreditCard,
  ChevronDown,
  ChevronRight,
  ArrowLeft,
  X,
  Check,
  Plus,
} from "lucide-react";
import { DrawerPortal } from "@/components/drawer-shell";
import { usePushNotifications } from "@/components/push-notifications";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useNetworkMode } from "@/lib/network-mode-client";
import { useChat } from "./chat-context";
import type { ChatAutoDeleteOption } from "./types";

export interface ChatSettingsWizardProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenOwnProfile?: () => void;
  onOpenChangeE2eePin?: () => void;
  /** Lands directly on a sub-view when opened (e.g. "chat-lock" for PIN setup). */
  initialView?: "root" | "chat-lock";
}

type WizardView =
  | "root"
  | "notifications"
  | "calls"
  | "privacy"
  | "auto-delete"
  | "blocked"
  | "chat-lock"
  | "payments";

export function ChatSettingsWizard({
  isOpen,
  onClose,
  onOpenOwnProfile,
  onOpenChangeE2eePin,
  initialView,
}: ChatSettingsWizardProps) {
  const { settings, updateSettings, blockedUsers, unblockUser, setChatLockPin, removeChatLockPin, conversations } = useChat();
  const [networkMode] = useNetworkMode();
  const push = usePushNotifications();
  const [currentView, setCurrentView] = useState<WizardView>("root");
  // Apply the caller's requested sub-view synchronously during render (the React-sanctioned
  // adjust-during-render pattern, so opening straight to "chat-lock" never flashes "root").
  const [appliedInitialView, setAppliedInitialView] = useState<"root" | "chat-lock" | null>(null);
  if (!isOpen && appliedInitialView !== null) {
    setAppliedInitialView(null);
  } else if (isOpen && initialView && appliedInitialView !== initialView) {
    setAppliedInitialView(initialView);
    setCurrentView(initialView);
  }

  // Option 1: Notifications (backed by real-time /api/chat/settings)
  const chatNotifs = settings.chatNotifications;
  const setChatNotifs = (v: boolean) => void updateSettings({ chatNotifications: v });
  const callNotifs = settings.callNotifications;
  const setCallNotifs = (v: boolean) => void updateSettings({ callNotifications: v });
  const paymentNotifs = settings.paymentNotifications;
  const setPaymentNotifs = (v: boolean) => void updateSettings({ paymentNotifications: v });

  // Option 2: Calls (backed by real-time /api/chat/settings)
  const receiveAudioCalls = settings.receiveAudioCalls;
  const setReceiveAudioCalls = (v: boolean) => void updateSettings({ receiveAudioCalls: v });
  const allowedUsersOnly = settings.allowedCallersOnly;
  const setAllowedUsersOnly = (v: boolean) => void updateSettings({ allowedCallersOnly: v });
  const [isSeeUsersOpen, setIsSeeUsersOpen] = useState(false);
  const allowedUsers = settings.allowedCallerHandles;
  const [newUserHandle, setNewUserHandle] = useState("");

  // Option 3: Privacy (backed by real-time /api/chat/settings)
  const onlineStatus = settings.showOnlineStatus;
  const setOnlineStatus = (v: boolean) => void updateSettings({ showOnlineStatus: v });
  const readReceipts = settings.sendReadReceipts;
  const setReadReceipts = (v: boolean) => void updateSettings({ sendReadReceipts: v });
  const newChatsFrom = settings.newChatsFrom;

  // Option 4: Auto Delete (backed by real-time /api/chat/settings)
  const autoDeleteTime = settings.autoDeleteTime;
  const setAutoDeleteTime = (v: ChatAutoDeleteOption) => void updateSettings({ autoDeleteTime: v });
  const [isOtherOptionsOpen, setIsOtherOptionsOpen] = useState(false);

  // Option 5: Blocked Accounts (backed by real-time /api/chat/blocks)
  const blockedAccounts = blockedUsers;

  const inChatPaymentCount = useMemo(
    () => conversations.reduce((n, c) => n + c.messages.filter((m) => m.kind === "payment").length, 0),
    [conversations],
  );

  // Option 6: Chat Lock (backed by scrypt-hashed /api/chat/settings/lock-pin)
  const [lockPin, setLockPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [currentPin, setCurrentPin] = useState("");
  const [removingPin, setRemovingPin] = useState(false);
  const isPinSet = settings.hasLockPin;
  const [lockError, setLockError] = useState("");
  const [lockSuccess, setLockSuccess] = useState("");
  const [savingPin, setSavingPin] = useState(false);

  const handleAddAllowedUser = () => {
    const handle = newUserHandle.trim().toLowerCase();
    if (!handle) return;
    const formatted = handle.startsWith("@") ? handle : `@${handle}`;
    if (!allowedUsers.includes(formatted)) {
      void updateSettings({ allowedCallerHandles: [...allowedUsers, formatted] });
    }
    setNewUserHandle("");
  };

  const handleRemoveAllowedUser = (handle: string) => {
    void updateSettings({ allowedCallerHandles: allowedUsers.filter((u) => u !== handle) });
  };

  const handleUnblock = (id: string) => {
    void unblockUser(id);
  };

  const handleSavePin = async () => {
    setLockSuccess("");
    if (!/^\d{4,8}$/.test(lockPin)) {
      setLockError("PIN must be 4 to 8 digits");
      return;
    }
    if (lockPin !== confirmPin) {
      setLockError("PINs do not match");
      return;
    }
    setSavingPin(true);
    try {
      const res = await setChatLockPin(lockPin, isPinSet ? currentPin : undefined);
      if (!res.ok) {
        setLockError(res.error ?? "Could not save PIN");
        return;
      }
      setLockPin("");
      setConfirmPin("");
      setCurrentPin("");
      setLockError("");
      setLockSuccess("Chat Lock PIN saved");
    } finally {
      setSavingPin(false);
    }
  };

  const handleRemovePin = async () => {
    setLockSuccess("");
    if (!/^\d{4,8}$/.test(currentPin)) {
      setLockError("Enter your current PIN to remove it");
      return;
    }
    setRemovingPin(true);
    try {
      const res = await removeChatLockPin(currentPin);
      if (!res.ok) {
        setLockError(res.error ?? "Could not remove PIN");
        return;
      }
      setCurrentPin("");
      setLockError("");
      setLockSuccess("Chat Lock PIN removed");
    } finally {
      setRemovingPin(false);
    }
  };

  const handleResetWizard = () => {
    setCurrentView("root");
    onClose();
  };

  const autoDeleteLabels: Record<typeof autoDeleteTime, string> = {
    off: "Off",
    "24h": "24 Hours",
    "7d": "7 Days",
    "30d": "30 Days",
    "90d": "90 Days",
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={handleResetWizard} zIndex="z-[100]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Chat Settings"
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

        {/* Header: Title + Back (if sub-view) + Close */}
        <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3 pb-3 border-b border-border/50 shrink-0">
          {currentView !== "root" ? (
            <button
              type="button"
              onClick={() => setCurrentView("root")}
              className="size-8.5 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-all cursor-pointer shrink-0"
              aria-label="Back"
            >
              <ArrowLeft className="size-4 stroke-[2.2]" />
            </button>
          ) : (
            <div className="size-8.5 shrink-0 pointer-events-none" aria-hidden="true" />
          )}

          <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
            {currentView === "root" && "Chat Settings"}
            {currentView === "notifications" && "Notifications"}
            {currentView === "calls" && "Call Settings"}
            {currentView === "privacy" && "Privacy"}
            {currentView === "auto-delete" && "Auto Delete Messages"}
            {currentView === "blocked" && "Blocked Accounts"}
            {currentView === "chat-lock" && "Chat Lock Settings"}
            {currentView === "payments" && "Payments"}
          </h2>

          <button
            type="button"
            onClick={handleResetWizard}
            className="size-8.5 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="size-4 stroke-[2.2]" />
          </button>
        </div>

        {/* Scrollable Wizard Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain thin-scrollbar px-4 sm:px-6 py-4">
          <AnimatePresence mode="wait">
            {/* ================================================================= */}
            {/* ROOT MENU: Single-line clean items, medium height, Fazer style   */}
            {/* ================================================================= */}
            {currentView === "root" && (
              <motion.div
                key="view-root"
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -10 }}
                transition={{ duration: 0.16 }}
                className="space-y-1.5 select-none"
              >
                {/* 0. Chat Profile: View Own Profile */}
                <button
                  type="button"
                  onClick={() => {
                    handleResetWizard();
                    onOpenOwnProfile?.();
                  }}
                  className="w-full h-12 flex items-center justify-between px-4 rounded-[18px] bg-muted/40 hover:bg-muted/70 border border-border/50 text-foreground transition-all active:scale-[0.99] cursor-pointer group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <User className="size-4.5 text-foreground stroke-[2] shrink-0" />
                    <span className="text-[14px] font-semibold tracking-tight text-foreground truncate">
                      Chat Profile
                    </span>
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0 stroke-[2]" />
                </button>

                {/* 1. Notifications */}
                <button
                  type="button"
                  onClick={() => setCurrentView("notifications")}
                  className="w-full h-12 flex items-center justify-between px-4 rounded-[18px] bg-muted/40 hover:bg-muted/70 border border-border/50 text-foreground transition-all active:scale-[0.99] cursor-pointer group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Bell className="size-4.5 text-foreground stroke-[2] shrink-0" />
                    <span className="text-[14px] font-semibold tracking-tight text-foreground truncate">
                      Notifications
                    </span>
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0 stroke-[2]" />
                </button>

                {/* 2. Call settings */}
                <button
                  type="button"
                  onClick={() => setCurrentView("calls")}
                  className="w-full h-12 flex items-center justify-between px-4 rounded-[18px] bg-muted/40 hover:bg-muted/70 border border-border/50 text-foreground transition-all active:scale-[0.99] cursor-pointer group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Phone className="size-4.5 text-foreground stroke-[2] shrink-0" />
                    <span className="text-[14px] font-semibold tracking-tight text-foreground truncate">
                      Call Settings
                    </span>
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0 stroke-[2]" />
                </button>

                {/* 3. Privacy */}
                <button
                  type="button"
                  onClick={() => setCurrentView("privacy")}
                  className="w-full h-12 flex items-center justify-between px-4 rounded-[18px] bg-muted/40 hover:bg-muted/70 border border-border/50 text-foreground transition-all active:scale-[0.99] cursor-pointer group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Shield className="size-4.5 text-foreground stroke-[2] shrink-0" />
                    <span className="text-[14px] font-semibold tracking-tight text-foreground truncate">
                      Privacy
                    </span>
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0 stroke-[2]" />
                </button>

                {/* 4. Message Auto Delete */}
                <button
                  type="button"
                  onClick={() => setCurrentView("auto-delete")}
                  className="w-full h-12 flex items-center justify-between px-4 rounded-[18px] bg-muted/40 hover:bg-muted/70 border border-border/50 text-foreground transition-all active:scale-[0.99] cursor-pointer group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Timer className="size-4.5 text-foreground stroke-[2] shrink-0" />
                    <span className="text-[14px] font-semibold tracking-tight text-foreground truncate">
                      Message Auto Delete
                    </span>
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0 stroke-[2]" />
                </button>

                {/* 5. Blocked Accounts */}
                <button
                  type="button"
                  onClick={() => setCurrentView("blocked")}
                  className="w-full h-12 flex items-center justify-between px-4 rounded-[18px] bg-muted/40 hover:bg-muted/70 border border-border/50 text-foreground transition-all active:scale-[0.99] cursor-pointer group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <UserX className="size-4.5 text-foreground stroke-[2] shrink-0" />
                    <span className="text-[14px] font-semibold tracking-tight text-foreground truncate">
                      Blocked Accounts
                    </span>
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0 stroke-[2]" />
                </button>

                {/* 6. Chat Lock settings */}
                <button
                  type="button"
                  onClick={() => setCurrentView("chat-lock")}
                  className="w-full h-12 flex items-center justify-between px-4 rounded-[18px] bg-muted/40 hover:bg-muted/70 border border-border/50 text-foreground transition-all active:scale-[0.99] cursor-pointer group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Lock className="size-4.5 text-foreground stroke-[2] shrink-0" />
                    <span className="text-[14px] font-semibold tracking-tight text-foreground truncate">
                      Chat Lock Settings
                    </span>
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0 stroke-[2]" />
                </button>

                {/* 7. Payments */}
                <button
                  type="button"
                  onClick={() => setCurrentView("payments")}
                  className="w-full h-12 flex items-center justify-between px-4 rounded-[18px] bg-muted/40 hover:bg-muted/70 border border-border/50 text-foreground transition-all active:scale-[0.99] cursor-pointer group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <CreditCard className="size-4.5 text-foreground stroke-[2] shrink-0" />
                    <span className="text-[14px] font-semibold tracking-tight text-foreground truncate">
                      Payments
                    </span>
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0 stroke-[2]" />
                </button>
              </motion.div>
            )}

            {/* ================================================================= */}
            {/* 1. NOTIFICATIONS VIEW                                             */}
            {/* ================================================================= */}
            {currentView === "notifications" && (
              <motion.div
                key="view-notifications"
                initial={{ opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 10 }}
                transition={{ duration: 0.16 }}
                className="space-y-3"
              >
                <div className="p-4 rounded-[24px] bg-muted/30 border border-border/60 space-y-4">
                  {/* Chat notifications */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <span className="text-[14.5px] font-semibold text-foreground block">
                        Chat Notifications
                      </span>
                      <span className="text-[12px] text-muted-foreground">
                        Instant alerts when someone messages you
                      </span>
                    </div>
                    <Switch
                      checked={chatNotifs}
                      onCheckedChange={setChatNotifs}
                      aria-label="Toggle chat notifications"
                    />
                  </div>

                  <div className="h-px bg-border/40" />

                  {/* Call notifications */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <span className="text-[14.5px] font-semibold text-foreground block">
                        Call Notifications
                      </span>
                      <span className="text-[12px] text-muted-foreground">
                        Ringtone and banners for incoming voice calls
                      </span>
                    </div>
                    <Switch
                      checked={callNotifs}
                      onCheckedChange={setCallNotifs}
                      aria-label="Toggle call notifications"
                    />
                  </div>

                  <div className="h-px bg-border/40" />

                  {/* Payment notifications */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <span className="text-[14.5px] font-semibold text-foreground block">
                        Payment Notifications
                      </span>
                      <span className="text-[12px] text-muted-foreground">
                        Alerts for USDC peer transfers & payment claims
                      </span>
                    </div>
                    <Switch
                      checked={paymentNotifs}
                      onCheckedChange={setPaymentNotifs}
                      aria-label="Toggle payment notifications"
                    />
                  </div>
                </div>
              </motion.div>
            )}

            {/* ================================================================= */}
            {/* 2. CALL SETTINGS VIEW                                             */}
            {/* ================================================================= */}
            {currentView === "calls" && (
              <motion.div
                key="view-calls"
                initial={{ opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 10 }}
                transition={{ duration: 0.16 }}
                className="space-y-4"
              >
                <div className="p-4 rounded-[24px] bg-muted/30 border border-border/60 space-y-4">
                  {/* Receive Audio Calls */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <span className="text-[14.5px] font-semibold text-foreground block">
                        Receive Audio Calls
                      </span>
                      <span className="text-[12px] text-muted-foreground">
                        Allow peer-to-peer WebRTC voice calls
                      </span>
                    </div>
                    <Switch
                      checked={receiveAudioCalls}
                      onCheckedChange={setReceiveAudioCalls}
                      aria-label="Toggle receive audio calls"
                    />
                  </div>

                  <div className="h-px bg-border/40" />

                  {/* OS push delivery for this device */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <span className="text-[14.5px] font-semibold text-foreground block">
                        Push Notifications
                      </span>
                      <span className="text-[12px] text-muted-foreground">
                        {push.support === "ios-standalone-required"
                          ? "Add Fazer to Home Screen to enable on iPhone"
                          : "Calls, payments and updates when Fazer is closed"}
                      </span>
                    </div>
                    <Switch
                      checked={push.enabled}
                      disabled={push.busy || push.support === "unsupported"}
                      onCheckedChange={(checked) => {
                        if (checked) void push.enable();
                        else void push.disable();
                      }}
                      aria-label="Toggle push notifications"
                    />
                  </div>

                  <div className="h-px bg-border/40" />

                  {/* Receive calls from Allowed users only */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <span className="text-[14.5px] font-semibold text-foreground block">
                        Calls from Allowed Users Only
                      </span>
                      <span className="text-[12px] text-muted-foreground">
                        Restricts calls exclusively to your approved list
                      </span>
                    </div>
                    <Switch
                      checked={allowedUsersOnly}
                      onCheckedChange={setAllowedUsersOnly}
                      disabled={!receiveAudioCalls}
                      aria-label="Toggle allowed users only"
                    />
                  </div>
                </div>

                {/* Allowed Users Section: Slides down ONLY when allowedUsersOnly toggle is true */}
                <AnimatePresence>
                  {allowedUsersOnly && (
                    <motion.div
                      initial={{ opacity: 0, height: 0, y: -8 }}
                      animate={{ opacity: 1, height: "auto", y: 0 }}
                      exit={{ opacity: 0, height: 0, y: -8 }}
                      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                      className="overflow-hidden"
                    >
                      <div className="p-4 rounded-[24px] bg-muted/30 border border-border/60 space-y-3.5 select-none">
                        <span className="text-[13px] font-semibold text-foreground block">
                          Add Allowed Caller (@fazer ID)
                        </span>

                        {/* Add user input */}
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            placeholder="e.g. @alice or alice"
                            value={newUserHandle}
                            onChange={(e) => setNewUserHandle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                handleAddAllowedUser();
                              }
                            }}
                            className="flex-1 h-9.5 px-3.5 rounded-full bg-card border border-border/70 text-[13px] text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-foreground/30 transition-all"
                          />
                          <button
                            type="button"
                            onClick={handleAddAllowedUser}
                            disabled={!newUserHandle.trim()}
                            className="size-9.5 rounded-full bg-theme-btn text-white disabled:opacity-40 flex items-center justify-center transition-all cursor-pointer shrink-0 hover:opacity-95 active:scale-95"
                            aria-label="Add caller"
                          >
                            <Plus className="size-4 stroke-[2.2]" />
                          </button>
                        </div>

                        {/* Centered Middle: See Users (dropdown trigger) */}
                        <div className="pt-1 flex flex-col items-center">
                          <button
                            type="button"
                            onClick={() => setIsSeeUsersOpen((prev) => !prev)}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-muted/60 hover:bg-muted text-[12.5px] font-semibold text-foreground border border-border/60 transition-all active:scale-95 cursor-pointer"
                            aria-expanded={isSeeUsersOpen}
                          >
                            <span>See Users</span>
                            <span className="px-1.5 py-0.2 rounded-full text-[10.5px] bg-card text-muted-foreground border border-border/60">
                              {allowedUsers.length}
                            </span>
                            <ChevronDown
                              className={cn(
                                "size-3.5 text-muted-foreground transition-transform duration-200 stroke-[2.2]",
                                isSeeUsersOpen && "rotate-180"
                              )}
                            />
                          </button>

                          {/* See Users Dropdown list */}
                          <AnimatePresence>
                            {isSeeUsersOpen && (
                              <motion.div
                                initial={{ opacity: 0, height: 0, y: -4 }}
                                animate={{ opacity: 1, height: "auto", y: 0 }}
                                exit={{ opacity: 0, height: 0, y: -4 }}
                                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                                className="w-full pt-3 space-y-1.5 overflow-hidden"
                              >
                                {allowedUsers.map((handle) => (
                                  <div
                                    key={handle}
                                    className="flex items-center justify-between px-3.5 py-2 rounded-[16px] bg-card border border-border/50 text-[13px]"
                                  >
                                    <span className="font-semibold text-foreground">{handle}</span>
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveAllowedUser(handle)}
                                      className="size-7 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground flex items-center justify-center transition-colors cursor-pointer"
                                      aria-label={`Remove ${handle}`}
                                    >
                                      <X className="size-3.5 stroke-[2]" />
                                    </button>
                                  </div>
                                ))}
                                {allowedUsers.length === 0 && (
                                  <p className="text-[12px] text-muted-foreground text-center py-2">
                                    No callers added yet.
                                  </p>
                                )}
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            )}

            {/* ================================================================= */}
            {/* 3. PRIVACY VIEW                                                   */}
            {/* ================================================================= */}
            {currentView === "privacy" && (
              <motion.div
                key="view-privacy"
                initial={{ opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 10 }}
                transition={{ duration: 0.16 }}
                className="space-y-3"
              >
                <div className="p-4 rounded-[24px] bg-muted/30 border border-border/60 space-y-4">
                  {/* Online Status */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <span className="text-[14.5px] font-semibold text-foreground block">
                        Online Status
                      </span>
                      <span className="text-[12px] text-muted-foreground">
                        Show active green status indicator to your contacts
                      </span>
                    </div>
                    <Switch
                      checked={onlineStatus}
                      onCheckedChange={setOnlineStatus}
                      aria-label="Toggle online status"
                    />
                  </div>

                  <div className="h-px bg-border/40" />

                  {/* Read Receipts */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <span className="text-[14.5px] font-semibold text-foreground block">
                        Read Receipts
                      </span>
                      <span className="text-[12px] text-muted-foreground">
                        Display double checkmarks when messages are viewed
                      </span>
                    </div>
                    <Switch
                      checked={readReceipts}
                      onCheckedChange={setReadReceipts}
                      aria-label="Toggle read receipts"
                    />
                  </div>

                  <div className="h-px bg-border/40" />

                  {/* New chats */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <span className="text-[14.5px] font-semibold text-foreground block">
                        New Chats
                      </span>
                      <span className="text-[12px] text-muted-foreground">
                        Who can start a conversation with you
                      </span>
                    </div>
                    <div className="flex items-center gap-1 rounded-full bg-muted/50 dark:bg-white/[0.04] border border-border/50 p-1 shrink-0">
                      {(["everyone", "nobody"] as const).map((option) => (
                        <button
                          key={option}
                          type="button"
                          onClick={() => void updateSettings({ newChatsFrom: option })}
                          className={cn(
                            "px-3 py-1 rounded-full text-[11.5px] font-semibold transition-all cursor-pointer",
                            newChatsFrom === option
                              ? "bg-foreground text-background dark:bg-white dark:text-neutral-950"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {option === "everyone" ? "Everyone" : "No one"}
                        </button>
                      ))}
                    </div>
                  </div>

                  {onOpenChangeE2eePin ? (
                    <>
                      <div className="h-px bg-border/40" />
                      <button
                        type="button"
                        onClick={() => {
                          handleResetWizard();
                          onOpenChangeE2eePin();
                        }}
                        className="w-full flex items-center justify-between gap-4 text-left cursor-pointer group"
                      >
                        <div className="min-w-0">
                          <span className="text-[14.5px] font-semibold text-foreground block">
                            Encrypted Backup PIN
                          </span>
                          <span className="text-[12px] text-muted-foreground">
                            Change the 6-digit PIN protecting your E2EE keys
                          </span>
                        </div>
                        <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground shrink-0" />
                      </button>
                    </>
                  ) : null}
                </div>
              </motion.div>
            )}

            {/* ================================================================= */}
            {/* 4. AUTO DELETE VIEW                                               */}
            {/* ================================================================= */}
            {currentView === "auto-delete" && (
              <motion.div
                key="view-auto-delete"
                initial={{ opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 10 }}
                transition={{ duration: 0.16 }}
                className="space-y-3"
              >
                <div className="p-4 rounded-[24px] bg-muted/30 border border-border/60 space-y-3 select-none">

                  {/* Option 1: Off (Default) */}
                  <button
                    type="button"
                    onClick={() => {
                      setAutoDeleteTime("off");
                      setIsOtherOptionsOpen(false);
                    }}
                    className={cn(
                      "w-full flex items-center justify-between px-4 py-3 rounded-[18px] border transition-all cursor-pointer text-left",
                      autoDeleteTime === "off"
                        ? "bg-card border-foreground/30"
                        : "bg-transparent border-transparent hover:bg-muted/50"
                    )}
                  >
                    <div>
                      <span className="text-[14px] font-semibold text-foreground block">
                        Off (Default)
                      </span>
                      <span className="text-[11.5px] text-muted-foreground block">
                        Messages do not expire
                      </span>
                    </div>
                    {autoDeleteTime === "off" && (
                      <div className="size-6 rounded-full bg-theme-btn text-white flex items-center justify-center shrink-0">
                        <Check className="size-3.5 stroke-[2.5]" />
                      </div>
                    )}
                  </button>

                  {/* Option 2: Other Options (Dropdown Trigger) */}
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setIsOtherOptionsOpen((prev) => !prev)}
                      className={cn(
                        "w-full flex items-center justify-between px-4 py-3 rounded-[18px] border transition-all cursor-pointer text-left",
                        autoDeleteTime !== "off"
                          ? "bg-card border-foreground/30"
                          : "bg-transparent border-transparent hover:bg-muted/50"
                      )}
                      aria-expanded={isOtherOptionsOpen}
                    >
                      <div>
                        <span className="text-[14px] font-semibold text-foreground block">
                          Other Options
                        </span>
                        <span className="text-[11.5px] text-muted-foreground block">
                          {autoDeleteTime !== "off"
                            ? `Active: ${autoDeleteLabels[autoDeleteTime]}`
                            : "24 Hours, 7 Days, 30 Days, 90 Days"}
                        </span>
                      </div>
                      <ChevronDown
                        className={cn(
                          "size-4 text-muted-foreground transition-transform duration-200 stroke-[2.2] shrink-0",
                          isOtherOptionsOpen && "rotate-180"
                        )}
                      />
                    </button>

                    {/* Dropdown list of auto-delete durations */}
                    <AnimatePresence>
                      {isOtherOptionsOpen && (
                        <motion.div
                          initial={{ opacity: 0, height: 0, y: -4 }}
                          animate={{ opacity: 1, height: "auto", y: 0 }}
                          exit={{ opacity: 0, height: 0, y: -4 }}
                          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                          className="space-y-1.5 pl-2 overflow-hidden"
                        >
                          {(
                            [
                              { id: "24h", label: "24 Hours", hint: "Disappears after 1 day" },
                              { id: "7d", label: "7 Days", hint: "Disappears after 1 week" },
                              { id: "30d", label: "30 Days", hint: "Disappears after 1 month" },
                              { id: "90d", label: "90 Days", hint: "Disappears after 3 months" },
                            ] as const
                          ).map((opt) => {
                            const isSelected = autoDeleteTime === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setAutoDeleteTime(opt.id)}
                                className={cn(
                                  "w-full flex items-center justify-between px-4 py-2.5 rounded-[16px] border transition-all cursor-pointer text-left",
                                  isSelected
                                    ? "bg-card border-foreground/30"
                                    : "bg-muted/30 border-transparent hover:bg-muted/60"
                                )}
                              >
                                <div>
                                  <span className="text-[13.5px] font-semibold text-foreground block">
                                    {opt.label}
                                  </span>
                                  <span className="text-[11px] text-muted-foreground block">
                                    {opt.hint}
                                  </span>
                                </div>
                                {isSelected && (
                                  <div className="size-5 rounded-full bg-theme-btn text-white flex items-center justify-center shrink-0">
                                    <Check className="size-3 stroke-[2.5]" />
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              </motion.div>
            )}

            {/* ================================================================= */}
            {/* 5. BLOCKED ACCOUNTS VIEW                                          */}
            {/* ================================================================= */}
            {currentView === "blocked" && (
              <motion.div
                key="view-blocked"
                initial={{ opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 10 }}
                transition={{ duration: 0.16 }}
                className="space-y-3"
              >
                <div className="p-4 rounded-[24px] bg-muted/30 border border-border/60 space-y-2">
                  {blockedAccounts.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between px-4 py-3 rounded-[18px] bg-card border border-border/50 text-[13.5px]"
                    >
                      <div className="min-w-0 pr-3">
                        <span className="font-semibold text-foreground block truncate">
                          {item.name ?? item.handle}
                        </span>
                        <span className="text-[12px] text-muted-foreground truncate block">
                          {item.handle}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleUnblock(item.id)}
                        className="h-8 px-4 rounded-full bg-muted hover:bg-muted/80 text-[12.5px] font-semibold text-foreground transition-all cursor-pointer shrink-0 border border-border/60"
                      >
                        Unblock
                      </button>
                    </div>
                  ))}

                  {blockedAccounts.length === 0 && (
                    <div className="text-center py-6 text-muted-foreground text-[13px]">
                      No blocked accounts.
                    </div>
                  )}
                </div>
              </motion.div>
            )}

            {/* ================================================================= */}
            {/* 6. CHAT LOCK SETTINGS VIEW                                        */}
            {/* ================================================================= */}
            {currentView === "chat-lock" && (
              <motion.div
                key="view-chat-lock"
                initial={{ opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 10 }}
                transition={{ duration: 0.16 }}
                className="space-y-4"
              >
                <div className="p-4 rounded-[24px] bg-muted/30 border border-border/60 space-y-4">
                  {/* Notice Box: Clean monochrome Fazer style without danger icon */}
                  <div className="p-3.5 rounded-[18px] bg-muted/60 border border-border/70">
                    <p className="text-[12px] text-muted-foreground leading-relaxed">
                      <strong className="text-foreground">Important Notice:</strong> Chat Lock PIN locks your Locked Chats folder (separate from your 6-digit Encrypted Backup PIN for E2EE keys). Changing or removing your PIN requires your current PIN and keeps your conversations intact.
                    </p>
                  </div>

                  {/* Input fields */}
                  <div className="space-y-3">
                    {isPinSet ? (
                      <div>
                        <label className="text-[12.5px] font-semibold text-foreground block mb-1.5">
                          Current PIN
                        </label>
                        <input
                          type="password"
                          inputMode="numeric"
                          placeholder="4 to 8 digit PIN"
                          maxLength={8}
                          value={currentPin}
                          onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                          className="w-full h-10 px-4 rounded-full bg-card border border-border/70 text-[14px] text-foreground placeholder:text-muted-foreground/60 outline-none focus:border-foreground/30 transition-all tracking-widest text-center"
                        />
                      </div>
                    ) : null}

                    <div>
                      <label className="text-[12.5px] font-semibold text-foreground block mb-1.5">
                        {isPinSet ? "New PIN" : "Enter PIN"}
                      </label>
                      <input
                        type="password"
                        inputMode="numeric"
                        placeholder="4 to 8 digit PIN"
                        maxLength={8}
                        value={lockPin}
                        onChange={(e) => setLockPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                        className="w-full h-10 px-4 rounded-full bg-card border border-border/70 text-[14px] text-foreground placeholder:text-muted-foreground/60 outline-none focus:border-foreground/30 transition-all tracking-widest text-center"
                      />
                    </div>

                    <div>
                      <label className="text-[12.5px] font-semibold text-foreground block mb-1.5">
                        Confirm PIN
                      </label>
                      <input
                        type="password"
                        inputMode="numeric"
                        placeholder="4 to 8 digit PIN"
                        maxLength={8}
                        value={confirmPin}
                        onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                        className="w-full h-10 px-4 rounded-full bg-card border border-border/70 text-[14px] text-foreground placeholder:text-muted-foreground/60 outline-none focus:border-foreground/30 transition-all tracking-widest text-center"
                      />
                    </div>

                    {lockError && (
                      <p className="text-[12px] text-destructive text-center font-medium">
                        {lockError}
                      </p>
                    )}

                    {lockSuccess && (
                      <p className="text-[12px] text-success text-center font-medium">
                        {lockSuccess}
                      </p>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleSavePin()}
                      disabled={savingPin || !lockPin || !confirmPin || (isPinSet && !currentPin)}
                      className="w-full h-10 rounded-full bg-theme-btn hover:opacity-95 text-white text-[13.5px] font-semibold active:scale-98 transition-all cursor-pointer disabled:opacity-40 shadow-none! [box-shadow:none]!"
                    >
                      {savingPin ? "Saving…" : isPinSet ? "Update Locked PIN" : "Save Locked PIN"}
                    </button>

                    {isPinSet ? (
                      <button
                        type="button"
                        onClick={() => void handleRemovePin()}
                        disabled={removingPin || !currentPin}
                        className="w-full h-10 rounded-full bg-muted text-foreground text-[13.5px] font-semibold border border-border/70 hover:bg-muted/70 active:scale-98 transition-all cursor-pointer disabled:opacity-40"
                      >
                        {removingPin ? "Removing…" : "Remove Chat Lock PIN"}
                      </button>
                    ) : null}
                  </div>
                </div>
              </motion.div>
            )}

            {/* ================================================================= */}
            {/* 7. PAYMENTS VIEW (Placeholder for dedicated build)                */}
            {/* ================================================================= */}
            {currentView === "payments" && (
              <motion.div
                key="view-payments"
                initial={{ opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 10 }}
                transition={{ duration: 0.16 }}
                className="space-y-4"
              >
                <div className="p-5 rounded-[24px] bg-muted/30 border border-border/60 space-y-4">
                  <div className="flex items-center gap-3">
                    <div className="size-11 rounded-full bg-muted flex items-center justify-center text-foreground border border-border/60 shrink-0">
                      <CreditCard className="size-5.5 stroke-[1.8]" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-[16px] font-bold text-foreground">
                        In-Chat Payments
                      </h3>
                      <p className="text-[12px] text-muted-foreground">
                        Live summary for this account
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between rounded-2xl bg-card border border-border/60 px-4 py-3">
                      <span className="text-[13px] font-medium text-muted-foreground">Network</span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className={cn("size-2 rounded-full", networkMode === "testnet" ? "bg-[#0284c7]" : "bg-success")} />
                        <span className="text-[13px] font-semibold text-foreground">
                          {networkMode === "testnet" ? "Arc Testnet" : "Base Mainnet"}
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between rounded-2xl bg-card border border-border/60 px-4 py-3">
                      <span className="text-[13px] font-medium text-muted-foreground">Assets</span>
                      <span className="text-[13px] font-semibold text-foreground text-right">
                        {networkMode === "testnet" ? "USDC (Free - Sponsored)" : "USDC & live Base assets"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between rounded-2xl bg-card border border-border/60 px-4 py-3">
                      <span className="text-[13px] font-medium text-muted-foreground">In-chat payments</span>
                      <span className="text-[13px] font-semibold text-foreground">
                        {inChatPaymentCount}
                      </span>
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Bottom Bar: Done button */}
        <div className="p-3.5 border-t fazer-hairline flex justify-center shrink-0 bg-card">
          <button
            type="button"
            onClick={handleResetWizard}
            className="h-10 min-w-[130px] px-9 rounded-full bg-theme-btn hover:opacity-95 text-white text-[14px] font-semibold tracking-tight active:scale-95 transition-all cursor-pointer flex items-center justify-center"
          >
            Done
          </button>
        </div>
      </motion.div>
    </DrawerPortal>
  );
}

