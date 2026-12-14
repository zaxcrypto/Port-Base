export type ChatAutoDeleteOption = "off" | "24h" | "7d" | "30d" | "90d";

export interface ChatFriend {
  id: string;
  userId?: string;
  name: string;
  handle: string;
  avatar: string;
  isVerified?: boolean;
  isOnline?: boolean;
  isBlocked?: boolean;
  isTyping?: boolean;
  lastSeenAt?: string | null;
  activeKeyVersion?: number | null;
  fingerprint?: string | null;
  publicKeys?: Record<number, JsonWebKey>;
  bio?: string | null;
}

export interface ChatPaymentData {
  amount: string;
  token: string;
  network: string;
  networkMode?: "mainnet" | "testnet";
  status: "completed" | "pending" | "claimed" | "pending_claim" | "refunded";
  txRef: string;
  explorerUrl?: string | null;
  isBlocked?: boolean;
  transferId?: string;
}

export interface ChatCallLog {
  id: string;
  status: "ringing" | "accepted" | "ended" | "declined" | "missed" | "cancelled" | "failed";
  callerId: string;
  calleeId: string;
  durationSec: number | null;
  endReason: string | null;
}

export interface ChatMessageReplyTo {
  id: string;
  senderName: string;
  text: string;
}

export type ChatMessageDeliveryStatus = "sending" | "waiting_peer" | "sent" | "delivered" | "read" | "failed";

export interface ChatMessage {
  id: string;
  clientId?: string;
  senderId: string; // "me" or friend.id
  kind?: "text" | "payment" | "system";
  text?: string;
  timestamp: string;
  createdAtIso?: string;
  dateGroup?: string;
  isOutgoing: boolean;
  status?: ChatMessageDeliveryStatus;
  payment?: ChatPaymentData;
  isEdited?: boolean;
  isPinned?: boolean;
  isBookmarked?: boolean;
  isDeleted?: boolean;
  decryptError?: boolean;
  expiresAt?: string | null;
  replyTo?: ChatMessageReplyTo;
  call?: ChatCallLog;
}

export interface ChatConversation {
  id: string;
  friend: ChatFriend;
  lastMessage: string;
  lastMessageTime: string;
  lastMessageAtIso?: string;
  unreadCount?: number;
  isPinned?: boolean;
  isMuted?: boolean;
  isArchived?: boolean;
  isLocked?: boolean;
  autoDeleteSeconds?: number | null;
  messagesLoaded?: boolean;
  messages: ChatMessage[];
  /** Keyset cursor for the next older page; undefined until the first page loads. */
  nextCursor?: string | null;
  /** True while an older page is being fetched. */
  loadingOlderMessages?: boolean;
  /** First-page fetch failed; thread shows a retry instead of skeletons. */
  messagesLoadError?: boolean;
}

export interface ChatSettingsState {
  chatNotifications: boolean;
  callNotifications: boolean;
  paymentNotifications: boolean;
  receiveAudioCalls: boolean;
  allowedCallersOnly: boolean;
  allowedCallerHandles: string[];
  showOnlineStatus: boolean;
  sendReadReceipts: boolean;
  autoDeleteTime: ChatAutoDeleteOption;
  newChatsFrom: "everyone" | "nobody";
  hasLockPin: boolean;
}

export interface BlockedAccountItem {
  id: string;
  /** Null for private accounts: only the handle is exposed, exactly what unblocking needs. */
  name: string | null;
  handle: string;
  avatar?: string | null;
  blockedAt?: string;
}

export type ChatE2eeStatus = "idle" | "loading" | "unauthenticated" | "needs_setup" | "needs_unlock" | "ready";
