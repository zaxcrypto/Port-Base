"use client";

export const LIVE_NOTIFICATION_SEEN_KEY = "fazer.notifications.seenIds.v1" as const;
export const MAX_LIVE_NOTIFICATION_SEEN_IDS = 500;
export const LIVE_NOTIFICATION_FRESH_MS = 90_000;
export const LIVE_INCOMING_CALL_FRESH_MS = 45_000;

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Reads the bounded per-browser live-notification ledger. malformed data is treated as empty. */
export function readLiveNotificationSeenIds(store: Storage | null = storage()): string[] {
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(LIVE_NOTIFICATION_SEEN_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && id.length > 0).slice(-MAX_LIVE_NOTIFICATION_SEEN_IDS);
  } catch {
    return [];
  }
}

export function writeLiveNotificationSeenIds(ids: readonly string[], store: Storage | null = storage()): void {
  if (!store) return;
  try {
    store.setItem(LIVE_NOTIFICATION_SEEN_KEY, JSON.stringify(ids.slice(-MAX_LIVE_NOTIFICATION_SEEN_IDS)));
  } catch {
    // Partitioned or full storage must never break notifications.
  }
}

/**
 * Live alerts are occurrence-scoped. Chat burst notifications intentionally reuse one database row
 * while refreshing createdAt for each new message; that refreshed occurrence must alert once, while
 * replaying the same id plus createdAt after reload must not.
 */
export function liveNotificationOccurrenceKey(id: string, createdAt?: string): string {
  return createdAt ? `${id}:${createdAt}` : id;
}

/** Adds occurrence keys in first-seen order, deduplicated and bounded to the latest 500. */
export function rememberLiveNotificationKeys(keys: readonly string[], store: Storage | null = storage()): string[] {
  const merged: string[] = [];
  const present = new Set<string>();
  for (const key of [...readLiveNotificationSeenIds(store), ...keys]) {
    if (!key || present.has(key)) continue;
    present.add(key);
    merged.push(key);
  }
  const bounded = merged.slice(-MAX_LIVE_NOTIFICATION_SEEN_IDS);
  writeLiveNotificationSeenIds(bounded, store);
  return bounded;
}

export function hasLiveNotificationKey(key: string, store: Storage | null = storage()): boolean {
  return readLiveNotificationSeenIds(store).includes(key);
}

/** True only while a row is young enough for a live toast/banner/push-style wake. */
export function isLiveNotificationFresh(args: {
  createdAt?: string;
  category?: string;
  nowMs?: number;
}): boolean {
  if (!args.createdAt) return true;
  const createdAtMs = Date.parse(args.createdAt);
  if (!Number.isFinite(createdAtMs)) return false;
  const nowMs = args.nowMs ?? Date.now();
  const freshnessMs = args.category === "call" ? LIVE_INCOMING_CALL_FRESH_MS : LIVE_NOTIFICATION_FRESH_MS;
  return nowMs - createdAtMs <= freshnessMs;
}

/**
 * Seeds an occurrence exactly once and returns whether this is its first live emission.
 * The occurrence key remains in localStorage even when the row is stale, so a later reconnect or
 * page reload can never replay it as a fresh live alert.
 */
export function claimLiveNotificationEmission(args: {
  id?: string;
  createdAt?: string;
  category?: string;
  nowMs?: number;
  store?: Storage | null;
}): boolean {
  const store = args.store === undefined ? storage() : args.store;
  const occurrenceKey = args.id ? liveNotificationOccurrenceKey(args.id, args.createdAt) : null;
  if (!isLiveNotificationFresh(args)) {
    if (occurrenceKey) rememberLiveNotificationKeys([occurrenceKey], store);
    return false;
  }
  if (!occurrenceKey) return true;
  if (hasLiveNotificationKey(occurrenceKey, store)) return false;
  rememberLiveNotificationKeys([occurrenceKey], store);
  return true;
}

export const DEPOSIT_WATERMARK_KEY = "fazer.deposit.watermarks.v1" as const;

type DepositWatermarkEntry = {
  lastBalance: number;
  lastNotifiedKey: string | null;
  updatedAt: number;
};

type DepositWatermarkMap = Record<string, DepositWatermarkEntry>;

