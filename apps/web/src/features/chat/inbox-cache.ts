import type { ChatConversation, ChatFriend } from "./types";

/**
 * Stale-while-revalidate inbox cache. The Messages sheet must render on frame 1,
 * never wait on the keys bootstrap + conversations round-trip, so the last good
 * inbox is persisted per user and re-seeded before first paint. The network refresh
 * then merges silently in the background.
 *
 * Stored rows carry the same plaintext fields the server already returns (friend
 * profile, timestamps, unread counts) plus the decrypted preview line that the
 * inbox itself displays, no message bodies and nothing the local keystore doesn't
 * already hold on this device. Everything is cleared on Sign Out.
 */

const USER_KEY = "fazer.chat.inbox.user";
const INBOX_PREFIX = "fazer.chat.inbox.v1:";
const MAX_ROWS = 30;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Display fields a cached row needs to paint the inbox, no messages[], no cursors. */
export interface CachedInboxRow {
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
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readChatCacheUserId(): string | null {
  return storage()?.getItem(USER_KEY) ?? null;
}

export function writeChatCacheUserId(userId: string): void {
  try {
    storage()?.setItem(USER_KEY, userId);
  } catch {
    /* quota/deny, cache is a nicety, never fatal */
  }
}

export function readInboxCache(userId: string): CachedInboxRow[] | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(`${INBOX_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: unknown; rows?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.rows)) return null;
    if (typeof parsed.at !== "number" || Date.now() - parsed.at > MAX_AGE_MS) return null;
    return (parsed.rows as CachedInboxRow[]).filter(
      (r) => r && typeof r.id === "string" && r.friend && typeof r.friend === "object",
    );
  } catch {
    return null;
  }
}

export function writeInboxCache(userId: string, conversations: ChatConversation[]): void {
  const store = storage();
  if (!store) return;
  try {
    const rows: CachedInboxRow[] = conversations.slice(0, MAX_ROWS).map((c) => ({
      id: c.id,
      friend: c.friend,
      lastMessage: c.lastMessage,
      lastMessageTime: c.lastMessageTime,
      lastMessageAtIso: c.lastMessageAtIso,
      unreadCount: c.unreadCount,
      isPinned: c.isPinned,
      isMuted: c.isMuted,
      isArchived: c.isArchived,
      isLocked: c.isLocked,
      autoDeleteSeconds: c.autoDeleteSeconds ?? null,
    }));
    store.setItem(`${INBOX_PREFIX}${userId}`, JSON.stringify({ at: Date.now(), rows }));
  } catch {
    /* quota/deny, cache is a nicety, never fatal */
  }
}

/** A cached row reseeds as a real conversation: messages stay empty so the thread loads page 1 fresh. */
export function inboxRowToConversation(row: CachedInboxRow): ChatConversation {
  return {
    ...row,
    messages: [],
    messagesLoaded: false,
  };
}

export function clearChatCaches(): void {
  const store = storage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && (key === USER_KEY || key.startsWith(INBOX_PREFIX))) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    /* ignore */
  }
}
