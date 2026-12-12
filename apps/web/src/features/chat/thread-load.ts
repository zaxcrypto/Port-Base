import type { EncryptedPendingOutboxRecord } from "@/lib/chat-keystore";
import type { ApiMessageEnvelope } from "./conversation-map";
import type { ChatConversation, ChatFriend, ChatMessage } from "./types";

export const MESSAGE_PAGE_LIMIT = 20;
/** A hung fetch (Telegram WebView stalls, flaky cells) must end as a load error, not a skeleton. */
export const MESSAGE_LOAD_TIMEOUT_MS = 8_000;
/**
 * Upper bound for the WHOLE first-page pipeline (fetch + outbox read + decryption), slightly
 * above the fetch timeout. Decryption and IndexedDB reads carry no own timeout, so without
 * this a single stalled await would pin the dedupe slot forever and even Retry could not
 * re-enter, that was the infinite-skeleton deadlock.
 */
export const MESSAGE_PIPELINE_TIMEOUT_MS = 12_000;
/**
 * View-level watchdog: a thread sitting in the loading state longer than this escalates to
 * the retryable error UI even when the load never got a chance to start (e.g. auth bootstrap
 * still recovering), so no code path can ever render skeletons indefinitely.
 */
export const THREAD_LOAD_WATCHDOG_MS = 10_000;

export interface MessagePage {
  messages: ApiMessageEnvelope[];
  nextCursor: string | null;
}

/**
 * GETs one keyset page of encrypted envelopes. Throws on ANY failure, a timed-out
 * fetch, a non-OK status, or a body that isn't `{ messages: [] }`, so callers can
 * funnel every failure into `messagesLoadError` instead of hanging the thread.
 */
export async function fetchMessagePage(
  conversationId: string,
  opts: {
    limit?: number;
    before?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<MessagePage> {
  const { limit = MESSAGE_PAGE_LIMIT, before, timeoutMs = MESSAGE_LOAD_TIMEOUT_MS } = opts;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const params = new URLSearchParams({ limit: String(limit) });
  if (before) params.set("before", before);
  const res = await fetchImpl(`/api/chat/conversations/${conversationId}/messages?${params.toString()}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Message page request failed (${res.status})`);
  const data = (await res.json()) as Partial<MessagePage> | null;
  if (!data || !Array.isArray(data.messages)) throw new Error("Invalid messages response");
  return {
    messages: data.messages,
    nextCursor: typeof data.nextCursor === "string" ? data.nextCursor : null,
  };
}

export interface FirstPageDeps {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  loadPending: (userId: string, conversationId: string) => Promise<EncryptedPendingOutboxRecord[]>;
  decryptEnvelope: (env: ApiMessageEnvelope, friend: ChatFriend) => Promise<ChatMessage>;
  decryptPending: (records: EncryptedPendingOutboxRecord[]) => Promise<ChatMessage[]>;
  dropPending?: (clientId: string) => Promise<unknown>;
}

/**
 * The whole first-page pipeline: newest envelopes plus still-unsent local outbox records,
 * decrypted and ready to merge into the thread. Any throw (network, parse, decrypt, IDB)
 * bubbles up so the caller can mark the thread errored, a skeleton must never be the
 * terminal state of a failed load.
 */
export async function loadFirstMessagePage(args: {
  conversationId: string;
  userId: string;
  friend: ChatFriend;
  deps: FirstPageDeps;
}): Promise<{ decrypted: ChatMessage[]; pendingMsgs: ChatMessage[]; nextCursor: string | null }> {
  const { conversationId, userId, friend, deps } = args;
  const [page, pendingRaw] = await Promise.all([
    fetchMessagePage(conversationId, {
      limit: MESSAGE_PAGE_LIMIT,
      timeoutMs: deps.timeoutMs,
      fetchImpl: deps.fetchImpl,
    }),
    deps.loadPending(userId, conversationId).catch(() => []),
  ]);
  const decrypted = await Promise.all(page.messages.map((m) => deps.decryptEnvelope(m, friend)));

  const serverClientIds = new Set(decrypted.map((m) => m.clientId).filter(Boolean));
  const remainingPending: EncryptedPendingOutboxRecord[] = [];
  for (const rec of pendingRaw) {
    if (serverClientIds.has(rec.clientId)) {
      void deps.dropPending?.(rec.clientId).catch(() => {});
    } else {
      remainingPending.push(rec);
    }
  }
  const pendingMsgs = await deps.decryptPending(remainingPending);
  return { decrypted, pendingMsgs, nextCursor: page.nextCursor };
}

/**
 * Gate for the "kick the first page once auth + the inbox row arrive" effect: true only when
 * the active conversation exists locally and has neither loaded nor errored. A thread can be
 * opened before auth resolves or before the list lands (deep links, notification taps,
 * Telegram Mini App sign-in); when that happens `loadMessages` bails and this flag is what
 * re-fires it. `messagesLoadError` is excluded on purpose, the inline Retry owns retries.
 */
export function shouldRetryFirstPageLoad(
  conversations: Pick<ChatConversation, "id" | "messagesLoaded" | "messagesLoadError">[],
  activeConversationId: string | null,
  userId: string | null,
): boolean {
  if (!userId || !activeConversationId || activeConversationId.startsWith("opening-")) return false;
  const conv = conversations.find((c) => c.id === activeConversationId);
  return Boolean(conv && !conv.messagesLoaded && !conv.messagesLoadError);
}

/**
 * Runs `factory` at most once per key at a time: concurrent callers share the same
 * promise, and the slot frees when it settles so the next call starts a fresh run.
 */
export function dedupeKeyed<K>(map: Map<K, Promise<void>>, key: K, factory: () => Promise<void>): Promise<void> {
  const existing = map.get(key);
  if (existing) return existing;
  const work = factory();
  map.set(key, work);
  const cleanup = () => {
    if (map.get(key) === work) map.delete(key);
  };
  // .then(onOk, onErr), not .finally, so a rejecting work can't leak an unhandled rejection.
  void work.then(cleanup, cleanup);
  return work;
}

/** Sets/clears a thread's first-page error flag without touching any other conversation. */
export function withThreadLoadError(
  conversations: ChatConversation[],
  conversationId: string,
  hasError: boolean,
): ChatConversation[] {
  return conversations.map((c) => (c.id === conversationId ? { ...c, messagesLoadError: hasError } : c));
}

/**
 * Races `work` against a hard deadline. The losing work keeps running in the background (its
 * writes are idempotent merges), but the caller always settles, so dedupe slots free up and
 * the error state can render instead of a permanent skeleton.
 */
export function withTimeout<T>(work: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/**
 * Watchdog predicate for the thread view: true once a thread has been in the loading state
 * for longer than the watchdog window. `loadingSinceMs` is when the current loading stretch
 * started (null when not loading). Pure so both thread surfaces share the exact same rule.
 */
export function threadLoadingTimedOut(loadingSinceMs: number | null, nowMs: number): boolean {
  return loadingSinceMs !== null && nowMs - loadingSinceMs >= THREAD_LOAD_WATCHDOG_MS;
}
