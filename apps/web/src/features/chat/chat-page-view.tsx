"use client";

import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import Image from "next/image";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  BadgeCheck,
  Bookmark,
  Check,
  CheckCheck,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Edit2,
  Eraser,
  ExternalLink,
  Filter,
  Lock,
  MailCheck,
  Menu,
  MessageSquare,
  MoreVertical,
  Phone,
  Pin,
  PinOff,
  Reply,
  Search,
  SendHorizontal,
  Smile,
  SquarePen,
  Trash2,
  User,
  UserX,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { useRouter } from "next/navigation";
import { useChat } from "./chat-context";
import { useCall } from "./calls/call-context";
import { CallLogRow } from "./calls/call-log-row";
import { ChatSettingsWizard } from "./chat-settings-wizard";
import { toast } from "@/components/dynamic-island-toast";
import { ChatContactProfileDrawer } from "./chat-contact-profile-drawer";
import { ChatE2eePinWizard } from "./chat-e2ee-pin-wizard";
import { NewChatWizard } from "./new-chat-wizard";
import { ChatPayWizard } from "./chat-pay-wizard";
import { primaryChainIdForMode } from "@/lib/chain";
import { txUrl } from "@/lib/explorer";
import type { ChatConversation, ChatMessage, ChatPaymentData } from "./types";
import { initialThreadState } from "./conversation-map";
import { dedupeSecurityNotices } from "./message-merge";
import { useWatchdogThreadState } from "./use-thread-watchdog";
import { cn } from "@/lib/utils";
import { TwitterVerifiedBadge } from "@/components/twitter-verified-badge";
import { AppleEmojiText } from "@/components/apple-emoji";
import { AppleEmojiPicker } from "@/components/apple-emoji-picker";
import { DrawerPortal } from "@/components/drawer-shell";
import { WizardFooter } from "@/components/wizard-footer";
import { AssetTokenIcon } from "@/components/asset-token-icon";
import { UserProfileDrawer } from "@/components/user-profile-drawer";
import { useSelfProfileData } from "@/features/profile/use-self-profile";
const MobileMoreDrawer = dynamic(
  () => import("@/components/mobile-more-drawer").then((mod) => mod.MobileMoreDrawer),
  { ssr: false }
);
import { BlockedUserBadge } from "@/components/blocked-user-badge";

/**
 * Lightweight, fast animated trash bin icon inside a solid red circle.
 * The lid smoothly pops open and snaps shut on a clean loop.
 */
function AnimatedTrashBin({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "size-12 rounded-full bg-destructive text-white mx-auto flex items-center justify-center shrink-0 select-none",
        className
      )}
    >
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="overflow-visible text-white"
        aria-hidden="true"
      >
        {/* Animated Lid: Hinged at (3, 6) which lifts open and snaps shut */}
        <motion.g
          style={{ transformOrigin: "3px 6px", transformBox: "view-box" }}
          animate={{
            rotate: [0, -30, -30, 0, -4, 0, 0],
            y: [0, -1, -1, 0, -0.3, 0, 0],
          }}
          transition={{
            duration: 2.2,
            repeat: Infinity,
            repeatDelay: 0.8,
            ease: "easeInOut",
            times: [0, 0.22, 0.52, 0.72, 0.78, 0.84, 1],
          }}
        >
          <path d="M3 6h18" />
          <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
        </motion.g>

        {/* Bin Body */}
        <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
        <line x1="10" x2="10" y1="11" y2="17" />
        <line x1="14" x2="14" y1="11" y2="17" />
      </svg>
    </div>
  );
}

export interface ChatPageViewProps {
  inDrawer?: boolean;
  onCloseDrawer?: () => void;
}