function depositWatermarkKey(userId: string, mode: string, chainId: string): string {
  return `${userId}:${mode}:${chainId}`;
}

function readDepositWatermarks(store: Storage | null = storage()): DepositWatermarkMap {
  if (!store) return {};
  try {
    const raw = JSON.parse(store.getItem(DEPOSIT_WATERMARK_KEY) ?? "{}") as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return raw as DepositWatermarkMap;
  } catch {
    return {};
  }
}

function writeDepositWatermarks(map: DepositWatermarkMap, store: Storage | null = storage()): void {
  if (!store) return;
  try {
    store.setItem(DEPOSIT_WATERMARK_KEY, JSON.stringify(map));
  } catch {
    // Best-effort persistence.
  }
}

export function clearDepositWatermarks(store: Storage | null = storage()): void {
  if (!store) return;
  try {
    store.removeItem(DEPOSIT_WATERMARK_KEY);
  } catch {
    // Best-effort cleanup.
  }
}

/**
 * Records a confirmed observed balance per (userId, mode, chainId) without triggering a toast.
 * - Advances the watermark when balance increases on initial hydration so stale snapshots never replay.
 * - Lowers the watermark on real non-zero outgoing spends (never on transient 0 RPC blips) so
 *   subsequent genuinely new deposits still notify.
 */
export function recordObservedBalanceWatermark(args: {
  userId: string | null;
  mode: string;
  chainId: string;
  balance: number;
  store?: Storage | null;
}): void {
  if (!args.userId || !Number.isFinite(args.balance) || args.balance < 0) return;
  const store = args.store === undefined ? storage() : args.store;
  const map = readDepositWatermarks(store);
  const key = depositWatermarkKey(args.userId, args.mode, args.chainId);
  const existing = map[key];
  if (!existing) {
    map[key] = { lastBalance: args.balance, lastNotifiedKey: null, updatedAt: Date.now() };
    writeDepositWatermarks(map, store);
    return;
  }
  // Never let a transient 0 RPC blip erase a previously seen positive balance watermark.
  if (args.balance === 0 && existing.lastBalance > 0) return;
  if (Math.abs(args.balance - existing.lastBalance) > 0.000001) {
    map[key] = {
      lastBalance: args.balance,
      lastNotifiedKey: existing.lastNotifiedKey,
      updatedAt: Date.now(),
    };
    writeDepositWatermarks(map, store);
  }
}

/**
 * Decides whether a balance increase is a genuinely new, unacknowledged incoming deposit.
 * Persists the monotonic watermark immediately so closing & reopening Fazer (or a transient
 * RPC 0 -> N blip) can never replay an already-seen "+X USDC received" banner.
 */
export function claimDepositToastEmission(args: {
  userId: string | null;
  mode: string;
  chainId: string;
  prevBalance: number | null;
  nextBalance: number;
  store?: Storage | null;
}): { emit: boolean; diff: string } {
  if (
    args.prevBalance === null ||
    !Number.isFinite(args.prevBalance) ||
    !Number.isFinite(args.nextBalance) ||
    args.nextBalance <= args.prevBalance + 0.000001
  ) {
    return { emit: false, diff: "0.00" };
  }
  const diff = (args.nextBalance - args.prevBalance).toFixed(2);
  if (Number(diff) <= 0) return { emit: false, diff };
  if (!args.userId) return { emit: false, diff };

  const store = args.store === undefined ? storage() : args.store;
  const map = readDepositWatermarks(store);
  const key = depositWatermarkKey(args.userId, args.mode, args.chainId);
  const existing = map[key];
  const notifiedKey = `${args.chainId}:${args.nextBalance.toFixed(2)}:${diff}`;

  if (existing) {
    if (args.nextBalance <= existing.lastBalance + 0.000001) {
      return { emit: false, diff };
    }
    if (existing.lastNotifiedKey === notifiedKey) {
      return { emit: false, diff };
    }
  }

  map[key] = {
    lastBalance: args.nextBalance,
    lastNotifiedKey: notifiedKey,
    updatedAt: Date.now(),
  };
  writeDepositWatermarks(map, store);
  return { emit: true, diff };
}
