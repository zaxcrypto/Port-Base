/**
 * The protocol and pure rules behind the X profile widget: which pages count as profiles, what the
 * public endpoint answers, and how the content script asks the service worker for it. Everything
 * here is dependency-free so both sides (worker and content) and the tests share one source of truth.
 */

/** Client+server cache agreement: an active handle's payload is fresh for two minutes. */
export const X_PROFILE_CACHE_TTL_MS = 120_000;

/** Negative cache: an unlinked handle with nothing pending stays cached for fifteen minutes. */
export const X_PROFILE_EMPTY_CACHE_TTL_MS = 900_000;

/** Bounded worker cache: beyond this many handles the least recently asked entry is evicted. */
export const X_PROFILE_CACHE_MAX_ENTRIES = 500;

/** SPA navigation debounce: rapid profile hops settle for 300ms before the widget fetches. */
export const X_PROFILE_NAV_DEBOUNCE_MS = 300;

/** The content script -> worker message asking for one handle's public profile payload. */
export const X_PROFILE_FETCH_MESSAGE = "fazer/x-profile/fetch" as const;

/** Worker -> X-tab (or X-tab -> worker) message telling the widget/service a payment, claim, or refund just settled and cached payloads must be dropped. */
export const X_PROFILE_INVALIDATE_MESSAGE = "fazer/x-profile/invalidate" as const;

/** The network a widget reads: mainnet (Base) and testnet (Arc + EVM testnets) never mix. */
export type XProfileNetworkMode = "mainnet" | "testnet";

export interface XProfilePendingSender {
  name: string;
  handle: string | null;
  avatar: string | null;
}

/** Zone B shows this many pending rows collapsed, and never more than the max even expanded. */
export const X_PROFILE_DEFAULT_VISIBLE_PENDING = 5;
export const X_PROFILE_MAX_PENDING = 10;

export interface XProfilePendingItem {
  networkMode?: XProfileNetworkMode;
  symbol: string;
  name: string;
  amount: string;
  createdAt: string | null;
  expiresAt: string | null;
  sender: XProfilePendingSender;
}

/** Exactly what GET /api/public/x-profile answers - and all it may ever answer. */
export interface XProfileFetchMessage {
  type: typeof X_PROFILE_FETCH_MESSAGE;
  handle: string;
  xUserId?: string | null;
  networkMode?: XProfileNetworkMode;
  /** Bypasses every cache layer for a post-settlement refresh. */
  force?: boolean;
}

export interface XProfileInvalidateMessage {
  type: typeof X_PROFILE_INVALIDATE_MESSAGE;
  handle?: string | null;
  networkMode?: XProfileNetworkMode | null;
}

export interface XProfilePayload {
  networkMode?: XProfileNetworkMode;
  connected: boolean;
  addresses: { baseMainnet: string | null; arcTestnet: string | null };
  isPrivate: boolean;
  pendingCount: number;
  pendingItems: XProfilePendingItem[];
  /** True when more pending payments exist beyond the listed page. */
  hasMore: boolean;
  /** Exact count under the cap, or "10+" once the cap is exceeded. */
  pendingCountDisplay: string;
}

export interface XProfileFetchResult {
  ok: boolean;
  /** HTTP status from the site (200, 429, 400, 0 on network failure). */
  status: number;
  payload: XProfilePayload | null;
  /** True when the answer came from the worker/session cache instead of the network. */
  cached: boolean;
}

const RESERVED_PROFILE_TABS = new Set(["status"]);

/**
 * The handle a path is a profile page for, strictly: x.com/<handle> and its sub-tabs (Posts,
 * Replies, Highlights, Media, Likes) count; posts (/<handle>/status/...), media lightboxes and every
 * app page do not. App pages are already excluded by handle.ts-style rules repeated here so this
 * module stands alone: /home, /explore, /notifications, /messages, /search, /compose, /settings,
 * /i/* and friends never match.
 */
const X_HANDLE = /^[a-z0-9_]{1,15}$/i;
/** The numeric X user ID grammar - the only identity we ever trust across handle renames. */
export const X_USER_ID = /^\d{1,19}$/;
const X_APP_PAGES = new Set([
  "account", "bookmarks", "communities", "compose", "explore", "grok", "hashtag", "home", "i", "intent",
  "jobs", "lists", "login", "logout", "messages", "notifications", "premium", "privacy", "search",
  "settings", "share", "signup", "topics", "tos",
]);

export function xProfileHandleFromPath(pathname: string): string | null {
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  const first = segments[0] ?? "";
  if (!X_HANDLE.test(first) || X_APP_PAGES.has(first.toLowerCase())) return null;
  const second = (segments[1] ?? "").toLowerCase();
  if (RESERVED_PROFILE_TABS.has(second)) return null;
  return first.toLowerCase();
}