export function ChatPageView({
  inDrawer = false,
  onCloseDrawer,
}: ChatPageViewProps = {}) {
  const {
    conversations,
    setConversations,
    activeConversationId,
    setActiveConversationId,
    e2eeStatus,
    isLoadingConversations,
    conversationsLoadError,
    refreshConversations,
    settings,
    callsEnabled,
    blockedUsers,
    sendMessage,
    resendMessage,
    editMessage,
    deleteMessage,
    togglePinMessage,
    toggleBookmarkMessage,
    updateConversationState,
    sendTyping,
    verifyChatLockPin,
    lockChatFolder,
    blockUser,
    isBottomNavVisibleInChat,
    setIsBottomNavVisibleInChat,
    retryThreadLoad,
    loadOlderMessages,
    registerChatSurface,
  } = useChat();
  const { startCall } = useCall();

  // Embedded drawers (ChatDrawer on /wallet or MobileMoreDrawer) mount on non-/chat routes;
  // registering on mount ensures ChatProvider boots E2EE and opens the PIN unlock prompt.
  useEffect(() => registerChatSurface(), [registerChatSurface]);

  const [isNewChatOpen, setIsNewChatOpen] = useState(false);
  const [isPayOpen, setIsPayOpen] = useState(false);
  const [isChangeE2eePinOpen, setIsChangeE2eePinOpen] = useState(false);
  const [isPinWizardDismissed, setIsPinWizardDismissed] = useState(false);

  const handleOpenNewChat = () => {
    if (e2eeStatus === "needs_setup" || e2eeStatus === "needs_unlock") {
      setIsPinWizardDismissed(false);
      return;
    }
    setIsNewChatOpen(true);
  };
  const [sendError, setSendError] = useState<string | null>(null);
  // Tri-state recipient E2EE readiness for the active thread: the effect below records the
  // backend's explicit answer per conversation, and the derived status treats everything
  // unconfirmed as "loading" - never as "not_setup". The delivery banner reads only this.
  const [peerKeyResolution, setPeerKeyResolution] = useState<{ convId: string; status: "ready" | "not_setup" } | null>(null);
  const [isLockedFolderUnlocked, setIsLockedFolderUnlocked] = useState(false);
  const [isLockGateOpen, setIsLockGateOpen] = useState(false);
  // Set when the PIN gate is opened to unlock a specific locked chat (vs the whole folder).
  const [pendingUnlockConvId, setPendingUnlockConvId] = useState<string | null>(null);
  const [lockGatePin, setLockGatePin] = useState("");
  const [lockGateError, setLockGateError] = useState<string | null>(null);
  const [verifyingLock, setVerifyingLock] = useState(false);

  const openChatLockSettings = () => {
    setChatSettingsInitialView("chat-lock");
    setIsSettingsWizardOpen(true);
  };

  const [searchQuery, setSearchQuery] = useState("");
  const [inputText, setInputText] = useState("");
  const [isEmojiPickerOpen, setIsEmojiPickerOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [isSettingsWizardOpen, setIsSettingsWizardOpen] = useState(false);
  const [chatSettingsInitialView, setChatSettingsInitialView] = useState<"root" | "chat-lock">("root");
  const [isContactProfileOpen, setIsContactProfileOpen] = useState(false);
  const [isCallConfirmOpen, setIsCallConfirmOpen] = useState(false);
  const [isMobileMoreOpen, setIsMobileMoreOpen] = useState(false);

  // In-chat message search state
  const [isChatSearchOpen, setIsChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState("");

  // Active Chat Folder: "all" (regular messages) | "archived" | "locked"
  const [activeFolder, setActiveFolder] = useState<"all" | "archived" | "locked">("all");

  // Leaving the locked folder - or hiding the tab - seals it again immediately and revokes the
  // server-side unlock cookie so previews stay redacted on any other session.
  useEffect(() => {
    if (!isLockedFolderUnlocked) return;
    const seal = () => {
      setIsLockedFolderUnlocked(false);
      void lockChatFolder();
    };
    const onVisibility = () => {
      if (document.hidden) seal();
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (activeFolder !== "locked") seal();
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [isLockedFolderUnlocked, activeFolder, lockChatFolder]);

  // Selection Mode state
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedChatIds, setSelectedChatIds] = useState<string[]>([]);
  const [isMoreActionsOpen, setIsMoreActionsOpen] = useState(false);
  const [isChatMenuOpen, setIsChatMenuOpen] = useState(false);

  // In-chat message selection mode (to select individual messages and delete them)
  const [isMsgSelectionMode, setIsMsgSelectionMode] = useState(false);
  const [selectedMsgIds, setSelectedMsgIds] = useState<string[]>([]);

  // Reply state
  const [replyingTo, setReplyingTo] = useState<{ id: string; senderName: string; text: string } | null>(null);

  // Edit message state
  const [editingMsg, setEditingMsg] = useState<{ id: string; originalText: string } | null>(null);

  // Context Menu state (Right click or Long press on message)
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    message: ChatMessage;
    selectedText?: string;
  } | null>(null);

  // Chat Row Context Menu state (Right click or Long press on conversation in contacts list)
  const [chatRowContextMenu, setChatRowContextMenu] = useState<{
    x: number;
    y: number;
    conversation: ChatConversation;
  } | null>(null);
  const chatRowContextMenuRef = useRef<HTMLDivElement | null>(null);
  const contactLongPressTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isContactLongPress = useRef(false);

  // Delete Confirmation Modal state (Delete for me vs Delete for everyone)
  const [deleteModalMsg, setDeleteModalMsg] = useState<ChatMessage | null>(null);

  // Bulk Delete Messages Confirmation Modal state (when deleting selected messages in a thread)
  const [isBulkDeleteModalOpen, setIsBulkDeleteModalOpen] = useState(false);

  // Bulk Delete Conversations Confirmation Modal state (when deleting selected chats from contacts list)
  const [isDeleteChatsModalOpen, setIsDeleteChatsModalOpen] = useState(false);
  // Deleting a locked conversation proves the Chat Lock PIN server-side, like unlocking it does.
  const [deleteLockPin, setDeleteLockPin] = useState("");
  const [deleteLockError, setDeleteLockError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // Clear Chat Confirmation Modal state
  const [isClearChatModalOpen, setIsClearChatModalOpen] = useState(false);
  const [targetClearChat, setTargetClearChat] = useState<ChatConversation | null>(null);

  // Block User Confirmation Modal state (backed by real /api/chat/blocks)
  const [isBlockUserModalOpen, setIsBlockUserModalOpen] = useState(false);
  const blockedUserIds = useMemo(() => blockedUsers.map((b) => b.id), [blockedUsers]);

  // Bookmarks Viewer Drawer / Section
  const [isBookmarksOpen, setIsBookmarksOpen] = useState(false);

  // Own Profile Drawer state (when opened from Chat Settings Wizard -> Chat Profile)
  const [isOwnProfileOpen, setIsOwnProfileOpen] = useState(false);

  // Real signed-in profile + wallet for the own-profile drawer (shared caches, no extra requests).
  const selfProfile = useSelfProfileData(isOwnProfileOpen);

  // Active Pinned message index in current thread
  const [pinnedMsgIndex, setPinnedMsgIndex] = useState(0);

  // Selected Payment for Details Drawer (Opened as a smooth bottom slide wizard)
  const [selectedPaymentDetail, setSelectedPaymentDetail] = useState<{
    payment: ChatPaymentData;
    recipientId?: string;
    recipientName: string;
    recipientHandle: string;
    recipientAvatar: string;
    isOutgoing: boolean;
    timestamp: string;
    isBlocked?: boolean;
  } | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const messagesContentRef = useRef<HTMLDivElement | null>(null);
  const scrollPinnedRef = useRef(true);
  const olderSentinelRef = useRef<HTMLDivElement | null>(null);
  /** Set when a prepend is in flight: scrollHeight measured before the older page lands. */
  const prependAnchorRef = useRef<{ convId: string; height: number } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  const moreActionsRef = useRef<HTMLDivElement>(null);
  const chatMenuRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  // Close dropdown menus and context menu on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (isMenuOpen && menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false);
      }
      if (isFilterOpen && filterRef.current && !filterRef.current.contains(e.target as Node)) {
        setIsFilterOpen(false);
      }
      if (isMoreActionsOpen && moreActionsRef.current && !moreActionsRef.current.contains(e.target as Node)) {
        setIsMoreActionsOpen(false);
      }
      if (chatMenuRef.current && !chatMenuRef.current.contains(e.target as Node)) {
        setIsChatMenuOpen(false);
      }
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
      if (chatRowContextMenuRef.current && !chatRowContextMenuRef.current.contains(e.target as Node)) {
        setChatRowContextMenu(null);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isMenuOpen, isFilterOpen, isMoreActionsOpen]);

  // Active conversation object
  const activeConversation = useMemo(() => {
    if (!activeConversationId) return null;
    return conversations.find((c) => c.id === activeConversationId) || null;
  }, [conversations, activeConversationId]);

  // Resolve the peer's E2EE readiness exactly once per thread. A friend row without key data is
  // "loading", never "not set up" - the delivery banner may only render on the backend's explicit
  // empty answer, which is what kills the false few-second flash on fully set-up recipients.
  const peerUserId = activeConversation?.friend.userId ?? activeConversation?.friend.id ?? null;
  const peerKeyVersion = activeConversation?.friend.activeKeyVersion ?? null;
  const convId = activeConversation?.id ?? null;
  useEffect(() => {
    if (!convId || !peerUserId || peerKeyVersion) return;
    let cancelled = false;
    fetch(`/api/chat/keys?userId=${encodeURIComponent(peerUserId)}`, { cache: "no-store" })
      .then(async (res) => {
        if (cancelled || !res.ok) return;
        const data = (await res.json().catch(() => null)) as { activeKeyVersion?: number | null } | null;
        setPeerKeyResolution({ convId, status: data?.activeKeyVersion ? "ready" : "not_setup" });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [convId, peerUserId, peerKeyVersion]);
  const peerKeyStatus: "loading" | "ready" | "not_setup" = !activeConversation
    ? "loading"
    : peerKeyVersion
      ? "ready"
      : peerKeyResolution?.convId === activeConversation.id
        ? peerKeyResolution.status
        : "loading";

  // First-page state only, a seeded preview row must never defeat the skeleton. The watchdog
  // escalates a loading stretch past the watchdog window to the retryable error state, even
  // when the load never got to start (auth bootstrap recovering) - skeletons are never terminal.
  const rawThreadState = activeConversation ? initialThreadState(activeConversation) : "ready";
  const { threadState, resetWatchdog } = useWatchdogThreadState(rawThreadState, activeConversation?.id ?? null);

  // Filter contacts by search & sort pinned chats to the top, filtered by active folder
  const filteredConversations = useMemo(() => {
    let list: ChatConversation[] = [];
    if (activeFolder === "archived") {
      list = conversations.filter((c) => Boolean(c.isArchived));
    } else if (activeFolder === "locked") {
      list = conversations.filter((c) => Boolean(c.isLocked));
    } else {
      list = conversations.filter((c) => !c.isArchived && !c.isLocked);
    }

    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      list = list.filter(
        (c) =>
          c.friend.name.toLowerCase().includes(query) ||
          c.friend.handle.toLowerCase().includes(query) ||
          c.lastMessage.toLowerCase().includes(query)
      );
    }
    // Sort pinned to top
    return [...list].sort((a, b) => (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0));
  }, [conversations, searchQuery, activeFolder]);

  // Track whether the user is sitting at the bottom so new rows only stick when they are.
  const handleMessagesScroll = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    scrollPinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  // On open (cached or after the first page resolves) jump to the true bottom: two
  // animation frames for layout, then a ~500 ms ResizeObserver keeps it pinned while
  // message and call-log rows settle.
  const activeConvId = activeConversation?.id;
  const messagesLoaded = Boolean(activeConversation?.messagesLoaded);
  useEffect(() => {
    const scrollEl = messagesScrollRef.current;
    const contentEl = messagesContentRef.current;
    if (!scrollEl || !contentEl || !activeConvId || !messagesLoaded) return;
    scrollPinnedRef.current = true;
    const jumpToBottom = () => {
      if (scrollPinnedRef.current) scrollEl.scrollTop = scrollEl.scrollHeight;
    };
    const raf1 = requestAnimationFrame(() => requestAnimationFrame(jumpToBottom));
    const observer = new ResizeObserver(jumpToBottom);
    observer.observe(contentEl);
    const settle = window.setTimeout(() => observer.disconnect(), 500);
    return () => {
      cancelAnimationFrame(raf1);
      window.clearTimeout(settle);
      observer.disconnect();
    };
  }, [activeConvId, messagesLoaded]);

  // Live arrivals stick to the bottom only when the user is already near it.
  const lastMessageId = activeConversation?.messages?.[activeConversation.messages.length - 1]?.id;
  useEffect(() => {
    const el = messagesScrollRef.current;
    if (el && activeConversation && lastMessageId && scrollPinnedRef.current) {
      el.scrollTop = el.scrollHeight;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMessageId]);

  // Infinite scroll up: when the top sentinel enters view, fetch the next older page.
  const hasOlder = Boolean(activeConversation?.nextCursor);
  const loadingOlder = Boolean(activeConversation?.loadingOlderMessages);
  useEffect(() => {
    const sentinel = olderSentinelRef.current;
    const scrollEl = messagesScrollRef.current;
    if (!sentinel || !scrollEl || !activeConvId || !hasOlder) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting || loadingOlder) return;
        prependAnchorRef.current = { convId: activeConvId, height: scrollEl.scrollHeight };
        void loadOlderMessages(activeConvId);
      },
      { root: scrollEl, rootMargin: "120px 0px 0px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [activeConvId, hasOlder, loadingOlder, loadOlderMessages]);

  // Keep the view pinned while an older page is prepended above it.
  useEffect(() => {
    const anchor = prependAnchorRef.current;
    const scrollEl = messagesScrollRef.current;
    if (!anchor || !scrollEl || anchor.convId !== activeConvId || loadingOlder) return;
    prependAnchorRef.current = null;
    requestAnimationFrame(() => {
      scrollEl.scrollTop += scrollEl.scrollHeight - anchor.height;
    });
  }, [activeConvId, loadingOlder]);

  const handleSend = () => {
    const trimmed = inputText.trim();
    if (!trimmed || !activeConversation) return;
    setSendError(null);
    sendTyping(activeConversation.id, false);

    if (editingMsg) {
      if (trimmed !== editingMsg.originalText) {
        void editMessage(activeConversation.id, editingMsg.id, trimmed);
      }
      setEditingMsg(null);
      setInputText("");
      setIsEmojiPickerOpen(false);
      return;
    }

    const reply = replyingTo || undefined;
    setInputText("");
    setReplyingTo(null);
    setIsEmojiPickerOpen(false);
    void sendMessage(activeConversation.id, trimmed, reply).catch((err) => {
      setSendError(err instanceof Error ? err.message : "Could not send message.");
    });
  };

  const handleSelectEmoji = (emoji: string) => {
    setInputText((prev) => {
      const next = prev + emoji;
      return next.length > 2000 ? next.slice(0, 2000) : next;
    });
    textareaRef.current?.focus();
  };

  const handleSelectContact = (id: string) => {
    if (isSelectionMode) {
      toggleSelectChat(id);
      return;
    }
    setActiveConversationId(id);
  };

  const handleBackToContacts = () => {
    setActiveConversationId(null);
  };

  const openRowContextMenu = (x: number, y: number, conversation: ChatConversation) => {
    const menuWidth = 208;
    const menuHeight = 350;
    const clampX = Math.min(Math.max(12, x), typeof window !== "undefined" ? window.innerWidth - menuWidth - 12 : 200);
    const clampY = Math.min(Math.max(12, y), typeof window !== "undefined" ? window.innerHeight - menuHeight - 12 : 200);
    setChatRowContextMenu({
      x: clampX,
      y: clampY,
      conversation,
    });
  };

  // Selection Mode helpers
  const toggleSelectChat = (id: string) => {
    setSelectedChatIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleStartSelection = () => {
    setIsSelectionMode(true);
    setSelectedChatIds([]);
    setIsFilterOpen(false);
  };

  const handleExitSelection = () => {
    setIsSelectionMode(false);
    setSelectedChatIds([]);
    setIsMoreActionsOpen(false);
  };

  // Action: Pin / Unpin
  const handleTogglePin = () => {
    if (selectedChatIds.length === 0) return;
    for (const id of selectedChatIds) {
      const conv = conversations.find((c) => c.id === id);
      if (conv) void updateConversationState(id, { isPinned: !conv.isPinned });
    }
    handleExitSelection();
  };

  // Action: Delete selected chats
  const handleDeleteSelected = () => {
    if (selectedChatIds.length === 0) return;
    setDeleteLockPin("");
    setDeleteLockError(null);
    setIsDeleteChatsModalOpen(true);
  };

  const confirmDeleteChats = async () => {
    const lockedIds = selectedChatIds.filter((id) => conversations.find((c) => c.id === id)?.isLocked);
    if (lockedIds.length > 0 && deleteLockPin.length < 4) {
      setDeleteLockError("Enter your Chat Lock PIN to delete locked chats.");
      return;
    }
    setDeleteBusy(true);
    setDeleteLockError(null);
    try {
      for (const id of selectedChatIds) {
        const locked = lockedIds.includes(id);
        const res = await updateConversationState(id, locked ? { action: "delete", lockPin: deleteLockPin } : { action: "delete" });
        if (locked && res && !res.ok) {
          setDeleteLockError(res.status === 403 ? "Incorrect Chat Lock PIN." : "Couldn't delete. Try again.");
          void refreshConversations();
          return;
        }
      }
      setIsDeleteChatsModalOpen(false);
      setDeleteLockPin("");
      handleExitSelection();
    } finally {
      setDeleteBusy(false);
    }
  };

  const confirmClearChat = () => {
    const target = targetClearChat || activeConversation;
    if (!target) return;
    void updateConversationState(target.id, { action: "clear" });
    setIsClearChatModalOpen(false);
    setTargetClearChat(null);
  };

  const confirmBlockUser = () => {
    if (!activeConversation) return;
    const friendUserId = activeConversation.friend.userId ?? activeConversation.friend.id;
    void blockUser(friendUserId);
    setActiveConversationId(null);
    setIsBlockUserModalOpen(false);
  };

  // Action: Mute / Unmute
  const handleToggleMute = () => {
    if (selectedChatIds.length === 0) return;
    for (const id of selectedChatIds) {
      const conv = conversations.find((c) => c.id === id);
      if (conv) void updateConversationState(id, { isMuted: !conv.isMuted });
    }
    handleExitSelection();
  };

  // Action: Archive selected
  const handleArchiveSelected = () => {
    if (selectedChatIds.length === 0) return;
    for (const id of selectedChatIds) {
      const conv = conversations.find((c) => c.id === id);
      if (conv) void updateConversationState(id, { isArchived: !conv.isArchived });
    }
    handleExitSelection();
  };

  // 3-dots: Mark as read
  const handleMarkAsRead = () => {
    const ids = selectedChatIds.length === 0 ? filteredConversations.map((c) => c.id) : selectedChatIds;
    setConversations((prev) =>
      prev.map((c) => (ids.includes(c.id) ? { ...c, unreadCount: 0 } : c))
    );
    for (const id of ids) {
      void updateConversationState(id, { action: "read" });
    }
    handleExitSelection();
  };

  // 3-dots: Select all
  const handleSelectAll = () => {
    setSelectedChatIds(filteredConversations.map((c) => c.id));
    setIsMoreActionsOpen(false);
  };

  // 3-dots: Lock chats
  const handleLockChats = () => {
    if (selectedChatIds.length === 0) return;
    if (!settings.hasLockPin) {
      toast.info("Set up a Chat Lock PIN first");
      handleExitSelection();
      openChatLockSettings();
      return;
    }
    for (const id of selectedChatIds) {
      void updateConversationState(id, { isLocked: true });
    }
    handleExitSelection();
  };

  // 3-dots: Clear chats (clears messages, preserves friend profile)
  const handleClearChats = () => {
    if (selectedChatIds.length === 0) return;
    for (const id of selectedChatIds) {
      void updateConversationState(id, { action: "clear" });
    }
    handleExitSelection();
  };

  // Strict full chat gate: chat content may only exist once the E2EE key is confirmed
  // present, unlocked and backed up ("ready"). idle/loading/unauthenticated are unresolved
  // bootstrap states - mounting the inbox, search, threads or composer during them let a
  // fresh account browse, compose and even send in the window before the bootstrap landed
  // on needs_setup, so the PIN wizard interrupted mid-send instead of gating the entry.
  // While locked, only a neutral skeleton sits behind the wizard, the wizard itself opens
  // solely once the status resolves to needs_setup/needs_unlock, and dismissing it exits
  // to Home.
  const isChatLocked = e2eeStatus !== "ready";
  const router = useRouter();

  const e2eePinWizard = (
    <ChatE2eePinWizard
      isOpen={
        isChangeE2eePinOpen ||
        (!isPinWizardDismissed && (e2eeStatus === "needs_setup" || e2eeStatus === "needs_unlock"))
      }
      mode={
        isChangeE2eePinOpen
          ? "change"
          : e2eeStatus === "needs_unlock"
            ? "unlock"
            : "setup"
      }
      onClose={() => {
        if (isChangeE2eePinOpen) {
          setIsChangeE2eePinOpen(false);
        } else {
          setIsPinWizardDismissed(true);
          if (inDrawer) {
            onCloseDrawer?.();
          } else {
            router.replace("/wallet");
          }
        }
      }}
      onDone={() => {
        setIsChangeE2eePinOpen(false);
        setIsPinWizardDismissed(false);
      }}
    />
  );

  if (isChatLocked) {
    return (
      <div
        id="chat-page-root"
        data-testid="chat-locked-gate"
        className={cn(
          "w-full max-w-none md:max-w-lg mx-auto select-none flex-1 min-h-0 flex flex-col h-full",
          inDrawer && "h-full border-none shadow-none"
        )}
      >
        <div
          className={cn(
            "w-full flex-1 min-h-0 flex flex-col bg-card border-0 md:border md:border-border/80 rounded-none md:rounded-[32px] shadow-none md:shadow-xs overflow-hidden h-full",
            inDrawer && "border-none rounded-none shadow-none"
          )}
          aria-hidden="true"
        >
          <div className="p-4 space-y-4 animate-pulse">
            {[0, 1, 2, 3, 4].map((idx) => (
              <div key={idx} className="flex items-center gap-3">
                <div className="size-11 rounded-full bg-muted shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-32 rounded-full bg-muted" />
                  <div className="h-3 w-48 rounded-full bg-muted/70" />
                </div>
                <div className="h-3 w-10 rounded-full bg-muted/60 shrink-0" />
              </div>
            ))}
          </div>
        </div>
        {e2eePinWizard}
      </div>
    );
  }

  return (
    <div
      id="chat-page-root"
      data-chat-active={Boolean(activeConversation)}
      className={cn(
        "w-full max-w-none md:max-w-lg mx-auto select-none flex-1 min-h-0 flex flex-col h-full",
        inDrawer && "h-full border-none shadow-none"
      )}
    >
      {/* Main Single Box: Full bleed edge-to-edge on mobile, clean rounded card on desktop */}
      <div
        className={cn(
          "w-full flex-1 min-h-0 flex flex-col bg-card border-0 md:border md:border-border/80 rounded-none md:rounded-[32px] shadow-none md:shadow-xs overflow-hidden transition-all h-full",
          inDrawer
            ? "h-full md:h-full border-none rounded-none shadow-none"
            : "md:h-[calc(100dvh-108px)]"
        )}
      >
        {activeConversation ? (
          /* ========================================================================= */
          /* SCREEN 2: ACTIVE CHAT THREAD (Opened when user picks a contact)            */
          /* ========================================================================= */
          <div className="flex-1 flex flex-col min-h-0 bg-card">
            {/* Header: Back button + Friend Info + E2E badge (OR Message Selection Header) */}
            {isMsgSelectionMode ? (
              <div
                style={{ paddingTop: inDrawer ? "6px" : "max(env(safe-area-inset-top, 0px), 12px)" }}
                className={cn(
                  "px-4 pb-3 border-b border-border/70 flex items-center justify-between shrink-0 bg-card relative z-30 min-h-[64px]",
                  inDrawer ? "pt-1.5 pb-2 min-h-[56px] h-14 md:pt-1.5 md:h-14" : "md:pt-0 md:h-16 md:pb-0"
                )}
              >
                {/* Left: Close selection & count */}
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      setIsMsgSelectionMode(false);
                      setSelectedMsgIds([]);
                    }}
                    className="size-9 rounded-full flex items-center justify-center text-foreground hover:bg-muted active:scale-95 transition-all cursor-pointer shrink-0"
                    title="Cancel selection"
                    aria-label="Cancel selection"
                  >
                    <ArrowLeft className="size-4.5 stroke-[2.2]" />
                  </button>
                  <span className="text-[16px] font-bold text-foreground">
                    {selectedMsgIds.length} selected
                  </span>
                </div>

                {/* Right: Delete selected messages action */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={selectedMsgIds.length === 0}
                    onClick={() => {
                      if (selectedMsgIds.length === 0) return;
                      setIsBulkDeleteModalOpen(true);
                    }}
                    className="size-8.5 rounded-full flex items-center justify-center text-destructive hover:bg-destructive/10 disabled:opacity-40 active:scale-95 transition-all cursor-pointer"
                    title="Delete selected messages"
                    aria-label="Delete selected messages"
                  >
                    <Trash2 className="size-4.5 stroke-[2]" />
                  </button>
                </div>
              </div>
            ) : (
              <div
                style={{ paddingTop: inDrawer ? "6px" : "max(env(safe-area-inset-top, 0px), 12px)" }}
                className={cn(
                  "px-4 pb-3 border-b border-border/70 flex items-center justify-between shrink-0 bg-card relative z-30 min-h-[64px]",
                  inDrawer ? "pt-1.5 pb-2 min-h-[56px] h-14 md:pt-1.5 md:h-14" : "md:pt-0 md:h-16 md:pb-0"
                )}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {/* Back to Contacts Button */}
                  <button
                    type="button"
                    onClick={handleBackToContacts}
                    className="size-9 rounded-full hover:bg-muted active:scale-95 text-foreground flex items-center justify-center transition-all cursor-pointer shrink-0"
                    aria-label="Back to contacts"
                    title="Back to contacts"
                  >
                    <ArrowLeft className="size-4.5 stroke-[2.2]" />
                  </button>

                  {/* Clickable Profile & Name Button: Opens Bottom Sheet Profile Wizard */}
                  <button
                    type="button"
                    onClick={() => setIsContactProfileOpen(true)}
                    className="flex items-center gap-2.5 min-w-0 text-left hover:opacity-85 active:scale-[0.99] transition-all cursor-pointer select-none"
                    title="View contact info"
                  >
                    {/* Friend Avatar */}
                    <div className="relative size-10 shrink-0">
                      <div className="size-full rounded-full overflow-hidden border border-border/80">
                        <Image
                          src={activeConversation.friend.avatar}
                          alt={activeConversation.friend.name}
                          width={40}
                          height={40}
                          className="size-full object-cover"
                          unoptimized
                        />
                      </div>
                      {activeConversation.friend.isOnline && (
                        <span
                          className="absolute bottom-0 right-0 size-3 rounded-full bg-success ring-2 ring-card z-10"
                          title="Online"
                        />
                      )}
                    </div>

                    {/* Friend Name & Handle */}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[14px] font-bold text-foreground truncate tracking-tight">
                          {activeConversation.friend.name}
                        </span>
                        {activeConversation.friend.isVerified && (
                          <TwitterVerifiedBadge className="size-3.5 shrink-0" />
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 fazer-meta">
                        <span className="truncate">{activeConversation.friend.handle}</span>
                        {activeConversation.friend.isTyping ? (
                          <>
                            <span>·</span>
                            <span className="text-primary font-medium shrink-0">typing…</span>
                          </>
                        ) : activeConversation.friend.isOnline ? (
                          <>
                            <span>·</span>
                            <span className="text-success font-medium shrink-0">Active</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </button>
                </div>

                {/* Right: Call, Search, and 3-dots Menu Icons Inside Chat (Telegram style) */}
                <div className="flex items-center gap-1 shrink-0 relative z-40">
                  {/* Audio Call Icon */}
                  <button
                    type="button"
                    onClick={() => {
                      if (!callsEnabled) {
                        toast.info("Voice calls coming soon");
                        return;
                      }
                      setIsCallConfirmOpen(true);
                    }}
                    className={cn(
                      "size-9 rounded-full flex items-center justify-center transition-all cursor-pointer",
                      callsEnabled
                        ? "text-foreground hover:bg-muted active:scale-95"
                        : "text-muted-foreground opacity-40 hover:opacity-55",
                    )}
                    title={callsEnabled ? `Call ${activeConversation.friend.name}` : "Voice calls coming soon"}
                    aria-label={callsEnabled ? "Call" : "Voice calls coming soon"}
                    aria-disabled={!callsEnabled}
                  >
                    <Phone className="size-4.5 stroke-[2.2]" />
                  </button>

                  {/* In-Chat Message Search Icon */}
                  <button
                    type="button"
                    onClick={() => {
                      setIsChatSearchOpen((prev) => !prev);
                      if (!isChatSearchOpen) setChatSearchQuery("");
                    }}
                    className={cn(
                      "size-9 rounded-full flex items-center justify-center transition-all cursor-pointer active:scale-95",
                      isChatSearchOpen
                        ? "bg-muted text-foreground"
                        : "text-foreground hover:bg-muted"
                    )}
                    title="Search in this chat"
                    aria-label="Search messages in this chat"
                  >
                    <Search className="size-4.5 stroke-[2.2]" />
                  </button>

                  {/* 3-dots More Options in Chat */}
                  <div className="relative" ref={chatMenuRef}>
                    <button
                      type="button"
                      onClick={() => setIsChatMenuOpen((prev) => !prev)}
                      className="size-9 rounded-full flex items-center justify-center text-foreground hover:bg-muted active:scale-95 transition-all cursor-pointer"
                      title="More options"
                      aria-label="More options"
                    >
                      <MoreVertical className="size-4.5 stroke-[2.2]" />
                    </button>

                    <AnimatePresence>
                      {isChatMenuOpen && (
                        <motion.div
                          initial={{ opacity: 0, y: -6, scale: 0.95 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: -6, scale: 0.95 }}
                          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                          className="absolute top-full right-0 mt-2 w-48 p-2 rounded-[24px] bg-card border border-border shadow-[0_16px_40px_rgba(0,0,0,0.14)] dark:shadow-[0_20px_48px_rgba(0,0,0,0.7)] z-50 overflow-hidden select-none"
                        >
                          <div className="space-y-0.5">
                            {/* View Profile */}
                            <button
                              type="button"
                              onClick={() => {
                                setIsChatMenuOpen(false);
                                setIsContactProfileOpen(true);
                              }}
                              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] text-[13px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                            >
                              <User className="size-4 text-foreground stroke-[2]" />
                              <span>View Profile</span>
                            </button>

                            {/* Select Chats / Messages */}
                            <button
                              type="button"
                              onClick={() => {
                                setIsChatMenuOpen(false);
                                setIsMsgSelectionMode(true);
                                setSelectedMsgIds([]);
                              }}
                              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] text-[13px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                            >
                              <CheckSquare className="size-4 text-foreground stroke-[2]" />
                              <span>Select Chats</span>
                            </button>

                            {/* Bookmarks Section */}
                            <button
                              type="button"
                              onClick={() => {
                                setIsChatMenuOpen(false);
                                setIsBookmarksOpen(true);
                              }}
                              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] text-[13px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                            >
                              <Bookmark className="size-4 text-foreground stroke-[2]" />
                              <span>Bookmarks</span>
                            </button>

                            {/* Mute Notifications */}
                            <button
                              type="button"
                              onClick={() => {
                                setIsChatMenuOpen(false);
                                setConversations((prev) =>
                                  prev.map((c) =>
                                    c.id === activeConversation.id
                                    ? { ...c, isMuted: !c.isMuted }
                                    : c
                                  )
                                );
                              }}
                              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] text-[13px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                            >
                              <VolumeX className="size-4 text-foreground stroke-[2]" />
                              <span>{activeConversation.isMuted ? "Unmute" : "Mute notifications"}</span>
                            </button>

                            {/* Clear Chat */}
                            <button
                              type="button"
                              onClick={() => {
                                setIsChatMenuOpen(false);
                                setIsClearChatModalOpen(true);
                              }}
                              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] text-[13px] font-semibold text-destructive hover:bg-destructive/10 active:scale-[0.98] transition-all cursor-pointer text-left"
                            >
                              <Trash2 className="size-4 stroke-[2]" />
                              <span>Clear chat</span>
                            </button>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>

                  {/* Close Drawer Button (when inDrawer) */}
                  {inDrawer && onCloseDrawer && (
                    <button
                      type="button"
                      onClick={onCloseDrawer}
                      className="size-8.5 rounded-full bg-muted/80 hover:bg-muted active:scale-95 text-muted-foreground hover:text-foreground flex items-center justify-center transition-all cursor-pointer ml-0.5 shrink-0"
                      aria-label="Close drawer"
                      title="Close"
                    >
                      <X className="size-4 stroke-[2.5]" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* In-Chat Search Bar Overlay (Smooth Telegram-style filter) */}
            <AnimatePresence>
              {isChatSearchOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="overflow-hidden border-b border-border/70 bg-card/95 backdrop-blur-md px-3 py-2 z-20 shrink-0"
                >
                  <div className="relative flex items-center">
                    <Search className="absolute left-3.5 size-4 text-muted-foreground pointer-events-none" />
                    <input
                      type="text"
                      autoFocus
                      value={chatSearchQuery}
                      onChange={(e) => setChatSearchQuery(e.target.value)}
                      placeholder={`Search messages with ${activeConversation.friend.name}...`}
                      className="w-full h-9 pl-9.5 pr-8 rounded-full bg-muted/50 border border-border/70 text-[13px] text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-foreground/30 focus:bg-card transition-all"
                    />
                    {chatSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setChatSearchQuery("")}
                        className="absolute right-2.5 text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
                        aria-label="Clear chat search"
                      >
                        <X className="size-3.5" />
                      </button>
                    )}
                  </div>
                  {chatSearchQuery.trim() && (
                    <div className="px-2 pt-1.5 text-[11px] font-medium text-muted-foreground">
                      {activeConversation.messages.filter((m) =>
                        (m.text || "").toLowerCase().includes(chatSearchQuery.toLowerCase())
                      ).length}{" "}
                      messages found
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Pinned Messages Banner (Telegram style: click to cycle through pinned messages) */}
            {activeConversation.messages.some((m) => Boolean(m.isPinned)) && (
              <div
                onClick={() => {
                  const pinnedList = activeConversation.messages.filter((m) => Boolean(m.isPinned));
                  if (pinnedList.length === 0) return;
                  const nextIndex = (pinnedMsgIndex + 1) % pinnedList.length;
                  setPinnedMsgIndex(nextIndex);
                  const targetMsg = pinnedList[nextIndex];
                  const el = document.getElementById(`msg-bubble-${targetMsg.id}`);
                  el?.scrollIntoView({ behavior: "smooth", block: "center" });
                }}
                className="px-4 py-2 bg-card/90 hover:bg-card dark:bg-[#141822]/90 dark:hover:bg-[#141822] border-b border-border/70 shadow-[0_1px_3px_rgba(0,0,0,0.03)] dark:shadow-none flex items-center justify-between cursor-pointer select-none transition-all group shrink-0"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Pin className="size-3.5 text-[#0066ff] stroke-[2.2] shrink-0" />
                  <div className="min-w-0">
                    <span className="text-[10.5px] font-bold text-[#0066ff] block uppercase tracking-wider">
                      Pinned Message
                    </span>
                    <span className="text-[12px] font-medium text-foreground truncate block">
                      {activeConversation.messages.filter((m) => Boolean(m.isPinned))[pinnedMsgIndex]?.text || "Pinned message"}
                    </span>
                  </div>
                </div>
                <span className="text-[10.5px] font-semibold text-muted-foreground group-hover:text-foreground shrink-0">
                  {pinnedMsgIndex + 1} / {activeConversation.messages.filter((m) => Boolean(m.isPinned)).length}
                </span>
              </div>
            )}

            {/* Messages Scroll Area */}
            <div
              ref={messagesScrollRef}
              onScroll={handleMessagesScroll}
              className="flex-1 overflow-y-auto px-2.5 py-4 thin-scrollbar"
            >
              {/* First-page fetch error: retry instead of an empty thread */}
              {threadState === "error" ? (
                <div className="flex flex-col items-center gap-2 py-6">
                  <span className="text-[12px] text-muted-foreground">Couldn&apos;t load messages</span>
                  <button
                    type="button"
                    onClick={() => {
                      // Restart the watchdog stretch so the skeletons get a fresh window.
                      resetWatchdog();
                      retryThreadLoad(activeConversation.id);
                    }}
                    className="h-8 px-4 rounded-full bg-muted/60 text-[12px] font-medium text-foreground hover:bg-muted active:scale-95 transition-all cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : threadState === "loading" ? (
                /* Until the first page resolves render ONLY skeletons, never the notice,
                   date header, or any seeded preview rows. */
                <div className="space-y-3 py-2" aria-label="Loading encrypted messages">
                  {[
                    { side: "start", width: "w-[46%]" },
                    { side: "end", width: "w-[62%]" },
                    { side: "start", width: "w-[38%]" },
                    { side: "end", width: "w-[46%]" },
                    { side: "start", width: "w-[58%]" },
                    { side: "end", width: "w-[34%]" },
                  ].map((b, i) => (
                    <div key={i} className={b.side === "start" ? "flex justify-start" : "flex justify-end"}>
                      <div
                        className={`h-9 ${b.width} rounded-[18px] ${b.side === "start" ? "rounded-bl-[4px]" : "rounded-br-[4px]"} bg-muted/60 animate-pulse`}
                      />
                    </div>
                  ))}
                </div>
              ) : (
              <div ref={messagesContentRef} className="space-y-3">
              {/* Older-page sentinel + loading skeletons (infinite scroll up) */}
              <div ref={olderSentinelRef} className="h-px" aria-hidden="true" />
              {activeConversation.loadingOlderMessages ? (
                <div className="space-y-3 py-2" aria-label="Loading older messages">
                  <div className="flex justify-start">
                    <div className="h-8 w-40 rounded-[18px] rounded-bl-[4px] bg-muted/60 animate-pulse" />
                  </div>
                  <div className="flex justify-end">
                    <div className="h-8 w-48 rounded-[18px] rounded-br-[4px] bg-muted/60 animate-pulse" />
                  </div>
                  <div className="flex justify-start">
                    <div className="h-9 w-44 rounded-[18px] rounded-bl-[4px] bg-muted/60 animate-pulse" />
                  </div>
                </div>
              ) : null}
              {/* Security Notice: Clean text without lock icon (Hidden while in search mode) */}
              {!isChatSearchOpen && (
                <div className="mx-auto max-w-xs p-2.5 rounded-xl bg-muted/40 border border-border/60 text-center mb-2">
                  <div className="text-[11px] font-medium text-foreground mb-0.5">
                    End-to-End Encrypted
                  </div>
                  <p className="text-[10.5px] text-muted-foreground leading-relaxed">
                    Secured with client-side keys. Only you and {activeConversation.friend.name} can view messages.
                  </p>
                </div>
              )}

              {/* Date Header (Hidden while searching) */}
              {!isChatSearchOpen && (
                <div className="flex items-center justify-center my-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-muted/60 text-[10.5px] font-medium text-muted-foreground">
                    Today
                  </span>
                </div>
              )}

              {/* Message Bubbles (Filtered by in-chat search if active) */}
              {(chatSearchQuery.trim()
                ? dedupeSecurityNotices(activeConversation.messages).filter((m) =>
                    (m.text || "").toLowerCase().includes(chatSearchQuery.toLowerCase())
                  )
                : dedupeSecurityNotices(activeConversation.messages)
              ).map((msg) => {
                if (msg.kind === "system") {
                  if (msg.call) return <CallLogRow key={msg.id} msg={msg} />;
                  return (
                    <div key={msg.id} className="flex items-center justify-center my-2">
                      <span className="px-3 py-1 rounded-full bg-muted/60 border border-border/50 fazer-meta text-center">
                        {msg.text}
                      </span>
                    </div>
                  );
                }

                const isOutgoing = msg.isOutgoing;
                const isSelected = selectedMsgIds.includes(msg.id);

                return (
                  <div
                    key={msg.id}
                    id={`msg-bubble-${msg.id}`}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (isMsgSelectionMode) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      // Connect popup directly adjacent to the message row
                      const menuWidth = 210;
                      const menuHeight = 310;
                      const isRightSided = msg.isOutgoing;
                      
                      let x = isRightSided
                        ? rect.right - menuWidth - 8
                        : rect.left + 8;
                      
                      // Keep within screen horizontally
                      x = Math.max(16, Math.min(x, window.innerWidth - menuWidth - 16));

                      // Vertically align to top of message, clamp if overflowing viewport
                      let y = rect.top + 4;
                      if (y + menuHeight > window.innerHeight - 20) {
                        y = Math.max(16, rect.bottom - menuHeight);
                      }

                      // Check if user has selected specific text inside this message
                      const currentSelection = window.getSelection()?.toString().trim();

                      setContextMenu({
                        x,
                        y,
                        message: msg,
                        selectedText: currentSelection && currentSelection.length > 0 ? currentSelection : undefined,
                      });
                    }}
                    onClick={() => {
                      if (isMsgSelectionMode) {
                        setSelectedMsgIds((prev) =>
                          prev.includes(msg.id)
                            ? prev.filter((id) => id !== msg.id)
                            : [...prev, msg.id]
                        );
                      }
                    }}
                    className={cn(
                      "flex items-center w-full group relative py-1 px-1 rounded-[18px]",
                      isMsgSelectionMode && "gap-3 cursor-pointer hover:bg-muted/40",
                      isSelected && "bg-muted/50"
                    )}
                  >
                    {/* Message Bubble Column (Stretches or aligns left/right) */}
                    <div
                      className={cn(
                        "flex-1 flex",
                        isOutgoing ? "justify-end" : "justify-start"
                      )}
                    >
                      <div className="max-w-[78%] space-y-1">
                        {/* Connected Reply Header if replying */}
                        {msg.replyTo && (
                          <div
                            className={cn(
                              "px-3 py-1.5 rounded-[14px] text-[11.5px] border-l-2 mb-1 cursor-pointer select-none",
                              isOutgoing
                                ? "bg-[#0055d4]/40 border-white/80 text-white"
                                : "bg-muted border-[#0066ff] text-foreground"
                            )}
                            onClick={(e) => {
                              e.stopPropagation();
                              const target = document.getElementById(`msg-bubble-${msg.replyTo?.id}`);
                              target?.scrollIntoView({ behavior: "smooth", block: "center" });
                            }}
                          >
                            <span className="font-bold block text-[11px] opacity-90">
                              {msg.replyTo.senderName}
                            </span>
                            <span className="truncate block opacity-80">
                              {msg.replyTo.text}
                            </span>
                          </div>
                        )}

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
                            <div
                              role="button"
                              tabIndex={0}
                              onClick={() => {
                                setSelectedPaymentDetail({
                                  payment: pay,
                                  recipientId: activeConversation.friend.id,
                                  recipientName: activeConversation.friend.name,
                                  recipientHandle: activeConversation.friend.handle,
                                  recipientAvatar: activeConversation.friend.avatar,
                                  isOutgoing,
                                  timestamp: msg.timestamp,
                                  isBlocked: activeConversation.friend.isBlocked || blockedUserIds.includes(activeConversation.friend.id),
                                });
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  setSelectedPaymentDetail({
                                    payment: pay,
                                    recipientId: activeConversation.friend.id,
                                    recipientName: activeConversation.friend.name,
                                    recipientHandle: activeConversation.friend.handle,
                                    recipientAvatar: activeConversation.friend.avatar,
                                    isOutgoing,
                                    timestamp: msg.timestamp,
                                    isBlocked: activeConversation.friend.isBlocked || blockedUserIds.includes(activeConversation.friend.id),
                                  });
                                }
                              }}
                              className={cn(
                                "w-[238px] p-3.5 rounded-[22px] bg-card border border-border/80 shadow-xs text-left cursor-pointer transition-all active:scale-[0.98] hover:border-foreground/25 group select-none",
                                isOutgoing ? "rounded-br-[6px]" : "rounded-bl-[6px]",
                                contextMenu?.message.id === msg.id && "brightness-95 dark:brightness-110 shadow-xs"
                              )}
                            >
                              {/* Top row: $X.XX USDC Sent / Received */}
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-[12px] font-semibold text-muted-foreground truncate">
                                  ${pay.amount} {pay.token} {isOutgoing ? "Sent" : "Received"}
                                </p>
                                {verifiedExplorerUrl ? (
                                  <a
                                    href={verifiedExplorerUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-primary hover:underline shrink-0"
                                  >
                                    <span>Explorer</span>
                                    <ExternalLink className="size-2.5" />
                                  </a>
                                ) : null}
                              </div>

                              {/* Middle row: Asset Logo + Amount */}
                              <div className="flex items-center gap-2 my-2">
                                <AssetTokenIcon symbol={pay.token} size={24} className="size-6 rounded-full shrink-0 select-none" />
                                <span className="text-[20px] font-bold text-foreground tracking-tight fazer-num">
                                  ${pay.amount}{" "}
                                  <span className="text-[14px] font-semibold text-muted-foreground">
                                    {pay.token}
                                  </span>
                                </span>
                              </div>

                              {/* Bottom row: Status badge + timestamp + Chevron Right */}
                              <div className="flex items-center justify-between pt-1 border-t fazer-hairline fazer-meta">
                                <div className="flex items-center gap-1.5 font-medium">
                                  <span
                                    className={cn(
                                      "size-3.5 rounded-full text-white flex items-center justify-center shrink-0",
                                      pay.status === "refunded"
                                        ? "bg-muted-foreground"
                                        : pay.status === "pending" || pay.status === "pending_claim"
                                          ? "bg-amber-500"
                                          : "bg-success",
                                    )}
                                  >
                                    {pay.status === "pending" || pay.status === "pending_claim" ? (
                                      <Clock className="size-2.5 stroke-[2.8]" />
                                    ) : (
                                      <Check className="size-2.5 stroke-[3.2]" />
                                    )}
                                  </span>
                                  <span className="text-foreground/90 font-semibold">
                                    {statusLabel}
                                  </span>
                                  <span>-</span>
                                  <span>{msg.timestamp}</span>
                                </div>
                                <ChevronRight className="size-3.5 text-muted-foreground/70 group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
                              </div>
                            </div>
                          );
                        })() : (
                          /* Standard Message Bubble */
                          <div
                            className={cn(
                              "px-3.5 py-2 rounded-[18px] text-[13px] leading-relaxed break-words select-text relative transition-opacity",
                              isOutgoing
                                ? "bg-[#0066ff] text-white rounded-br-[4px] shadow-xs"
                                : "bg-muted/80 text-foreground rounded-bl-[4px]",
                              contextMenu?.message.id === msg.id && "brightness-95 dark:brightness-110 shadow-xs"
                            )}
                          >
                            <AppleEmojiText text={msg.text} />
                          </div>
                        )}

                        <div
                          className={cn(
                            "flex items-center gap-1 text-[10px] text-muted-foreground px-1",
                            isOutgoing ? "justify-end" : "justify-start"
                          )}
                        >
                          {/* Bookmark indicator */}
                          {msg.isBookmarked && (
                            <Bookmark className="size-2.5 text-[#0066ff] fill-[#0066ff] stroke-0 shrink-0" />
                          )}

                          {/* Pinned indicator */}
                          {msg.isPinned && (
                            <Pin className="size-2.5 text-[#0066ff] stroke-[2.2] shrink-0" />
                          )}

                          {/* Edited indicator */}
                          {msg.isEdited && (
                            <span className="text-[10px] italic opacity-80">Edited</span>
                          )}

                          {msg.status === "failed" && msg.clientId && isOutgoing ? (
                            <button
                              type="button"
                              onClick={() => void resendMessage(activeConversation.id, msg.clientId!).catch(() => undefined)}
                              className="text-[10px] font-medium text-destructive hover:underline"
                            >
                              Failed · Tap to retry
                            </button>
                          ) : null}
                          <span>{msg.timestamp}</span>
                          {isOutgoing && (
                            msg.status === "read" ? (
                              <CheckCheck className="size-3 text-[#0066ff] stroke-[2.2]" />
                            ) : msg.status === "delivered" ? (
                              <CheckCheck className="size-3 text-muted-foreground stroke-[2.2]" />
                            ) : msg.status === "waiting_peer" || msg.status === "sending" ? (
                              <Clock className="size-3 text-muted-foreground stroke-[2.2]" aria-label="Waiting for recipient" />
                            ) : msg.status === "failed" ? null : (
                              <Check className="size-3 text-muted-foreground stroke-[2.2]" />
                            )
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right-aligned Selection Check Icon (Telegram style: fixed width placeholder always rendered to prevent layout & scroll shifts) */}
                    <div
                      className={cn(
                        "shrink-0 flex items-center justify-center pl-1 transition-opacity duration-150",
                        isMsgSelectionMode ? "opacity-100" : "opacity-0 pointer-events-none w-0 overflow-hidden pl-0"
                      )}
                    >
                      <div
                        className={cn(
                          "size-5.5 rounded-full flex items-center justify-center transition-all",
                          isSelected
                            ? "bg-[#0066ff] text-white shadow-xs"
                            : "border-2 border-muted-foreground/35 bg-card/60 hover:border-foreground/60"
                        )}
                      >
                        {isSelected && <Check className="size-3.5 stroke-[3]" />}
                      </div>
                    </div>
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
              </div>
              )}
            </div>

            {/* Bottom Message & Pay Input Bar */}
            <div
              style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 10px)" }}
              className="px-3 pt-1 pb-2 bg-card border-t fazer-hairline shrink-0 relative"
            >
              {/* Clean Quick Actions Arrow Trigger: Minimalist chevron, NO circle, perfectly spaced without touching input */}
              {!inDrawer && (
                <div className="md:hidden w-full flex items-center justify-center pb-1 select-none">
                  <button
                    type="button"
                    onClick={() => setIsMobileMoreOpen(true)}
                    className="group flex items-center justify-center py-0.5 px-6 text-muted-foreground/60 hover:text-foreground active:scale-90 transition-all cursor-pointer"
                    title="Open Quick Actions"
                    aria-label="Open Quick Actions"
                  >
                    <ChevronUp className="size-4.5 stroke-[2.6] text-muted-foreground/60 group-hover:text-foreground group-active:-translate-y-0.5 transition-all" />
                  </button>
                </div>
              )}

              {/* Apple Emoji Picker Popup */}
              <AppleEmojiPicker
                isOpen={isEmojiPickerOpen}
                onClose={() => setIsEmojiPickerOpen(false)}
                onSelectEmoji={handleSelectEmoji}
                className="bottom-full mb-2 left-2 sm:left-4"
              />

              {/* Replying Banner above input */}
              {replyingTo && (
                <div className="mb-2 px-3.5 py-2 rounded-[16px] bg-muted/60 border border-border/70 flex items-center justify-between text-[12px] select-none">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Reply className="size-4 text-[#0066ff] stroke-[2.2] shrink-0" />
                    <div className="min-w-0">
                      <span className="font-semibold text-foreground block">
                        Replying to {replyingTo.senderName}
                      </span>
                      <span className="text-muted-foreground truncate block text-[11.5px]">
                        {replyingTo.text}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyingTo(null)}
                    className="p-1 rounded-full text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              )}

              {/* Editing Banner above input */}
              {editingMsg && (
                <div className="mb-2 px-3.5 py-2 rounded-[16px] bg-muted/60 border border-border/70 flex items-center justify-between text-[12px] select-none">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Edit2 className="size-4 text-[#0066ff] stroke-[2.2] shrink-0" />
                    <div className="min-w-0">
                      <span className="font-semibold text-foreground block">
                        Edit Message
                      </span>
                      <span className="text-muted-foreground truncate block text-[11.5px]">
                        {editingMsg.originalText}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingMsg(null);
                      setInputText("");
                    }}
                    className="p-1 rounded-full text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              )}

              {peerKeyStatus === "not_setup" && !isChatLocked && !blockedUserIds.includes(activeConversation.friend.id) ? (
                <p className="mb-1.5 px-2 text-[12px] text-muted-foreground flex items-center gap-1.5">
                  <Clock className="size-3 shrink-0" aria-hidden="true" />
                  <span>Messages stay encrypted and deliver when {activeConversation.friend.handle} opens Fazer.</span>
                </p>
              ) : null}

              {sendError ? (
                <p role="alert" className="mb-1.5 px-2 text-[12px] font-medium text-destructive">
                  {sendError}
                </p>
              ) : null}

              <div className="flex items-center gap-2">
                {/* Pay button: opens real USDC transfer wizard */}
                <button
                  type="button"
                  onClick={() => setIsPayOpen(true)}
                  className="h-10 px-4 rounded-full bg-theme-btn hover:opacity-95 active:scale-95 text-white text-[13px] font-semibold tracking-tight shadow-none! [box-shadow:none]! flex items-center justify-center shrink-0 select-none cursor-pointer transition-all self-end mb-0.5"
                  title="Pay with USDC"
                >
                  Pay
                </button>

                {/* Message input capsule: Dynamic auto-expanding textarea up to 140px, with internal scrollbar and 2000 char limit */}
                <div className="flex-1 min-h-[42px] max-h-[148px] py-1.5 px-3 rounded-[24px] bg-muted/60 dark:bg-muted/30 border border-border/80 flex items-end gap-2 focus-within:border-foreground/30 focus-within:bg-card transition-all relative">
                  <button
                    type="button"
                    onClick={() => setIsEmojiPickerOpen((prev) => !prev)}
                    className={cn(
                      "transition-colors p-1 rounded cursor-pointer shrink-0 mb-0.5",
                      isEmojiPickerOpen
                        ? "text-[#0066ff] dark:text-[#388bfd]"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                    title="Add emoji"
                  >
                    <Smile className="size-4.5 stroke-[2]" />
                  </button>

                  <textarea
                    ref={textareaRef}
                    rows={1}
                    maxLength={2000}
                    placeholder={editingMsg ? "Edit message..." : "Message..."}
                    value={inputText}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val.length <= 2000) {
                        setInputText(val);
                        setSendError(null);
                        sendTyping(activeConversation.id, val.trim().length > 0);
                      }
                      // Auto adjust height smoothly
                      const el = e.target;
                      el.style.height = "auto";
                      el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                        if (textareaRef.current) {
                          textareaRef.current.style.height = "auto";
                        }
                      }
                    }}
                    className="flex-1 bg-transparent text-[13.5px] leading-relaxed text-foreground placeholder:text-muted-foreground/80 outline-none border-none resize-none max-h-[120px] overflow-y-auto thin-scrollbar min-w-0 py-1"
                    style={{ height: "auto" }}
                  />

                  {/* Character count warning near limit */}
                  {inputText.length >= 1800 && (
                    <span className="text-[10px] fazer-mono text-muted-foreground shrink-0 mb-1 select-none">
                      {inputText.length}/2000
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      handleSend();
                      if (textareaRef.current) {
                        textareaRef.current.style.height = "auto";
                      }
                    }}
                    disabled={!inputText.trim()}
                    className={cn(
                      "p-1.5 rounded-full transition-all shrink-0 mb-0.5",
                      inputText.trim()
                        ? "text-[#0066ff] dark:text-primary hover:scale-105 active:scale-95 cursor-pointer"
                        : "text-muted-foreground/40 cursor-default"
                    )}
                    title={editingMsg ? "Save edit" : "Send message"}
                  >
                    {editingMsg ? (
                      <Check className="size-4.5 stroke-[2.5]" />
                    ) : (
                      <SendHorizontal className="size-4.5 stroke-[2.2]" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* ========================================================================= */
          /* SCREEN 1: CONTACTS LIST (Just like mobile WhatsApp / Telegram list)         */
          /* ========================================================================= */
          <div className="flex-1 flex flex-col min-h-0 bg-card">
            {/* Header: Normal Mode OR Selection Mode */}
            {isSelectionMode ? (
              /* SELECTION MODE HEADER: WhatsApp / Telegram style */
              <div className="h-16 px-4 border-b border-border/70 flex items-center justify-between shrink-0 bg-card relative z-30">
                {/* Left: Close selection & count */}
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={handleExitSelection}
                    className="size-9 rounded-full flex items-center justify-center text-foreground hover:bg-muted active:scale-95 transition-all cursor-pointer shrink-0"
                    title="Close selection"
                    aria-label="Close selection"
                  >
                    <ArrowLeft className="size-4.5 stroke-[2.2]" />
                  </button>
                  <span className="text-[16px] font-bold text-foreground">
                    {selectedChatIds.length}
                  </span>
                </div>

                {/* Right Action Icons: Pin, Delete, Mute, Archive, 3-dots */}
                <div className="flex items-center gap-1 shrink-0">
                  {/* Pin / Unpin */}
                  <button
                    type="button"
                    onClick={handleTogglePin}
                    disabled={selectedChatIds.length === 0}
                    className="size-8.5 rounded-full flex items-center justify-center text-foreground hover:bg-muted disabled:opacity-40 active:scale-95 transition-all cursor-pointer"
                    title="Pin selected"
                    aria-label="Pin selected"
                  >
                    <Pin className="size-4 stroke-[2]" />
                  </button>

                  {/* Delete */}
                  <button
                    type="button"
                    onClick={handleDeleteSelected}
                    disabled={selectedChatIds.length === 0}
                    className="size-8.5 rounded-full flex items-center justify-center text-foreground hover:bg-muted disabled:opacity-40 active:scale-95 transition-all cursor-pointer"
                    title="Delete selected"
                    aria-label="Delete selected"
                  >
                    <Trash2 className="size-4 stroke-[2]" />
                  </button>

                  {/* Mute / Unmute */}
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    disabled={selectedChatIds.length === 0}
                    className="size-8.5 rounded-full flex items-center justify-center text-foreground hover:bg-muted disabled:opacity-40 active:scale-95 transition-all cursor-pointer"
                    title="Mute / Unmute selected"
                    aria-label="Mute selected"
                  >
                    <VolumeX className="size-4 stroke-[2]" />
                  </button>

                  {/* Archive */}
                  <button
                    type="button"
                    onClick={handleArchiveSelected}
                    disabled={selectedChatIds.length === 0}
                    className="size-8.5 rounded-full flex items-center justify-center text-foreground hover:bg-muted disabled:opacity-40 active:scale-95 transition-all cursor-pointer"
                    title="Archive selected"
                    aria-label="Archive selected"
                  >
                    <Archive className="size-4 stroke-[2]" />
                  </button>

                  {/* 3-dots More Actions Menu */}
                  <div className="relative" ref={moreActionsRef}>
                    <button
                      type="button"
                      onClick={() => setIsMoreActionsOpen((prev) => !prev)}
                      className="size-8.5 rounded-full flex items-center justify-center text-foreground hover:bg-muted active:scale-95 transition-all cursor-pointer"
                      title="More options"
                      aria-label="More options"
                    >
                      <MoreVertical className="size-4 stroke-[2]" />
                    </button>

                    <AnimatePresence>
                      {isMoreActionsOpen && (
                        <motion.div
                          initial={{ opacity: 0, y: -6, scale: 0.95 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: -6, scale: 0.95 }}
                          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                          className="absolute top-full right-0 mt-2 w-48 p-2 rounded-[24px] bg-card border border-border shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)] z-50 overflow-hidden select-none"
                        >
                          <div className="space-y-0.5">
                            {/* Mark as read */}
                            <button
                              type="button"
                              onClick={handleMarkAsRead}
                              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] text-[13px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                            >
                              <MailCheck className="size-4 text-foreground stroke-[2]" />
                              <span>Mark as read</span>
                            </button>

                            {/* Select all */}
                            <button
                              type="button"
                              onClick={handleSelectAll}
                              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] text-[13px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                            >
                              <CheckSquare className="size-4 text-foreground stroke-[2]" />
                              <span>Select all</span>
                            </button>

                            {/* Lock chats */}
                            <button
                              type="button"
                              onClick={handleLockChats}
                              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] text-[13px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                            >
                              <Lock className="size-4 text-foreground stroke-[2]" />
                              <span>Lock chats</span>
                            </button>

                            {/* Clear chats */}
                            <button
                              type="button"
                              onClick={handleClearChats}
                              className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] text-[13px] font-semibold text-destructive hover:bg-destructive/10 active:scale-[0.98] transition-all cursor-pointer text-left"
                            >
                              <Eraser className="size-4 stroke-[2]" />
                              <span>Clear chats</span>
                            </button>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              </div>
            ) : (
              /* NORMAL HEADER: 3 lines menu | Centered Messages | Call icon */
              <div className="h-16 px-4 border-b border-border/70 flex items-center justify-between shrink-0 bg-card relative z-30">
                {/* Left: 3 lines menu icon OR back arrow if in folder */}
                {activeFolder !== "all" ? (
                  <button
                    type="button"
                    onClick={() => setActiveFolder("all")}
                    className="size-9 rounded-full flex items-center justify-center text-foreground hover:bg-muted active:scale-95 transition-all cursor-pointer"
                    title="Back to all messages"
                    aria-label="Back to all messages"
                  >
                    <ArrowLeft className="size-4.5 stroke-[2.2]" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setChatSettingsInitialView("root");
                      setIsSettingsWizardOpen(true);
                    }}
                    className="size-9 rounded-full flex items-center justify-center text-foreground hover:text-foreground bg-white/40 dark:bg-white/[0.06] hover:bg-white/70 dark:hover:bg-white/[0.12] border border-black/10 dark:border-white/[0.12] backdrop-blur-md active:scale-95 transition-all cursor-pointer shadow-none"
                    title="Chat Settings"
                    aria-label="Chat Settings"
                  >
                    <Menu className="size-4.5 stroke-[2.2]" />
                  </button>
                )}

                {/* Middle: Centered Folder Title / Messages + Badge + Dropdown Trigger */}
                <div className="relative" ref={menuRef}>
                  <button
                    type="button"
                    onClick={() => setIsMenuOpen((prev) => !prev)}
                    className="flex items-center gap-1.5 px-2.5 py-1 -mx-2.5 rounded-full hover:bg-muted/70 active:scale-95 transition-all cursor-pointer select-none group"
                    aria-expanded={isMenuOpen}
                    aria-haspopup="true"
                  >
                    <h1 className="text-[16px] font-bold tracking-tight text-foreground group-hover:text-foreground">
                      {activeFolder === "archived" && "Archived Chats"}
                      {activeFolder === "locked" && "Locked Chats"}
                      {activeFolder === "all" && "Messages"}
                    </h1>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-muted/80 dark:bg-muted text-muted-foreground border border-border/60">
                      {filteredConversations.length}
                    </span>
                    <ChevronDown
                      className={cn(
                        "size-3.5 text-muted-foreground group-hover:text-foreground transition-transform duration-200 stroke-[2.2]",
                        isMenuOpen && "rotate-180"
                      )}
                    />
                  </button>

                  {/* Dropdown Menu: Downside slide with curved UI & Fazer style */}
                  <AnimatePresence>
                    {isMenuOpen && (
                      <motion.div
                        initial={{ opacity: 0, y: -6, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -6, scale: 0.95 }}
                        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute top-full left-1/2 -translate-x-1/2 mt-2 w-52 p-2 rounded-[28px] bg-card border border-border shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)] z-50 overflow-hidden select-none"
                      >
                        <div className="space-y-1">
                          {/* Option 0: All Messages (if inside a folder) */}
                          {activeFolder !== "all" && (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveFolder("all");
                                setIsMenuOpen(false);
                              }}
                              className="w-full flex items-center gap-3 px-4 py-3 rounded-[20px] text-[13.5px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer group"
                            >
                              <MessageSquare className="size-4.5 text-foreground stroke-[2]" />
                              <span>All Messages</span>
                            </button>
                          )}

                          {/* Option 1: Archived Chats */}
                          <button
                            type="button"
                            onClick={() => {
                              setActiveFolder("archived");
                              setIsMenuOpen(false);
                            }}
                            className={cn(
                              "w-full flex items-center gap-3 px-4 py-3 rounded-[20px] text-[13.5px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer group",
                              activeFolder === "archived" && "bg-muted"
                            )}
                          >
                            <Archive className="size-4.5 text-foreground stroke-[2]" />
                            <span>Archived Chats</span>
                          </button>

                          {/* Option 2: Locked Chats */}
                          <button
                            type="button"
                            onClick={() => {
                              setIsMenuOpen(false);
                              if (!settings.hasLockPin) {
                                toast.info("Set up a Chat Lock PIN to use Locked Chats");
                                openChatLockSettings();
                                return;
                              }
                              if (!isLockedFolderUnlocked) {
                                setLockGatePin("");
                                setLockGateError(null);
                                setIsLockGateOpen(true);
                                return;
                              }
                              setActiveFolder("locked");
                            }}
                            className={cn(
                              "w-full flex items-center gap-3 px-4 py-3 rounded-[20px] text-[13.5px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer group",
                              activeFolder === "locked" && "bg-muted"
                            )}
                          >
                            <Lock className="size-4.5 text-foreground stroke-[2]" />
                            <span>Locked Chats</span>
                          </button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {/* Right: New Chat compose + Drawer controls (if inDrawer) */}
                {inDrawer && onCloseDrawer ? (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={handleOpenNewChat}
                      className="size-8.5 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted active:scale-95 transition-all cursor-pointer"
                      title="New encrypted chat"
                      aria-label="New encrypted chat"
                    >
                      <SquarePen className="size-4 stroke-[2.2]" />
                    </button>
                    <Link
                      href="/chat"
                      onClick={onCloseDrawer}
                      className="size-8.5 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted active:scale-95 transition-all cursor-pointer"
                      title="Open full page /chat"
                    >
                      <ExternalLink className="size-4 stroke-[2.2]" />
                    </Link>
                    <button
                      type="button"
                      onClick={onCloseDrawer}
                      className="size-8.5 rounded-full bg-muted/80 hover:bg-muted active:scale-95 text-muted-foreground hover:text-foreground flex items-center justify-center transition-all cursor-pointer"
                      aria-label="Close drawer"
                      title="Close"
                    >
                      <X className="size-4 stroke-[2.5]" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleOpenNewChat}
                    className="size-9 rounded-full flex items-center justify-center text-foreground bg-muted/50 hover:bg-muted border border-border/70 active:scale-95 transition-all cursor-pointer shrink-0"
                    title="New encrypted chat"
                    aria-label="New encrypted chat"
                  >
                    <SquarePen className="size-4 stroke-[2.2]" />
                  </button>
                )}
              </div>
            )}

            {/* Search Input & Filter Button */}
            <div className="p-3 border-b border-border/50 flex items-center gap-2 relative z-20">
              <div className="relative flex-1 flex items-center">
                <Search className="absolute left-3.5 size-4 text-muted-foreground pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search contacts or messages..."
                  className="w-full h-9.5 pl-9.5 pr-8 rounded-full bg-muted/50 border border-border/70 text-[13px] text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-foreground/30 focus:bg-card transition-all"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2.5 text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              {/* Filter Button & Popup in Fazer Liquid Glass style */}
              <div className="relative" ref={filterRef}>
                <button
                  type="button"
                  onClick={() => setIsFilterOpen((prev) => !prev)}
                  className="size-9.5 rounded-full flex items-center justify-center transition-all cursor-pointer shrink-0 border border-border/80 bg-muted/50 hover:bg-muted text-foreground active:scale-95"
                  title="Filter chats"
                  aria-label="Filter chats"
                  aria-expanded={isFilterOpen}
                >
                  <Filter className="size-4 stroke-[2]" />
                </button>

                {/* Filter Dropdown Menu: Unread Messages & Mark All As Read */}
                <AnimatePresence>
                  {isFilterOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: -6, scale: 0.95 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -6, scale: 0.95 }}
                      transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                      className="absolute top-full right-0 mt-2 w-52 p-2 rounded-[28px] bg-card border border-border shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)] z-50 overflow-hidden select-none"
                    >
                      <div className="space-y-1">
                        {/* Option 0: Select Chat */}
                        <button
                          type="button"
                          onClick={handleStartSelection}
                          className="w-full flex items-center gap-3 px-4 py-3 rounded-[20px] text-[13.5px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer group"
                        >
                          <CheckSquare className="size-4.5 text-foreground stroke-[2]" />
                          <span>Select Chat</span>
                        </button>

                        {/* Option 1: Unread Messages */}
                        <button
                          type="button"
                          onClick={() => {
                            setIsFilterOpen(false);
                          }}
                          className="w-full flex items-center gap-3 px-4 py-3 rounded-[20px] text-[13.5px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer group"
                        >
                          <MessageSquare className="size-4.5 text-foreground stroke-[2]" />
                          <span>Unread Messages</span>
                        </button>

                        {/* Option 2: Mark All As Read */}
                        <button
                          type="button"
                          onClick={() => {
                            handleMarkAsRead();
                            setIsFilterOpen(false);
                          }}
                          className="w-full flex items-center gap-3 px-4 py-3 rounded-[20px] text-[13.5px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer group"
                        >
                          <MailCheck className="size-4.5 text-foreground stroke-[2]" />
                          <span>Mark All As Read</span>
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>

            {/* Contacts Line-by-Line List: Internal smooth scroll with overscroll contain */}
            <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar overscroll-contain">
              {/* Slim reconnect strip: a failed background refresh never hides real rows. */}
              {conversationsLoadError && conversations.length > 0 ? (
                <div className="flex items-center justify-between gap-3 px-4 py-2 bg-muted/50 border-b border-border/40">
                  <span className="fazer-meta truncate">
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
              <div className="fazer-divide pb-28 md:pb-6">
                {/* Skeleton only when there is literally nothing to show, cached/loaded
                    rows always paint while a refresh runs behind them. Only reachable in
                    the unlocked tree, where the bootstrap has already resolved ready. */}
                {isLoadingConversations && conversations.length === 0 ? (
                  <div className="p-4 space-y-4">
                    {[0, 1, 2, 3, 4].map((idx) => (
                      <div key={idx} className="flex items-center gap-3 animate-pulse">
                        <div className="size-11 rounded-full bg-muted shrink-0" />
                        <div className="flex-1 space-y-2">
                          <div className="h-3.5 w-32 rounded-full bg-muted" />
                          <div className="h-3 w-48 rounded-full bg-muted/70" />
                        </div>
                        <div className="h-3 w-10 rounded-full bg-muted/60 shrink-0" />
                      </div>
                    ))}
                  </div>
                ) : filteredConversations.length === 0 ? (
                  <div className="py-16 px-6 text-center space-y-3">
                    <p className="text-[13.5px] text-muted-foreground">
                      {conversationsLoadError
                        ? "Couldn't load chats"
                        : searchQuery.trim()
                          ? "No conversations found"
                          : activeFolder === "archived"
                            ? "No archived chats"
                            : activeFolder === "locked"
                              ? "No locked chats"
                              : "No encrypted chats yet"}
                    </p>
                    {conversationsLoadError ? (
                      <button
                        type="button"
                        onClick={() => void refreshConversations()}
                        className="px-5 py-2.5 rounded-full bg-theme-btn text-white text-[13.5px] font-semibold cursor-pointer active:scale-95 transition-transform shadow-none! [box-shadow:none]!"
                      >
                        Retry
                      </button>
                    ) : !searchQuery.trim() && activeFolder === "all" && e2eeStatus === "ready" ? (
                      <button
                        type="button"
                        onClick={handleOpenNewChat}
                        className="px-5 py-2.5 rounded-full bg-theme-btn text-white text-[13.5px] font-semibold cursor-pointer active:scale-95 transition-transform shadow-none! [box-shadow:none]!"
                      >
                        Start New Chat
                      </button>
                    ) : null}
                  </div>
                ) : (
                  filteredConversations.map((c) => {
                  const hasUnread = Boolean(c.unreadCount && c.unreadCount > 0);
                  const isSelected = selectedChatIds.includes(c.id);

                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        if (isContactLongPress.current) {
                          isContactLongPress.current = false;
                          return;
                        }
                        handleSelectContact(c.id);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openRowContextMenu(e.clientX, e.clientY, c);
                      }}
                      onTouchStart={(e) => {
                        const touch = e.touches[0];
                        if (!touch) return;
                        const { clientX, clientY } = touch;
                        isContactLongPress.current = false;
                        if (contactLongPressTimerRef.current) {
                          clearTimeout(contactLongPressTimerRef.current);
                        }
                        contactLongPressTimerRef.current = setTimeout(() => {
                          isContactLongPress.current = true;
                          if (typeof navigator !== "undefined" && navigator.vibrate) {
                            try {
                              navigator.vibrate(35);
                            } catch {}
                          }
                          openRowContextMenu(clientX, clientY, c);
                        }, 450);
                      }}
                      onTouchEnd={() => {
                        if (contactLongPressTimerRef.current) {
                          clearTimeout(contactLongPressTimerRef.current);
                          contactLongPressTimerRef.current = null;
                        }
                      }}
                      onTouchMove={() => {
                        if (contactLongPressTimerRef.current) {
                          clearTimeout(contactLongPressTimerRef.current);
                          contactLongPressTimerRef.current = null;
                        }
                      }}
                      onTouchCancel={() => {
                        if (contactLongPressTimerRef.current) {
                          clearTimeout(contactLongPressTimerRef.current);
                          contactLongPressTimerRef.current = null;
                        }
                      }}
                      className={cn(
                        "w-full text-left p-3.5 sm:px-4 flex items-center gap-3 transition-colors hover:bg-muted/50 active:bg-muted/80 cursor-pointer select-none",
                        hasUnread && "bg-muted/20",
                        isSelected && "bg-muted/60"
                      )}
                    >
                      {/* Avatar with optional online dot OR checkmark in selection mode */}
                      <div className="relative size-11 shrink-0">
                        <div className="size-full rounded-full overflow-hidden border border-border/80">
                          <Image
                            src={c.friend.avatar}
                            alt={c.friend.name}
                            width={44}
                            height={44}
                            className="size-full object-cover"
                            unoptimized
                          />
                        </div>

                        {/* Selection mode check circle (like WhatsApp reference image) */}
                        {isSelectionMode ? (
                          <span
                            className={cn(
                              "absolute bottom-0 right-0 size-4.5 rounded-full flex items-center justify-center ring-2 ring-card z-10 transition-all",
                              isSelected
                                ? "bg-success text-white"
                                : "bg-card/80 border border-border text-transparent"
                            )}
                          >
                            <Check className="size-3 stroke-[3]" />
                          </span>
                        ) : (
                          c.friend.isOnline && (
                            <span
                              className="absolute bottom-0 right-0 size-3 rounded-full bg-success ring-2 ring-card z-10"
                              title="Online"
                            />
                          )
                        )}
                      </div>

                      {/* Info & Last Message Snippet */}
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[14.5px] font-semibold text-foreground truncate">
                              {c.friend.name}
                            </span>
                            {c.friend.isVerified && (
                              <TwitterVerifiedBadge className="size-3.5 shrink-0" />
                            )}
                            {c.isPinned && (
                              <Pin className="size-3 text-muted-foreground rotate-45 shrink-0" />
                            )}
                            {c.isMuted && (
                              <VolumeX className="size-3 text-muted-foreground shrink-0" />
                            )}
                          </div>
                          <span className="fazer-meta shrink-0 font-medium">
                            {c.lastMessageTime}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <p
                            className={cn(
                              "text-[12.5px] truncate",
                              c.friend.isTyping
                                ? "text-primary font-semibold"
                                : hasUnread
                                  ? "text-foreground font-semibold"
                                  : "text-muted-foreground"
                            )}
                          >
                            {c.friend.isTyping ? "typing…" : <AppleEmojiText text={c.lastMessage} />}
                          </p>
                          {hasUnread && (
                            <span className="size-5 rounded-full bg-blue-600 text-white text-[10.5px] font-bold flex items-center justify-center shrink-0">
                              {c.unreadCount}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Context Menu (Telegram style: right-click / long-press on message) */}
      <AnimatePresence>
        {contextMenu && (
          <div
            className="fixed inset-0 z-50 select-none"
            onClick={() => setContextMenu(null)}
          >
            <motion.div
              ref={contextMenuRef}
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.94 }}
              transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
              style={{
                position: "fixed",
                left: contextMenu.x,
                top: contextMenu.y,
              }}
              onClick={(e) => e.stopPropagation()}
              className="w-52 p-2 rounded-[24px] bg-card border border-border shadow-[0_16px_40px_rgba(0,0,0,0.12)] dark:shadow-[0_20px_48px_rgba(0,0,0,0.7)] overflow-hidden"
            >
              <div className="space-y-0.5 text-[13px] font-semibold text-foreground">
                {/* 1. Reply */}
                <button
                  type="button"
                  onClick={() => {
                    const msg = contextMenu.message;
                    setReplyingTo({
                      id: msg.id,
                      senderName: msg.isOutgoing ? "You" : (activeConversation?.friend.name || "User"),
                      text: msg.text || "Payment transaction",
                    });
                    setContextMenu(null);
                    textareaRef.current?.focus();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  <Reply className="size-4 stroke-[2]" />
                  <span>Reply</span>
                </button>

                {/* 2. Edit (only for outgoing messages with text) */}
                {contextMenu.message.isOutgoing && contextMenu.message.text && (
                  <button
                    type="button"
                    onClick={() => {
                      const msg = contextMenu.message;
                      setEditingMsg({
                        id: msg.id,
                        originalText: msg.text || "",
                      });
                      setInputText(msg.text || "");
                      setContextMenu(null);
                      textareaRef.current?.focus();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                  >
                    <Edit2 className="size-4 stroke-[2]" />
                    <span>Edit</span>
                  </button>
                )}

                {/* 3. Pin / Unpin */}
                <button
                  type="button"
                  onClick={() => {
                    if (!activeConversation) return;
                    void togglePinMessage(
                      activeConversation.id,
                      contextMenu.message.id,
                      !contextMenu.message.isPinned,
                    );
                    setContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  <Pin className="size-4 stroke-[2]" />
                  <span>{contextMenu.message.isPinned ? "Unpin" : "Pin"}</span>
                </button>

                {/* 4. Copy Selected Text (Visible when user highlighted specific words in message) */}
                {contextMenu.selectedText && (
                  <button
                    type="button"
                    onClick={() => {
                      if (contextMenu.selectedText) {
                        navigator.clipboard.writeText(contextMenu.selectedText);
                      }
                      setContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left font-semibold text-[#0066ff]"
                  >
                    <Copy className="size-4 stroke-[2]" />
                    <span>Copy Selected Text</span>
                  </button>
                )}

                {/* 5. Copy Full Text */}
                {contextMenu.message.text && (
                  <button
                    type="button"
                    onClick={() => {
                      if (contextMenu.message.text) {
                        navigator.clipboard.writeText(contextMenu.message.text);
                      }
                      setContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                  >
                    <Copy className="size-4 stroke-[2]" />
                    <span>Copy Text</span>
                  </button>
                )}

                {/* 5. Bookmarks */}
                <button
                  type="button"
                  onClick={() => {
                    if (!activeConversation) return;
                    void toggleBookmarkMessage(
                      activeConversation.id,
                      contextMenu.message.id,
                      !contextMenu.message.isBookmarked,
                    );
                    setContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  <Bookmark className="size-4 stroke-[2]" />
                  <span>
                    {contextMenu.message.isBookmarked
                      ? "Remove Bookmark"
                      : "Bookmark"}
                  </span>
                </button>

                {/* 6. Select */}
                <button
                  type="button"
                  onClick={() => {
                    setIsMsgSelectionMode(true);
                    setSelectedMsgIds([contextMenu.message.id]);
                    setContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  <CheckSquare className="size-4 stroke-[2]" />
                  <span>Select</span>
                </button>

                {/* 7. Delete */}
                <button
                  type="button"
                  onClick={() => {
                    setDeleteModalMsg(contextMenu.message);
                    setContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] text-destructive hover:bg-destructive/10 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  <Trash2 className="size-4 stroke-[2]" />
                  <span>Delete</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Context Menu for Conversation Item in Contacts List (Right Click or Long Press) */}
      <AnimatePresence>
        {chatRowContextMenu && (
          <div
            className="fixed inset-0 z-50 select-none"
            onClick={() => setChatRowContextMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setChatRowContextMenu(null);
            }}
          >
            <motion.div
              ref={chatRowContextMenuRef}
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.94 }}
              transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
              style={{
                position: "fixed",
                left: chatRowContextMenu.x,
                top: chatRowContextMenu.y,
              }}
              onClick={(e) => e.stopPropagation()}
              className="w-52 p-1.5 rounded-[24px] bg-card border border-border shadow-[0_16px_40px_rgba(0,0,0,0.14)] dark:shadow-[0_20px_48px_rgba(0,0,0,0.7)] overflow-hidden"
            >
              <div className="space-y-0.5 text-[13px] font-semibold text-foreground">
                {/* 1. Select Chat */}
                <button
                  type="button"
                  onClick={() => {
                    const targetId = chatRowContextMenu.conversation.id;
                    setIsSelectionMode(true);
                    setSelectedChatIds([targetId]);
                    setChatRowContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  <CheckSquare className="size-4 stroke-[2] text-foreground" />
                  <span>Select Chat</span>
                </button>

                {/* 2. Mark As Read / Mark As Unread */}
                <button
                  type="button"
                  onClick={() => {
                    const targetId = chatRowContextMenu.conversation.id;
                    const hasUnread = Boolean(
                      chatRowContextMenu.conversation.unreadCount &&
                        chatRowContextMenu.conversation.unreadCount > 0
                    );
                    setConversations((prev) =>
                      prev.map((item) =>
                        item.id === targetId
                          ? { ...item, unreadCount: hasUnread ? 0 : 1 }
                          : item
                      )
                    );
                    if (hasUnread) {
                      void updateConversationState(targetId, { action: "read" });
                    }
                    setChatRowContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  {chatRowContextMenu.conversation.unreadCount &&
                  chatRowContextMenu.conversation.unreadCount > 0 ? (
                    <>
                      <CheckCheck className="size-4 stroke-[2] text-foreground" />
                      <span>Mark as read</span>
                    </>
                  ) : (
                    <>
                      <MailCheck className="size-4 stroke-[2] text-foreground" />
                      <span>Mark as unread</span>
                    </>
                  )}
                </button>

                {/* 3. Pin / Unpin */}
                <button
                  type="button"
                  onClick={() => {
                    const target = chatRowContextMenu.conversation;
                    void updateConversationState(target.id, { isPinned: !target.isPinned });
                    setChatRowContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  {chatRowContextMenu.conversation.isPinned ? (
                    <>
                      <PinOff className="size-4 stroke-[2] text-foreground" />
                      <span>Unpin</span>
                    </>
                  ) : (
                    <>
                      <Pin className="size-4 stroke-[2] text-foreground" />
                      <span>Pin</span>
                    </>
                  )}
                </button>

                {/* 4. Mute / Unmute */}
                <button
                  type="button"
                  onClick={() => {
                    const target = chatRowContextMenu.conversation;
                    void updateConversationState(target.id, { isMuted: !target.isMuted });
                    setChatRowContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  {chatRowContextMenu.conversation.isMuted ? (
                    <>
                      <Volume2 className="size-4 stroke-[2] text-foreground" />
                      <span>Unmute</span>
                    </>
                  ) : (
                    <>
                      <VolumeX className="size-4 stroke-[2] text-foreground" />
                      <span>Mute</span>
                    </>
                  )}
                </button>

                {/* 5. Archive */}
                <button
                  type="button"
                  onClick={() => {
                    const target = chatRowContextMenu.conversation;
                    void updateConversationState(target.id, { isArchived: !target.isArchived });
                    setChatRowContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  <Archive className="size-4 stroke-[2] text-foreground" />
                  <span>
                    {chatRowContextMenu.conversation.isArchived
                      ? "Unarchive"
                      : "Archive"}
                  </span>
                </button>

                {/* 6. Lock Chat */}
                <button
                  type="button"
                  onClick={() => {
                    const target = chatRowContextMenu.conversation;
                    if (!target.isLocked && !settings.hasLockPin) {
                      toast.info("Set up a Chat Lock PIN first");
                      setChatRowContextMenu(null);
                      openChatLockSettings();
                      return;
                    }
                    if (target.isLocked && settings.hasLockPin) {
                      // Unlocking a locked chat proves the Chat Lock PIN; route through the gate.
                      setPendingUnlockConvId(target.id);
                      setLockGatePin("");
                      setLockGateError(null);
                      setChatRowContextMenu(null);
                      setIsLockGateOpen(true);
                      return;
                    }
                    void updateConversationState(target.id, { isLocked: !target.isLocked });
                    setChatRowContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  <Lock className="size-4 stroke-[2] text-foreground" />
                  <span>
                    {chatRowContextMenu.conversation.isLocked
                      ? "Unlock chat"
                      : "Lock chat"}
                  </span>
                </button>

                {/* Divider */}
                <div className="my-1 h-px bg-border/50" />

                {/* 7. Clear Chat */}
                <button
                  type="button"
                  onClick={() => {
                    setTargetClearChat(chatRowContextMenu.conversation);
                    setIsClearChatModalOpen(true);
                    setChatRowContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  <Eraser className="size-4 stroke-[2] text-foreground" />
                  <span>Clear chat</span>
                </button>

                {/* 8. Delete Chat */}
                <button
                  type="button"
                  onClick={() => {
                    const targetId = chatRowContextMenu.conversation.id;
                    setSelectedChatIds([targetId]);
                    setIsDeleteChatsModalOpen(true);
                    setChatRowContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[14px] text-destructive hover:bg-destructive/10 active:scale-[0.98] transition-all cursor-pointer text-left"
                >
                  <Trash2 className="size-4 stroke-[2]" />
                  <span>Delete chat</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Drawer (Canonical Fazer_Wizard bottom-connected slide-up sheet) */}
      <DrawerPortal
        isOpen={Boolean(deleteModalMsg)}
        onClose={() => setDeleteModalMsg(null)}
        zIndex="z-50"
      >
        {deleteModalMsg && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Delete Message"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col transform-gpu"
          >
            {/* Top native drag pill */}
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            {/* Header: Centered Title & Close Button */}
            <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
              <div className="size-8 shrink-0 pointer-events-none" aria-hidden="true" />
              <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
                Delete Message?
              </h2>
              <button
                type="button"
                onClick={() => setDeleteModalMsg(null)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Content Area */}
            <div className="p-5 sm:p-6 space-y-4 text-center">
              <AnimatedTrashBin />

              <p className="text-[13px] text-muted-foreground">
                Choose how you want to delete this message.
              </p>

              <div className="space-y-2 pt-1">
                {/* Delete for everyone (only available if outgoing) */}
                {deleteModalMsg.isOutgoing && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!activeConversation) return;
                      void deleteMessage(activeConversation.id, deleteModalMsg.id, "everyone");
                      setDeleteModalMsg(null);
                    }}
                    className="w-full h-11 rounded-[18px] bg-destructive text-white hover:bg-destructive-hover text-[13.5px] font-semibold transition-all cursor-pointer active:scale-98"
                  >
                    Delete for everyone
                  </button>
                )}

                {/* Delete for me */}
                <button
                  type="button"
                  onClick={() => {
                    if (!activeConversation) return;
                    void deleteMessage(activeConversation.id, deleteModalMsg.id, "me");
                    setDeleteModalMsg(null);
                  }}
                  className="w-full h-11 rounded-[18px] bg-muted/70 hover:bg-muted border border-border/70 text-foreground text-[13.5px] font-semibold transition-all cursor-pointer active:scale-98"
                >
                  Delete for me
                </button>

                {/* Cancel */}
                <button
                  type="button"
                  onClick={() => setDeleteModalMsg(null)}
                  className="w-full h-10 text-[13px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </DrawerPortal>

      {/* Confirmation Drawer: Bulk Delete Selected Messages (Fazer_Wizard Style) */}
      <DrawerPortal
        isOpen={isBulkDeleteModalOpen}
        onClose={() => setIsBulkDeleteModalOpen(false)}
        zIndex="z-50"
      >
        {isBulkDeleteModalOpen && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Delete Selected Messages"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col transform-gpu"
          >
            {/* Top native drag pill */}
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            {/* Header: Centered Title & Close Button */}
            <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
              <div className="size-8 shrink-0 pointer-events-none" aria-hidden="true" />
              <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
                Delete {selectedMsgIds.length} {selectedMsgIds.length === 1 ? "Message" : "Messages"}?
              </h2>
              <button
                type="button"
                onClick={() => setIsBulkDeleteModalOpen(false)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Content Area */}
            <div className="p-5 sm:p-6 space-y-4 text-center">
              <AnimatedTrashBin />

              <p className="text-[13px] text-muted-foreground leading-relaxed">
                Are you sure you want to delete the selected {selectedMsgIds.length === 1 ? "message" : "messages"}? This action cannot be undone.
              </p>

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    if (!activeConversation) return;
                    for (const msgId of selectedMsgIds) {
                      void deleteMessage(activeConversation.id, msgId, "me");
                    }
                    setIsMsgSelectionMode(false);
                    setSelectedMsgIds([]);
                    setIsBulkDeleteModalOpen(false);
                  }}
                  className="w-full h-11 rounded-[18px] bg-destructive text-white hover:bg-destructive-hover text-[13.5px] font-semibold transition-all cursor-pointer active:scale-98"
                >
                  Delete
                </button>

                <button
                  type="button"
                  onClick={() => setIsBulkDeleteModalOpen(false)}
                  className="w-full h-10 text-[13px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </DrawerPortal>

      {/* Confirmation Drawer: Delete Selected Chats from Contacts List (Fazer_Wizard Style) */}
      <DrawerPortal
        isOpen={isDeleteChatsModalOpen}
        onClose={() => setIsDeleteChatsModalOpen(false)}
        zIndex="z-50"
      >
        {isDeleteChatsModalOpen && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Delete Selected Chats"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col transform-gpu"
          >
            {/* Top native drag pill */}
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            {/* Header: Centered Title & Close Button */}
            <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
              <div className="size-8 shrink-0 pointer-events-none" aria-hidden="true" />
              <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
                Delete {selectedChatIds.length} {selectedChatIds.length === 1 ? "Chat" : "Chats"}?
              </h2>
              <button
                type="button"
                onClick={() => setIsDeleteChatsModalOpen(false)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Content Area */}
            <div className="p-5 sm:p-6 space-y-4 text-center">
              <AnimatedTrashBin />

              <p className="text-[13px] text-muted-foreground leading-relaxed">
                Are you sure you want to delete the selected {selectedChatIds.length === 1 ? "chat" : "chats"} and all message history?
              </p>

              {selectedChatIds.some((id) => conversations.find((c) => c.id === id)?.isLocked) ? (
                <div className="space-y-2 text-left">
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    placeholder="Chat Lock PIN"
                    value={deleteLockPin}
                    onChange={(e) => {
                      setDeleteLockPin(e.target.value.replace(/\D/g, "").slice(0, 8));
                      setDeleteLockError(null);
                    }}
                    aria-label="Chat Lock PIN"
                    className="w-full h-11 px-4 rounded-2xl bg-muted/40 border border-border text-center text-[16px] fazer-mono tracking-[0.3em] text-foreground outline-none focus:border-foreground/40"
                  />
                  {deleteLockError ? (
                    <p role="alert" className="text-[12.5px] font-medium text-destructive text-center">
                      {deleteLockError}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => void confirmDeleteChats()}
                  disabled={deleteBusy}
                  className="w-full h-11 rounded-[18px] bg-destructive text-white hover:bg-destructive-hover text-[13.5px] font-semibold transition-all cursor-pointer active:scale-98 disabled:opacity-40"
                >
                  {deleteBusy ? "Deleting…" : "Delete"}
                </button>

                <button
                  type="button"
                  onClick={() => setIsDeleteChatsModalOpen(false)}
                  className="w-full h-10 text-[13px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </DrawerPortal>

      {/* Confirmation Drawer: Clear Chat (Canonical FAZER_WIZARD Style) */}
      <DrawerPortal
        isOpen={isClearChatModalOpen}
        onClose={() => {
          setIsClearChatModalOpen(false);
          setTargetClearChat(null);
        }}
        zIndex="z-[120]"
      >
        {isClearChatModalOpen && (targetClearChat || activeConversation) && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Clear Chat History"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col transform-gpu"
          >
            {/* Top native drag pill */}
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            {/* Header: Centered Title & Close Button */}
            <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
              <div className="size-8 shrink-0 pointer-events-none" aria-hidden="true" />
              <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
                Clear Chat History?
              </h2>
              <button
                type="button"
                onClick={() => setIsClearChatModalOpen(false)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Content Area */}
            <div className="p-5 sm:p-6 space-y-4 text-center">
              <AnimatedTrashBin />

              <div className="space-y-1">
                <p className="text-[14px] font-semibold text-foreground">
                  Clear all messages with {(targetClearChat || activeConversation)?.friend.name}?
                </p>
                <p className="text-[12.5px] text-muted-foreground leading-relaxed max-w-xs mx-auto">
                  This will permanently delete all messages and media in this conversation for you. This action cannot be undone.
                </p>
              </div>

              <div className="space-y-2 pt-2">
                <button
                  type="button"
                  onClick={confirmClearChat}
                  className="w-full h-11 rounded-[18px] bg-destructive text-white hover:bg-destructive-hover text-[13.5px] font-semibold transition-all cursor-pointer active:scale-98 shadow-none"
                >
                  Clear Chat
                </button>

                <button
                  type="button"
                  onClick={() => setIsClearChatModalOpen(false)}
                  className="w-full h-10 text-[13px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </DrawerPortal>

      {/* Confirmation Drawer: Block User (Canonical FAZER_WIZARD Style) */}
      <DrawerPortal
        isOpen={isBlockUserModalOpen}
        onClose={() => setIsBlockUserModalOpen(false)}
        zIndex="z-[120]"
      >
        {isBlockUserModalOpen && activeConversation && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Block User"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col transform-gpu"
          >
            {/* Top native drag pill */}
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            {/* Header: Centered Title & Close Button */}
            <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
              <div className="size-8 shrink-0 pointer-events-none" aria-hidden="true" />
              <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
                Block {activeConversation.friend.name}?
              </h2>
              <button
                type="button"
                onClick={() => setIsBlockUserModalOpen(false)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Content Area */}
            <div className="p-5 sm:p-6 space-y-4 text-center">
              {/* Avatar with block badge */}
              <div className="relative size-14 mx-auto">
                <div className="size-full rounded-full overflow-hidden border-2 border-border/80 shadow-xs">
                  <Image
                    src={activeConversation.friend.avatar}
                    alt={activeConversation.friend.name}
                    width={56}
                    height={56}
                    className="size-full object-cover"
                    unoptimized
                  />
                </div>
                <div className="absolute -bottom-1 -right-1 size-5.5 rounded-full bg-destructive text-white flex items-center justify-center shadow-xs ring-2 ring-card">
                  <UserX className="size-3.5 stroke-[2.5]" />
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="text-[14px] font-semibold text-foreground">
                  Block {activeConversation.friend.name} ({activeConversation.friend.handle})?
                </p>
                <p className="text-[12.5px] text-muted-foreground leading-relaxed max-w-[340px] mx-auto">
                  They will no longer be able to send you messages or call you on Fazer. Onchain payments will still arrive in your wallet marked with <BlockedUserBadge className="inline-flex align-middle mx-0.5" /> in history.
                </p>
              </div>

              <div className="space-y-2 pt-2">
                <button
                  type="button"
                  onClick={confirmBlockUser}
                  className="w-full h-11 rounded-[18px] bg-destructive text-white hover:bg-destructive-hover text-[13.5px] font-semibold transition-all cursor-pointer active:scale-98 shadow-none"
                >
                  Block User
                </button>

                <button
                  type="button"
                  onClick={() => setIsBlockUserModalOpen(false)}
                  className="w-full h-10 text-[13px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </DrawerPortal>

      {/* Payment Details Drawer (Slide-up Bottom Sheet Wizard connected directly to the screen bottom) */}
      <DrawerPortal
        isOpen={Boolean(selectedPaymentDetail)}
        onClose={() => setSelectedPaymentDetail(null)}
        zIndex="z-50"
      >
        {selectedPaymentDetail && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Payment History"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
          >
            {/* Top native drag pill */}
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            {/* Header: Centered Title, Back & Close Button */}
            <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
              <button
                type="button"
                onClick={() => setSelectedPaymentDetail(null)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Back"
              >
                <ArrowLeft className="size-4 stroke-[2.2]" />
              </button>

              <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
                Payment History
              </h2>

              <button
                type="button"
                onClick={() => setSelectedPaymentDetail(null)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Content Area */}
            <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar p-5 sm:p-6 space-y-4">
              {/* Date Super Header */}
              <div className="text-[11px] font-bold tracking-wider uppercase text-muted-foreground">
                Today
              </div>

              {/* Main History Card */}
              <div className="rounded-[24px] bg-muted/40 dark:bg-muted/20 border border-border/80 p-4 sm:p-5 space-y-4 shadow-xs">
                {/* Header Row: Contact Profile Avatar + Name/Sent + Amount */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="size-11 rounded-full overflow-hidden shrink-0 border border-border/70">
                      <Image
                        src={selectedPaymentDetail.recipientAvatar}
                        alt={selectedPaymentDetail.recipientName}
                        width={44}
                        height={44}
                        className="size-full object-cover"
                        unoptimized
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[15px] font-bold text-foreground block truncate">
                          {selectedPaymentDetail.recipientName}
                        </span>
                        {(selectedPaymentDetail.isBlocked || (selectedPaymentDetail.recipientId && blockedUserIds.includes(selectedPaymentDetail.recipientId))) && (
                          <BlockedUserBadge />
                        )}
                      </div>
                      <span className="text-[12px] font-semibold text-muted-foreground block">
                        {selectedPaymentDetail.isOutgoing ? "Sent" : "Received"}
                      </span>
                    </div>
                  </div>

                  {/* Right: (USDC Logo) -100.00 USDC */}
                  <div className="flex items-center gap-1.5 font-bold text-[17px] sm:text-[18px] fazer-num text-foreground shrink-0">
                    <AssetTokenIcon symbol={selectedPaymentDetail.payment.token} size={20} className="size-5 shrink-0" />
                    <span>
                      {selectedPaymentDetail.isOutgoing ? `-${selectedPaymentDetail.payment.amount}` : `+${selectedPaymentDetail.payment.amount}`}{" "}
                      <span className="text-[13px] font-semibold text-muted-foreground">
                        {selectedPaymentDetail.payment.token}
                      </span>
                    </span>
                  </div>
                </div>

                {/* Breakdown Rows */}
                <div className="pt-2 border-t fazer-hairline space-y-3 text-[13px]">
                  {/* Recipient / Sender */}
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground font-medium">
                      {selectedPaymentDetail.isOutgoing ? "Recipient" : "Sender"}
                    </span>
                    <div className="flex items-center gap-1.5 font-semibold text-foreground">
                      <div className="size-4.5 rounded-full overflow-hidden shrink-0 border border-border/60">
                        <Image
                          src={selectedPaymentDetail.recipientAvatar}
                          alt={selectedPaymentDetail.recipientName}
                          width={18}
                          height={18}
                          className="size-full object-cover"
                          unoptimized
                        />
                      </div>
                      <span>{selectedPaymentDetail.recipientName}</span>
                      {(selectedPaymentDetail.isBlocked || (selectedPaymentDetail.recipientId && blockedUserIds.includes(selectedPaymentDetail.recipientId))) && (
                        <BlockedUserBadge />
                      )}
                    </div>
                  </div>

                  {/* Tx Hash / Explorer */}
                  {selectedPaymentDetail.payment.txRef ? (
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground font-medium">Tx Hash</span>
                      <a
                        href={selectedPaymentDetail.payment.explorerUrl ?? txUrl(selectedPaymentDetail.payment.txRef, primaryChainIdForMode(selectedPaymentDetail.payment.networkMode), selectedPaymentDetail.payment.networkMode)}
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
                      {selectedPaymentDetail.payment.amount} {selectedPaymentDetail.payment.token}
                    </span>
                  </div>

                  {/* Chain */}
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground font-medium">Chain</span>
                    <div className="flex items-center gap-1.5 font-semibold text-foreground">
                      <Image
                        src={/base/i.test(selectedPaymentDetail.payment.network || "") || selectedPaymentDetail.payment.networkMode === "mainnet" ? "/brand/base.svg" : "/brand/arc.svg"}
                        alt=""
                        width={16}
                        height={16}
                        className="size-4 shrink-0"
                        unoptimized
                      />
                      <span>{selectedPaymentDetail.payment.network || (selectedPaymentDetail.payment.networkMode === "mainnet" ? "Base" : "Arc Testnet")}</span>
                    </div>
                  </div>

                  {/* Date/Time */}
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground font-medium">Date/Time</span>
                    <span className="font-medium text-foreground fazer-num">
                      {selectedPaymentDetail.timestamp}
                    </span>
                  </div>

                  {/* Clean Monochrome Status Confirmation Banner */}
                  <div className="mt-3 px-4 py-2.5 rounded-[18px] bg-card border border-border/70 text-center">
                    <p className="text-[12.5px] font-semibold text-foreground tracking-tight">
                      {selectedPaymentDetail.isOutgoing
                        ? `Successfully Sent ${selectedPaymentDetail.payment.amount} ${selectedPaymentDetail.payment.token}`
                        : `Successfully Received ${selectedPaymentDetail.payment.amount} ${selectedPaymentDetail.payment.token}`}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </DrawerPortal>

      {/* Bookmarks Section Drawer (Canonical Fazer_Wizard bottom-connected slide-up sheet) */}
      <DrawerPortal
        isOpen={isBookmarksOpen}
        onClose={() => setIsBookmarksOpen(false)}
        zIndex="z-50"
      >
        {isBookmarksOpen && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Bookmarks"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
          >
            {/* Top native drag pill */}
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            {/* Header: Centered Title & Close Button */}
            <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
              <div className="size-8 shrink-0 pointer-events-none" aria-hidden="true" />
              <div className="flex items-center gap-2 text-foreground font-bold text-[17px] tracking-tight">
                <Bookmark className="size-4.5 text-[#0066ff] stroke-[2.2]" />
                <span>Bookmarks</span>
              </div>
              <button
                type="button"
                onClick={() => setIsBookmarksOpen(false)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Bookmarks List */}
            <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-3 thin-scrollbar">
              {conversations.flatMap((c) =>
                c.messages
                  .filter((m) => Boolean(m.isBookmarked))
                  .map((m) => ({ ...m, contactName: c.friend.name, convoId: c.id }))
              ).length === 0 ? (
                <div className="py-12 flex flex-col items-center justify-center text-center p-6 text-muted-foreground">
                  <Bookmark className="size-10 stroke-[1.5] mb-2 opacity-40 text-muted-foreground" />
                  <p className="text-[14px] font-semibold text-foreground">
                    No bookmarks yet
                  </p>
                  <p className="text-[12px] text-muted-foreground mt-0.5">
                    Right-click or long-press any message and select Bookmark to save it here.
                  </p>
                </div>
              ) : (
                conversations.flatMap((c) =>
                  c.messages
                    .filter((m) => Boolean(m.isBookmarked))
                    .map((m) => (
                      <div
                        key={m.id}
                        className="p-3.5 rounded-[22px] bg-muted/40 dark:bg-muted/20 border border-border/70 space-y-1.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-[#0066ff]">
                            {c.friend.name}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              void toggleBookmarkMessage(c.id, m.id, false);
                            }}
                            className="text-[10.5px] text-muted-foreground hover:text-destructive cursor-pointer font-medium"
                          >
                            Remove
                          </button>
                        </div>
                        <p className="text-[12.5px] text-foreground leading-relaxed">
                          {m.text || "Payment transaction"}
                        </p>
                        <span className="text-[10px] text-muted-foreground block">
                          {m.timestamp}
                        </span>
                      </div>
                    ))
                )
              )}
            </div>
          </motion.div>
        )}
      </DrawerPortal>

      {/* Chat Settings Wizard: Modal bottom drawer with Fazer curved design */}
      <ChatSettingsWizard
        isOpen={isSettingsWizardOpen}
        initialView={chatSettingsInitialView}
        onClose={() => {
          setIsSettingsWizardOpen(false);
          setChatSettingsInitialView("root");
        }}
        onOpenOwnProfile={() => setIsOwnProfileOpen(true)}
        onOpenChangeE2eePin={() => setIsChangeE2eePinOpen(true)}
      />

      {/* User's Own Profile Drawer (Triggered from Chat Settings -> Chat Profile) */}
      <UserProfileDrawer
        isOpen={isOwnProfileOpen}
        onClose={() => setIsOwnProfileOpen(false)}
        user={selfProfile}
      />

      {/* Contact Profile Drawer: Individual contact settings & Web3 payments */}
      {activeConversation && (
        <ChatContactProfileDrawer
          isOpen={isContactProfileOpen}
          onClose={() => setIsContactProfileOpen(false)}
          conversationId={activeConversation.id}
          friend={activeConversation.friend}
          isMuted={activeConversation.isMuted}
          isLocked={activeConversation.isLocked}
          autoDeleteSeconds={activeConversation.autoDeleteSeconds}
          payments={
            activeConversation.messages.some((m) => Boolean(m.payment))
              ? activeConversation.messages
                  .filter((m) => Boolean(m.payment))
                  .map((m) => ({
                    id: m.id,
                    dateGroup: m.dateGroup || "Today",
                    type: (m.isOutgoing ? "sent" : "received") as "sent" | "received",
                    amount: m.payment!.amount,
                    token: m.payment!.token,
                    recipient: {
                      name: activeConversation.friend.name,
                      handle: activeConversation.friend.handle,
                      avatar: activeConversation.friend.avatar,
                    },
                    chain: m.payment!.network || (m.payment!.networkMode === "mainnet" ? "Base" : "Arc Testnet"),
                    dateTime: m.timestamp,
                    txHash: m.payment!.txRef || "",
                  }))
              : undefined
          }
          onOpenSendModal={() => {
            setIsContactProfileOpen(false);
            setIsPayOpen(true);
          }}
          onStartCall={() => {
            setIsContactProfileOpen(false);
            if (!callsEnabled) {
              toast.info("Voice calls coming soon");
              return;
            }
            if (activeConversation) setIsCallConfirmOpen(true);
          }}
          onSearchInChat={() => {
            textareaRef.current?.focus();
          }}
          onClearChat={() => {
            setIsContactProfileOpen(false);
            setIsClearChatModalOpen(true);
          }}
          onBlockUser={() => {
            setIsContactProfileOpen(false);
            setIsBlockUserModalOpen(true);
          }}
        />
      )}

      {/* New Encrypted Chat Search Wizard */}
      <NewChatWizard
        isOpen={isNewChatOpen}
        onClose={() => setIsNewChatOpen(false)}
        onStarted={(convId) => setActiveConversationId(convId)}
      />

      {/* In-Chat Real USDC Transfer Wizard */}
      <ChatPayWizard
        isOpen={isPayOpen}
        onClose={() => setIsPayOpen(false)}
        conversation={activeConversation}
      />

      {/* E2EE 6-Digit PIN Setup / Unlock / Change Wizard */}
      {e2eePinWizard}

      {/* Locked Chats Folder PIN Gate (Fazer_Wizard Style) */}
      <DrawerPortal isOpen={isLockGateOpen} onClose={() => { setIsLockGateOpen(false); setPendingUnlockConvId(null); }} zIndex="z-[110]">
        {isLockGateOpen ? (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Unlock Locked Chats"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col transform-gpu"
          >
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />
            <div className="flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40">
              <div className="size-8 shrink-0" />
              <h2 className="text-[17px] font-bold tracking-tight text-foreground">Locked Chats</h2>
              <button
                type="button"
                onClick={() => setIsLockGateOpen(false)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setVerifyingLock(true);
                setLockGateError(null);
                try {
                  if (pendingUnlockConvId) {
                    const res = await updateConversationState(pendingUnlockConvId, { isLocked: false, lockPin: lockGatePin });
                    if (res && !res.ok) {
                      setLockGateError(res.status === 403 ? "Incorrect Chat Lock PIN." : "Couldn't unlock. Try again.");
                      return;
                    }
                    setPendingUnlockConvId(null);
                    setIsLockGateOpen(false);
                    void refreshConversations();
                    return;
                  }
                  const ok = await verifyChatLockPin(lockGatePin);
                  if (!ok) {
                    setLockGateError("Incorrect Chat Lock PIN.");
                    return;
                  }
                  setIsLockedFolderUnlocked(true);
                  setActiveFolder("locked");
                  setIsLockGateOpen(false);
                  // The inbox redacts locked previews until the cookie exists; rehydrate now.
                  void refreshConversations();
                } finally {
                  setVerifyingLock(false);
                }
              }}
              className="p-5 sm:p-6 space-y-4"
            >
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                placeholder="Enter Chat Lock PIN"
                value={lockGatePin}
                onChange={(e) => {
                  setLockGatePin(e.target.value.replace(/\D/g, "").slice(0, 8));
                  setLockGateError(null);
                }}
                autoFocus
                className="w-full h-12 px-4 rounded-2xl bg-muted/40 border border-border text-center text-[18px] fazer-mono tracking-[0.35em] text-foreground outline-none focus:border-foreground/40"
              />
              {lockGateError ? (
                <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                  {lockGateError}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={verifyingLock || lockGatePin.length < 4}
                className="w-full h-12 rounded-full bg-theme-btn text-white font-semibold text-[15px] hover:opacity-95 disabled:opacity-40 cursor-pointer shadow-none! [box-shadow:none]!"
              >
                {verifyingLock ? "Verifying…" : "Unlock Folder"}
              </button>
            </form>
          </motion.div>
        ) : null}
      </DrawerPortal>

      {/* Voice Call Confirmation Wizard (prevents accidental one-tap dialing) */}
      <DrawerPortal
        isOpen={isCallConfirmOpen && Boolean(activeConversation)}
        onClose={() => setIsCallConfirmOpen(false)}
        zIndex="z-[110]"
      >
        {activeConversation ? (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Voice Call"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
          >
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
              <span className="size-8 shrink-0" aria-hidden="true" />
              <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center px-2">
                Voice Call
              </h2>
              <button
                type="button"
                onClick={() => setIsCallConfirmOpen(false)}
                aria-label="Close"
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="flex flex-col items-center text-center px-5 sm:px-6 py-6 gap-2.5">
              <Image
                src={activeConversation.friend.avatar || "/ai-avatars/grok-bot.svg"}
                alt=""
                width={56}
                height={56}
                unoptimized
                referrerPolicy="no-referrer"
                className="size-14 rounded-full object-cover ring-1 ring-border/70"
              />
              <p className="text-[16px] font-bold tracking-tight text-foreground">
                {activeConversation.friend.name}
              </p>
              <p className="text-[13.5px] font-medium text-muted-foreground">
                Call {activeConversation.friend.handle ? `@${activeConversation.friend.handle.replace(/^@+/, "")}` : activeConversation.friend.name}?
              </p>
            </div>

            <WizardFooter hairline className="px-5 sm:px-6 bg-card">
              <div className="grid grid-cols-2 gap-2.5 w-full">
                <button
                  type="button"
                  onClick={() => setIsCallConfirmOpen(false)}
                  className="h-11 rounded-full bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] text-[14px] font-semibold active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const targetId = activeConversation.id;
                    setIsCallConfirmOpen(false);
                    void startCall(targetId);
                  }}
                  className="h-11 rounded-full bg-theme-btn text-white text-[14px] font-semibold inline-flex items-center justify-center gap-2 shadow-none active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
                >
                  <Phone className="size-4 stroke-[2.2]" aria-hidden="true" />
                  <span>Call</span>
                </button>
              </div>
            </WizardFooter>
          </motion.div>
        ) : null}
      </DrawerPortal>

      {/* Mobile More Quick Actions Drawer: Opened by tapping [^] above the chat input */}
      {!inDrawer && (
        <MobileMoreDrawer
          isOpen={isMobileMoreOpen}
          onClose={() => setIsMobileMoreOpen(false)}
        />
      )}
    </div>
  );
}
