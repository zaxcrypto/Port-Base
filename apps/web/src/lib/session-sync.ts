/**
 * Real-time cross-tab session/App Lock synchronization for every open fazer.pro tab.
 *
 * Transport is redundant on purpose: a `BroadcastChannel` message is near-instant but is
 * unavailable in a few embedded WebViews, while `storage` events fire in every browser but
 * only in *other* tabs. State-changing events are always announcements, never authority:
 * an unlock notice only asks the receiving tab to re-verify its server-signed lease; it
 * never unlocks sensitive content by itself.
 */
export const SESSION_SYNC_CHANNEL = "fazer:session-sync";
export const SESSION_SYNC_EVENT = "fazer:session-sync-message";
/** localStorage ping key used so tabs without BroadcastChannel still get a storage event. */
export const SESSION_SYNC_PING_KEY = "fazer:session_sync_ping";

export type SessionSyncMessage =
  | { type: "app-lock"; locked: boolean; lastActiveAt: number; updatedAt: number; userId?: string | null }
  | { type: "signed-out" }
  | { type: "session-refresh" };

export function parseSessionSyncMessage(raw: unknown): SessionSyncMessage | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null) return null;
  const msg = value as Record<string, unknown>;
  if (msg.type === "signed-out" || msg.type === "session-refresh") {
    return { type: msg.type };
  }
  if (
    msg.type === "app-lock" &&
    typeof msg.locked === "boolean" &&
    typeof msg.lastActiveAt === "number" &&
    Number.isFinite(msg.lastActiveAt) &&
    typeof msg.updatedAt === "number" &&
    Number.isFinite(msg.updatedAt)
  ) {
    return {
      type: "app-lock",
      locked: msg.locked,
      lastActiveAt: msg.lastActiveAt,
      updatedAt: msg.updatedAt,
      ...(typeof msg.userId === "string" && msg.userId.length > 0 ? { userId: msg.userId } : {}),
    };
  }
  return null;
}

type Listener = (message: SessionSyncMessage) => void;

/**
 * Broadcasts a session state change to every other open fazer.pro tab through BOTH
 * `BroadcastChannel("fazer:session-sync")` and a localStorage ping (storage event fallback).
 * Same-tab listeners never fire from either transport, so callers must apply their own
 * local state change themselves.
 */
export function postSessionSync(message: SessionSyncMessage): void {
  if (typeof window === "undefined") return;
  try {
    const channel = new BroadcastChannel(SESSION_SYNC_CHANNEL);
    channel.postMessage(message);
    channel.close();
  } catch {
    // BroadcastChannel is unavailable in some embedded contexts.
  }
  try {
    // The payload rides along so storage-only listeners need no second read; the random
    // suffix makes repeated identical messages still fire a storage event.
    window.localStorage.setItem(
      SESSION_SYNC_PING_KEY,
      JSON.stringify({ ...message, nonce: `${Date.now()}:${Math.random().toString(36).slice(2, 10)}` }),
    );
  } catch {
    // Storage is best-effort in sandboxed WebViews.
  }
}

/**
 * Subscribes this tab to session sync messages from other tabs, listening on BOTH the
 * BroadcastChannel and storage events. Returns the unsubscribe function.
 */
export function subscribeSessionSync(listener: Listener): () => void {
  if (typeof window === "undefined") return () => {};
  let channel: BroadcastChannel | null = null;
  const onStorage = (event: StorageEvent) => {
    if (event.key !== SESSION_SYNC_PING_KEY || !event.newValue) return;
    const parsed = parseSessionSyncMessage(event.newValue);
    if (parsed) listener(parsed);
  };
  window.addEventListener("storage", onStorage);
  try {
    channel = new BroadcastChannel(SESSION_SYNC_CHANNEL);
    channel.onmessage = (event) => {
      const parsed = parseSessionSyncMessage(event.data);
      if (parsed) listener(parsed);
    };
  } catch {
    channel = null;
  }
  return () => {
    window.removeEventListener("storage", onStorage);
    channel?.close();
  };
}