export function isXProfileFetchMessage(message: unknown): message is XProfileFetchMessage {
  if (typeof message !== "object" || message === null) return false;
  const candidate = message as { type?: unknown; handle?: unknown; xUserId?: unknown; networkMode?: unknown };
  if (candidate.type !== X_PROFILE_FETCH_MESSAGE || typeof candidate.handle !== "string" || !X_HANDLE.test(candidate.handle)) return false;
  if (candidate.xUserId !== undefined && candidate.xUserId !== null && (typeof candidate.xUserId !== "string" || !X_USER_ID.test(candidate.xUserId))) return false;
  if (candidate.networkMode !== undefined && candidate.networkMode !== "mainnet" && candidate.networkMode !== "testnet") return false;
  if ((candidate as { force?: unknown }).force !== undefined && typeof (candidate as { force?: unknown }).force !== "boolean") return false;
  return true;
}

export function isXProfileInvalidateMessage(message: unknown): message is XProfileInvalidateMessage {
  if (typeof message !== "object" || message === null) return false;
  const candidate = message as { type?: unknown; handle?: unknown; networkMode?: unknown };
  if (candidate.type !== X_PROFILE_INVALIDATE_MESSAGE) return false;
  if (candidate.handle !== undefined && candidate.handle !== null && typeof candidate.handle !== "string") return false;
  if (candidate.networkMode !== undefined && candidate.networkMode !== null && candidate.networkMode !== "mainnet" && candidate.networkMode !== "testnet") return false;
  return true;
}

const FALLBACK_SENDER: XProfilePendingSender = { name: "Fazer user", handle: null, avatar: null };
const SAFE_AVATAR_PATH = /^\/ai-avatars\/[a-z0-9-]+\.svg$/i;

/** Reads one item's sender card, defaulting to the anonymous "Fazer user" on any malformed value. */
function asXProfilePendingSender(value: unknown): XProfilePendingSender {
  if (typeof value !== "object" || value === null) return FALLBACK_SENDER;
  const s = value as Record<string, unknown>;
  if (typeof s.name !== "string" || !s.name.trim()) return FALLBACK_SENDER;
  const handle = typeof s.handle === "string" && s.handle.trim() ? s.handle.trim().replace(/^@/, "") : null;
  const avatar = typeof s.avatar === "string" && SAFE_AVATAR_PATH.test(s.avatar.trim()) ? s.avatar.trim() : null;
  return { name: s.name.trim(), handle, avatar };
}

/** Reads an unknown value as the endpoint's payload, or null when it doesn't have the exact shape. */
export function asXProfilePayload(value: unknown): XProfilePayload | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.connected !== "boolean") return null;
  if (typeof candidate.isPrivate !== "boolean") return null;
  if (typeof candidate.pendingCount !== "number") return null;
  if (!Array.isArray(candidate.pendingItems)) return null;
  const addresses = candidate.addresses as Record<string, unknown> | undefined;
  if (!addresses || typeof addresses !== "object") return null;
  const addr = (v: unknown) => (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) ? v : null);
  const iso = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  const items: XProfilePendingItem[] = [];
  for (const raw of candidate.pendingItems) {
    if (typeof raw !== "object" || raw === null) return null;
    const item = raw as Record<string, unknown>;
    if (typeof item.symbol !== "string" || typeof item.name !== "string") return null;
    if (typeof item.amount !== "string") return null;
    items.push({
      networkMode: item.networkMode === "testnet" ? "testnet" : "mainnet",
      symbol: item.symbol,
      name: item.name,
      amount: item.amount,
      createdAt: iso(item.createdAt),
      expiresAt: iso(item.expiresAt),
      sender: asXProfilePendingSender(item.sender),
    });
  }
  // Older servers may return a longer list: clamp to the widget cap and flag the overflow.
  const hasMore =
    (typeof candidate.hasMore === "boolean" ? candidate.hasMore : false) || items.length > X_PROFILE_MAX_PENDING;
  const cappedItems = items.slice(0, X_PROFILE_MAX_PENDING);
  const display =
    typeof candidate.pendingCountDisplay === "string" && candidate.pendingCountDisplay.trim()
      ? candidate.pendingCountDisplay.trim()
      : hasMore
        ? `${X_PROFILE_MAX_PENDING}+`
        : String(cappedItems.length);
  return {
    // A payload that predates networkMode still answers for the mode it was asked under;
    // defaulting to mainnet keeps old cached entries honest.
    networkMode: candidate.networkMode === "testnet" ? "testnet" : "mainnet",
    connected: candidate.connected,
    addresses: { baseMainnet: addr(addresses.baseMainnet), arcTestnet: addr(addresses.arcTestnet) },
    isPrivate: candidate.isPrivate,
    pendingCount: Math.min(candidate.pendingCount, X_PROFILE_MAX_PENDING),
    pendingItems: cappedItems,
    hasMore,
    pendingCountDisplay: display,
  };
}
