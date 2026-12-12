import { callLogText } from "./calls/call-log";
import { mergeChatMessages } from "./message-merge";
import type { ChatConversation, ChatFriend, ChatMessage, ChatPaymentData } from "./types";

/** Call metadata the server stamps onto the system message that logs a call in the thread. */
export interface ApiCallInfo {
  id: string;
  status: "ringing" | "accepted" | "ended" | "declined" | "missed" | "cancelled" | "failed";
  callerId: string;
  calleeId: string;
  durationSec: number | null;
  endReason: string | null;
}

export interface ApiMessageEnvelope {
  id: string;
  conversationId: string;
  senderId: string;
  kind: "text" | "payment" | "system";
  ciphertext: string | null;
  iv: string | null;
  senderKeyVersion: number;
  recipientKeyVersion: number;
  clientId?: string | null;
  replyToId?: string | null;
  isPinned?: boolean;
  isBookmarked?: boolean;
  deliveredAt?: string | null;
  readAt?: string | null;
  editedAt?: string | null;
  deletedAt?: string | null;
  expiresAt?: string | null;
  createdAt: string;
  payment?: ChatPaymentData | null;
  call?: ApiCallInfo | null;
}

export interface ApiConversationRow {
  id: string;
  friend: ChatFriend;
  isPinned: boolean;
  isMuted: boolean;
  isArchived: boolean;
  isLocked: boolean;
  autoDeleteSeconds?: number | null;
  unreadCount: number;
  lastMessageAt: string;
  latestMessage: ApiMessageEnvelope | null;
}

/**
 * Structural guard for `GET /api/chat/conversations`. Not a full validator, it rejects
 * payloads whose shape would silently drop every row (non-array, missing friend/id).
 */
export function parseConversationsResponse(data: unknown): ApiConversationRow[] {
  const rows = (data as { conversations?: unknown } | null)?.conversations;
  if (!Array.isArray(rows)) throw new TypeError("Invalid conversations response");
  for (const row of rows) {
    const r = row as Partial<ApiConversationRow> | null;
    if (!r || typeof r.id !== "string" || !r.friend || typeof r.friend !== "object") {
      throw new TypeError("Invalid conversations response");
    }
  }
  return rows as ApiConversationRow[];
}

export function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true });
}

export function formatInboxTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return formatClock(iso);
  const diffDays = Math.floor((now.getTime() - d.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays <= 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays}d`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function formatDateGroup(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Today";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return "Yesterday";
  }
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function previewTextFor(msg: ChatMessage | null): string {
  if (!msg) return "Start an encrypted chat";
  if (msg.isDeleted) return "Message deleted";
  if (msg.kind === "system") {
    if (msg.call) return callLogText(msg.call, msg.isOutgoing);
    return msg.text || "Security code changed";
  }
  if (msg.payment) return `Sent ${msg.payment.amount} ${msg.payment.token}`;
  if (msg.decryptError) return "Encrypted message";
  return msg.text || "Encrypted message";
}

/**
 * Maps one `GET /api/chat/conversations` row into the inbox's ChatConversation, merging the
 * decrypted latest message with any pending outbox records and the previously cached copy.
 */
export function mapApiConversation(
  row: ApiConversationRow,
  prev: ChatConversation | undefined,
  latestDecrypted: ChatMessage | null,
  pendingMsgs: ChatMessage[],
): ChatConversation {
  const baseMsgs = prev?.messages ?? [];
  const existingClientIds = new Set(baseMsgs.map((m) => m.clientId).filter(Boolean));
  // Merge (never replace): cached messages stay, a newer latestMessage folds in,
  // pending outbox records dedupe by clientId.
  const mergedMsgs = mergeChatMessages(baseMsgs, [
    ...(latestDecrypted ? [latestDecrypted] : []),
    ...pendingMsgs.filter((m) => !m.clientId || !existingClientIds.has(m.clientId)),
  ]);

  const newestMsg = mergedMsgs[mergedMsgs.length - 1] ?? latestDecrypted;
  const lastAtIso =
    newestMsg?.createdAtIso && Date.parse(newestMsg.createdAtIso) > Date.parse(row.lastMessageAt)
      ? newestMsg.createdAtIso
      : row.lastMessageAt;

  return {
    id: row.id,
    friend: {
      ...row.friend,
      isTyping: prev?.friend.isTyping ?? false,
    },
    lastMessage: previewTextFor(newestMsg),
    lastMessageTime: formatInboxTime(lastAtIso),
    lastMessageAtIso: lastAtIso,
    unreadCount: row.unreadCount,
    isPinned: row.isPinned,
    isMuted: row.isMuted,
    isArchived: row.isArchived,
    isLocked: row.isLocked,
    autoDeleteSeconds: row.autoDeleteSeconds ?? null,
    messagesLoaded: prev?.messagesLoaded ?? false,
    // Per-conversation cache survives refreshes: pagination + error state are kept, never reset.
    nextCursor: prev?.nextCursor,
    messagesLoadError: prev?.messagesLoadError,
    messages: mergedMsgs,
  };
}

export type InitialThreadState = "error" | "loading" | "ready";

/** What a thread renders while the first page loads. This must depend on the
 *  first-page flags only, never on `messages.length`, since inbox previews or
 *  seeded system rows can already populate `messages` before page 1 resolves. */
export function initialThreadState(conv: {
  messagesLoaded?: boolean;
  messagesLoadError?: boolean;
}): InitialThreadState {
  if (conv.messagesLoaded) return "ready";
  return conv.messagesLoadError ? "error" : "loading";
}
