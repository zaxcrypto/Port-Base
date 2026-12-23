"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { getActiveUserId, onActiveUserChange } from "@/lib/active-user";
import { scopedUserKey } from "@/lib/user-scoped-key";
import { isAuthLatched } from "@/lib/auth-latch";
import { isNotificationsListInflight } from "@/lib/notifications-inflight";
import type { z } from "zod";
import { walletResponse } from "@/lib/api/contract";
import { acceptApiDataFresh, invalidateApiCache, useApi } from "@/lib/api/use-api";
import { dedupedJson, shouldRunFallbackPoll } from "@/lib/api/shared-fetch";
import {
  APP_LOCK_EVENT,
  APP_LOCK_EXTERNAL_EVENT,
  isSharedAppLockBlocked,
  parseSharedAppLockState,
  readSharedAppLockState,
} from "@/lib/app-lock-state";
import {
  claimDepositToastEmission,
  claimLiveNotificationEmission,
  clearDepositWatermarks,
  recordObservedBalanceWatermark,
} from "@/lib/live-notification-ledger";
import { extensionFetch, isExtensionFrameContext, notifyExtensionBalanceUpdated } from "@/lib/extension-bridge";
import { subscribeSessionSync } from "@/lib/session-sync";
import { createVisibilitySseController } from "@/lib/sse-visibility";
import { createTabLeader, type TabLeader } from "@/lib/tab-leader";
import { isLandingDemoPath } from "@/features/landing-demo/paths";
import { useShellBootstrap } from "@/lib/shell-bootstrap-context";
import { useTelegramWebApp } from "@/lib/telegram-context";
import { networkModeHeaders, readNetworkMode, subscribeNetworkMode, useNetworkMode } from "@/lib/network-mode-client";
import { isCircleBlockchainAllowed, type NetworkMode } from "@/lib/network-mode";
import { TOKENIZED_STOCKS_CHANGED_EVENT } from "@/lib/tokenized-stocks";
import { primaryChainIdForMode } from "@/lib/chain";
import { cctpChainsForMode, type CctpChainId } from "@/lib/cctp-chains";
import {
  hasPendingWalletAutoRetry,
  isTransientWalletFailure,
  sanitizeMultichainForMode,
  walletAutoRetryDelay,
} from "@/lib/wallet-display-state";
import {
  attachWalletSnapshotLockGuard,
  readWalletDisplaySnapshot,
  writeWalletDisplaySnapshot,
  type WalletDisplaySnapshot,
} from "@/lib/wallet-display-snapshot";

type WalletData = z.infer<typeof walletResponse>;
export type MultiChainBalances = Record<string, { usdc: number; gas: number }>;

/**
 * Per-chain balance updates can arrive incomplete (the API omits a chain whose RPC failed).
 * Merging over the last snapshot keeps the last-known value for missing chains so one flaky
 * testnet RPC never zeroes out healthy balances on screen.
 */
export function mergeMultiChainBalances(
  prev: MultiChainBalances | null | undefined,
  next: MultiChainBalances,
): MultiChainBalances {
  return { ...(prev ?? {}), ...next };
}

/**
 * Display-baseline seed for cold loads: the persisted last-known multichain map fills chains
 * memory does not have, never overwrites a chain memory already carries (live data wins
 * per-chain), and returns null when the seed adds nothing so callers never clobber state.
 */
export function seedMultichainFromPersisted(
  memory: MultiChainBalances | null | undefined,
  persisted: MultiChainBalances | null | undefined,
): MultiChainBalances | null {
  if (!persisted || Object.keys(persisted).length === 0) return null;
  const mem = memory ?? {};
  const merged = { ...persisted, ...mem };
  if (Object.keys(merged).length <= Object.keys(mem).length) return null;
  return merged;
}

/** Client-side bounds for wallet sync fetches so a stalled endpoint can never wedge the UI. */
export const WALLET_FETCH_TIMEOUT_MS = 12_000;
/** Hard settle bound for multi-chain rows: past this the "Syncing balance..." state must end. */
export const MULTICHAIN_SETTLE_TIMEOUT_MS = 8_000;
export const WALLET_REFRESH_TIMEOUT_MS = 20_000;
const NOTIFICATIONS_FETCH_TIMEOUT_MS = 10_000;

const CHAIN_DISPLAY_NAME: Record<string, string> = {
  arc: "Arc Testnet",
  base: "Base Sepolia",
  arbitrum: "Arbitrum Sepolia",
  optimism: "OP Sepolia",
  avalanche: "Avalanche Fuji",
  polygon: "Polygon Amoy",
  unichain: "Unichain Sepolia",
  monad: "Monad Testnet",
  solana: "Solana Devnet",
};

let depositToastSuppressedUntilMs = 0;

/**
 * Suppresses the client-side "+X USDC received" balance-delta toast briefly right around
 * in-app inflows (vault borrow, vault withdraw) while still advancing the observed watermark.
 */
export function suppressNextDepositToast(durationMs = 15_000): void {
  const until = Date.now() + Math.max(0, durationMs);
  if (until > depositToastSuppressedUntilMs) depositToastSuppressedUntilMs = until;
}

export type NotificationStreamPayload = {
  unreadCount: number;
  notificationId?: string;
  createdAt?: string;
  category?: string;
  cleared?: boolean;
  /** The network this unread count belongs to; cross-mode payloads are ignored downstream. */
  networkMode?: NetworkMode;
};

/**
 * Freshness extractor for the wallet high-water guard: the server's `balanceReadAt` ordering
 * timestamp, or null (always accept) when an older server build omits it.
 */
export function walletFreshnessOf(data: WalletData): number | null {
  return typeof data.wallet?.balanceReadAt === "number" ? data.wallet.balanceReadAt : null;
}

/** Rejects any wallet payload whose declared mode or blockchain belongs to the other network. */
export function isWalletPayloadForMode(data: WalletData, mode: NetworkMode): boolean {
  if (data.networkMode && data.networkMode !== mode) return false;
  if (data.wallet?.networkMode && data.wallet.networkMode !== mode) return false;
  if (data.wallet?.blockchain && !isCircleBlockchainAllowed(mode, data.wallet.blockchain)) return false;
  return true;
}

// --- Persisted last-known-good display snapshot -------------------------------------------
// Written only when fresh accepted data arrives, read only when live data is absent, so a
// transient failure or cold start renders the real last balance with a syncing pill instead
// of a panicking $0.00. Logout wipes it via clearAllUserClientState; App Lock wipes it on
// engagement via the guard in wallet-display-snapshot.

const persistedSnapshotMemo = new Map<string, WalletDisplaySnapshot | null>();
const EMPTY_MULTICHAIN_BALANCES: MultiChainBalances = {};

const WALLET_SNAPSHOT_EVENT = "fazer:wallet-display-snapshot";

export function subscribePersistedWalletSnapshots(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && !event.key.includes("wallet-display")) return;
    listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(WALLET_SNAPSHOT_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(WALLET_SNAPSHOT_EVENT, listener);
  };
}

function notifyPersistedWalletSnapshot(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(WALLET_SNAPSHOT_EVENT));
}
let lastLiveArcBalance: string | null = null;
let lastLiveWalletAddress: string | null = null;

export function getPersistedWalletSnapshot(userId: string | null, mode: NetworkMode): WalletDisplaySnapshot | null {
  if (!userId) return null;
  const memoKey = `${userId}:${mode}`;
  if (!persistedSnapshotMemo.has(memoKey)) {
    persistedSnapshotMemo.set(memoKey, readWalletDisplaySnapshot(userId, mode));
  }
  return persistedSnapshotMemo.get(memoKey) ?? null;
}

function multichainShallowEqual(a: MultiChainBalances | null | undefined, b: MultiChainBalances): boolean {
  if (a === b) return true;
  if (!a) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of bKeys) {
    const av = a[k];
    const bv = b[k];
    if (!av || !bv || av.usdc !== bv.usdc || av.gas !== bv.gas) return false;
  }
  return true;
}

function persistDisplaySnapshot(userId: string | null, mode: NetworkMode): void {
  if (!userId || !lastLiveArcBalance || !lastLiveWalletAddress) return;
  const memoKey = `${userId}:${mode}`;
  const previous = persistedSnapshotMemo.get(memoKey);
  // A write before the first multichain payload of the session must not flatten the chain map
  // back to empty: the persisted rows are what cold loads hydrate from, so the last-known
  // chains carry forward until live data replaces them. Only same-mode memory is eligible,
  // and mainnet never retains stale keys from a previous snapshot.
  const memoryChains =
    lastMultiChainMode === mode && lastMultiChainSnapshot
      ? sanitizeMultichainForMode(mode, lastMultiChainSnapshot)
      : null;
  const previousChains = sanitizeMultichainForMode(mode, previous?.multichain);
  const multichain =
    memoryChains && Object.keys(memoryChains).length > 0
      ? memoryChains
      : (mode === "mainnet" ? (memoryChains ?? EMPTY_MULTICHAIN_BALANCES) : (Object.keys(previousChains).length > 0 ? previousChains : EMPTY_MULTICHAIN_BALANCES));
  const snapshot = {
    balance: lastLiveArcBalance,
    multichain,
    walletAddress: lastLiveWalletAddress,
  };
  if (
    previous?.balance === snapshot.balance &&
    previous.walletAddress === snapshot.walletAddress &&
    multichainShallowEqual(previous.multichain, snapshot.multichain)
  ) {
    return;
  }
  writeWalletDisplaySnapshot(userId, mode, snapshot);
  persistedSnapshotMemo.set(memoKey, { ...snapshot, userId, savedAt: Date.now() });
  notifyPersistedWalletSnapshot();
}

// --- Bounded silent auto-retry for transient wallet load failures ---------------------------
// Zero idle polling: at most two silent retries (1.5s then 3.5s), then the manual Retry
// control takes over. The ladder re-arms only on success, explicit user reload, `online`,
// or a visible tab - never on a timer loop.

let walletRetryTimer: ReturnType<typeof setTimeout> | null = null;
let walletRetryAttempt = 0;
const walletRetryListeners = new Set<() => void>();

function notifyWalletRetryListeners(): void {
  for (const listener of walletRetryListeners) listener();
}

function subscribeWalletRetryAttempt(listener: () => void): () => void {
  walletRetryListeners.add(listener);
  return () => {
    walletRetryListeners.delete(listener);
  };
}

function getWalletRetryAttemptSnapshot(): number {
  return walletRetryAttempt;
}

export function resetWalletAutoRetryForTests(): void {
  walletRetryAttempt = 0;
  if (walletRetryTimer) clearTimeout(walletRetryTimer);
  walletRetryTimer = null;
  notifyWalletRetryListeners();
}

function rearmWalletAutoRetry(): void {
  walletRetryAttempt = 0;
  if (walletRetryTimer) {
    clearTimeout(walletRetryTimer);
    walletRetryTimer = null;
  }
  notifyWalletRetryListeners();
}

function scheduleWalletAutoRetry(reload: () => void, status: number): boolean {
  if (isAuthLatched()) return false;
  if (!isTransientWalletFailure(status)) return false;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
  if (appLockBlocksLiveReads()) return false;
  if (walletRetryTimer) return true; // one silent retry already pending (shared across hook instances)
  const delay = walletAutoRetryDelay(walletRetryAttempt);
  if (delay === null) return false;
  walletRetryTimer = setTimeout(() => {
    walletRetryTimer = null;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (appLockBlocksLiveReads()) return;
    walletRetryAttempt += 1;
    notifyWalletRetryListeners();
    reload();
  }, delay);
  return true;
}

type StreamSubscriber = {
  onBalance: (data: WalletData) => void;
  onMultiChain: (balances: MultiChainBalances) => void;
  onNotification?: (payload: NotificationStreamPayload) => void;
  onVisible: () => void;
};

/**
 * Shared per-tab SSE connection manager so multiple components calling `useLiveWallet()`
 * share one `/api/wallet/stream` connection, and hidden background tabs close it cleanly.
 */
const subscribers = new Set<StreamSubscriber>();
const notificationListeners = new Set<(payload: NotificationStreamPayload) => void>();
let sharedSource: EventSource | null = null;
let sharedStreamMode: NetworkMode | null = null;
let streamOpen = false;
let lastMultiChainSnapshot: MultiChainBalances | null = null;
let lastMultiChainMode: NetworkMode | null = null;
let lastMultiChainUserId: string | null = null;
// The unread snapshot is mode-scoped: a mainnet count must never bleed into the testnet bell.
let lastUnreadNotificationsSnapshot: Record<NetworkMode, number | null> = { mainnet: null, testnet: null };

/** Fallback REST poll cadence, only used while the SSE stream is down. */
const FALLBACK_POLL_MS = 75_000;
const FALLBACK_POLL_MAX_BACKOFF_MS = 600_000;
/** Bumped whenever the network mode or account resets, so a throttled visible-reload never swallows a context switch. */
let visibleReloadEpoch = 0;
const VISIBLE_RELOAD_MIN_GAP_MS = 3_000;
/**
 * Inside a cookie-blocked extension frame a failed live read (a dead session's 401, an unreachable
 * RPC) must not be re-fanned by every visibility/unlock burst: the next burst-triggered read waits
 * out this cooldown. Context switches (mode/account/lock) clear it below.
 */
const FRAME_READ_FAILURE_COOLDOWN_MS = 30_000;
let frameReadBlockedUntil = 0;
/** Set when the wallet stream failed before ever opening inside an extension frame (cookies blocked). */
let frameStreamUnavailable = false;

function frameReadCoolingDown(): boolean {
  return frameReadBlockedUntil > Date.now();
}

function noteFrameReadFailure(): void {
  if (isExtensionFrameContext()) frameReadBlockedUntil = Date.now() + FRAME_READ_FAILURE_COOLDOWN_MS;
}
/**
 * The unread-count probe and the open notifications drawer's page fetch answer the same
 * question; when the drawer is mid-fetch its response already refreshes the shared count, so the
 * probe skips that cycle instead of firing a second request in the same millisecond.
 */
async function fetchUnreadProbe(): Promise<{ unreadCount?: number } | null> {
  if (isAuthLatched()) return null;
  if (isNotificationsListInflight()) return null;
  return dedupedJson<{ unreadCount?: number }>("/api/notifications?limit=1", {
    timeoutMs: NOTIFICATIONS_FETCH_TIMEOUT_MS,
  });
}

/**
 * The stream's first balance event on (re)connect IS the wallet snapshot, so a stream that is
 * open or still connecting must suppress a parallel `GET /api/wallet` - one in-flight owner.
 */
function streamCarriesSnapshot(): boolean {
  return sharedSource !== null;
}

/**
 * Wallet resolution tracking for the branded mode-transition overlay: marked whenever the live
 * wallet read for the active mode settles on screen (data or a terminal failure - either way the
 * loading window is over), so the overlay dismisses the moment the switched mode renders instead
 * of guessing at fixed timers. Purely observational: no fetch, stream, or timer rides on it.
 */
type WalletResolution = { mode: NetworkMode; at: number } | null;
let walletResolution: WalletResolution = null;
const walletResolutionListeners = new Set<() => void>();

export function getWalletResolutionSnapshot(): WalletResolution {
  return walletResolution;
}

export function subscribeWalletResolution(listener: () => void): () => void {
  walletResolutionListeners.add(listener);
  return () => {
    walletResolutionListeners.delete(listener);
  };
}

function markWalletResolved(mode: NetworkMode): void {
  walletResolution = { mode, at: Date.now() };
  for (const listener of walletResolutionListeners) listener();
}

let streamRetryAttempt = 0;
let streamRetryTimer: ReturnType<typeof setTimeout> | null = null;
/** Last moment a verified wallet snapshot landed (SSE balance event or REST read). */
let lastGoodSnapshotAt = 0;
let lastRefreshAttempt: { key: string; at: number } | null = null;
let lastGoodSnapshotEpoch = -1;
const STREAM_RECONNECT_BASE_MS = 1_000;
const STREAM_RECONNECT_MAX_MS = 60_000;
const VISIBLE_SNAPSHOT_MIN_AGE_MS = 10_000;

/** Full-jitter exponential backoff for stream reconnects, capped at 60s. */
export function streamReconnectDelayMs(attempt: number, rand: number = Math.random()): number {
  const base = Math.min(STREAM_RECONNECT_MAX_MS, STREAM_RECONNECT_BASE_MS * Math.pow(2, attempt));
  return Math.round(base * rand);
}

function clearStreamRetry(): void {
  if (streamRetryTimer) clearTimeout(streamRetryTimer);
  streamRetryTimer = null;
}

function scheduleStreamReconnect(): void {
  if (streamRetryTimer) return;
  // A dead session can only answer 401: no reconnect at all until a sign-in releases the latch.
  if (isAuthLatched()) return;
  if (appLockBlocksLiveReads()) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  if (frameStreamUnavailable && isExtensionFrameContext()) return;
  const delay = streamReconnectDelayMs(streamRetryAttempt);
  streamRetryAttempt += 1;
  streamRetryTimer = setTimeout(() => {
    streamRetryTimer = null;
    if (subscribers.size === 0) return;
    if (isAuthLatched()) return;
    if (appLockBlocksLiveReads()) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (!isWalletLeaderActive()) return;
    openSharedStream();
  }, delay);
}

let fallbackTimer: ReturnType<typeof setInterval> | null = null;
let fallbackFailures = 0;
let fallbackNextAllowedAt = 0;
let fallbackIdenticalStreak = 0;
let lastSseBalanceUsdc: string | null = null;
// The app-lock gate emits several state events during one unlock; only a real blocked edge may
// trigger the catch-up work in applyAppLockStateTransition.
let lastSharedLockBlocked: boolean | null = null;
let lastUnlockCatchUpPollAt = 0;

export const UNLOCK_CATCH_UP_MIN_GAP_MS = 5_000;

/**
 * True only on a real locked -> unlocked edge. `prev === null` means no lock state was observed
 * yet (fresh page load, sign-in); the normal subscribe path already primes the stream and polls,
 * so treating the first sighting of an unlocked gate as an edge would double-fetch on every load.
 */
export function isAppLockUnlockEdge(prev: boolean | null, blocked: boolean): boolean {
  return prev === true && !blocked;
}

export function shouldRunUnlockCatchUp(lastCatchUpAt: number, now: number): boolean {
  return now - lastCatchUpAt >= UNLOCK_CATCH_UP_MIN_GAP_MS;
}
let fallbackLastSignature = "";

type WalletTabBroadcast =
  | { kind: "balance"; data: WalletData }
  | { kind: "multichain"; networkMode: NetworkMode; balances: MultiChainBalances }
  | { kind: "notification"; payload: NotificationStreamPayload };

let walletLeader: TabLeader<WalletTabBroadcast> | null = null;
let unsubscribeSessionSyncWallet: (() => void) | null = null;

function isWalletLeaderActive(): boolean {
  return walletLeader ? walletLeader.isLeader() : true;
}

function broadcastWalletUpdate(msg: WalletTabBroadcast): void {
  if (appLockBlocksLiveReads()) return;
  walletLeader?.broadcast(msg);
}

function handleLeaderBroadcast(msg: WalletTabBroadcast): void {
  if (appLockBlocksLiveReads()) return;
  if (msg.kind === "balance") {
    const parsed = walletResponse.safeParse(msg.data);
    if (!parsed.success) return;
    if (!isWalletPayloadForMode(parsed.data, readNetworkMode())) return;
    for (const sub of subscribers) sub.onBalance(parsed.data);
    return;
  }
  if (msg.kind === "multichain") {
    const activeMode = readNetworkMode();
    if (msg.networkMode !== activeMode) return;
    const clean = sanitizeMultichainForMode(activeMode, msg.balances);
    lastMultiChainSnapshot = clean;
    lastMultiChainMode = activeMode;
    for (const sub of subscribers) sub.onMultiChain(clean);
    return;
  }
  if (msg.kind === "notification") {
    // A broadcast from a tab running the other network mode must never overwrite this mode's count.
    if (msg.payload.networkMode && msg.payload.networkMode !== readNetworkMode()) return;
    const bucket = msg.payload.networkMode ?? readNetworkMode();
    lastUnreadNotificationsSnapshot[bucket] = Math.max(0, msg.payload.unreadCount);
    for (const sub of subscribers) sub.onNotification?.(msg.payload);
    for (const listener of notificationListeners) listener(msg.payload);
  }
}

function ensureWalletLeader(): TabLeader<WalletTabBroadcast> {
  if (walletLeader) return walletLeader;
  walletLeader = createTabLeader<WalletTabBroadcast>("wallet-stream", {
    canLead: () =>
      typeof document === "undefined" ||
      (!appLockBlocksLiveReads() &&
        !walletVisibilityController.isPaused() &&
        (document.visibilityState === "visible" || walletTabWasVisible)),
    onRoleChange: (leader) => {
      if (subscribers.size === 0) return;
      if (leader) {
        fallbackFailures = 0;
        fallbackNextAllowedAt = 0;
        openSharedStream();
      } else {
        closeSharedStream();
      }
    },
    onMessage: handleLeaderBroadcast,
  });
  return walletLeader;
}

function disposeWalletLeader(): void {
  walletLeader?.dispose();
  walletLeader = null;
}

/**
 * Locked sessions never fire sensitive reads: while App Lock is engaged every protected endpoint
 * answers 423, so streams and polls that keep firing only spam the console and burn invocations
 * without ever returning data. The shared state is read fresh each time (never cached), and an
 * absent or unreadable one defaults to unlocked - exactly today's behavior for users without the
 * feature on.
 */
export function appLockBlocksLiveReads(nowMs: number = Date.now()): boolean {
  if (typeof window === "undefined") return false;
  try {
    return isSharedAppLockBlocked(readSharedAppLockState(), nowMs);
  } catch {
    return false;
  }
}

async function runFallbackPoll() {
  if (isAuthLatched()) return;
  if (appLockBlocksLiveReads()) return;
  if (!isWalletLeaderActive()) return;
  if (!shouldRunFallbackPoll(subscribers.size, streamOpen, document.visibilityState)) return;
  const now = Date.now();
  if (now < fallbackNextAllowedAt) return;
  // Deliberately no `/api/bridge/quote` here: it fans out a multichain RPC read server-side
  // on every call, so during an SSE outage every visible tab would become a multichain RPC
  // poller. Multichain balances still refresh on mount, on tab-visible `reloadAll`, on manual
  // refresh, and through the bridge view's own 30s `loadBalances` interval.
  const pollMode = readNetworkMode();
  const [wallet, notif] = await Promise.all([
    dedupedJson<WalletData>("/api/wallet", { timeoutMs: WALLET_FETCH_TIMEOUT_MS }),
    fetchUnreadProbe(),
  ]);
  if (!wallet && !notif) {
    fallbackFailures += 1;
    const baseDelay = Math.min(FALLBACK_POLL_MAX_BACKOFF_MS, FALLBACK_POLL_MS * Math.pow(2, fallbackFailures - 1));
    const jitter = 0.8 + Math.random() * 0.4;
    fallbackNextAllowedAt = Date.now() + Math.round(Math.min(FALLBACK_POLL_MAX_BACKOFF_MS, baseDelay * jitter));
    return;
  }
  fallbackFailures = 0;
  const signature = JSON.stringify([
    wallet?.wallet?.balance ?? null,
    typeof notif?.unreadCount === "number" ? notif.unreadCount : null,
  ]);
  if (signature === fallbackLastSignature) {
    fallbackIdenticalStreak += 1;
    // Identical snapshots mean no activity to catch up on: stretch the next poll so an SSE
    // outage on an idle account does not pin a steady invocation beat for no benefit.
    fallbackNextAllowedAt = Date.now() + Math.min(240_000, FALLBACK_POLL_MS * fallbackIdenticalStreak);
  } else {
    fallbackIdenticalStreak = 0;
    fallbackLastSignature = signature;
    fallbackNextAllowedAt = 0;
  }
  if (wallet) {
    const parsed = walletResponse.safeParse(wallet);
    if (parsed.success && readNetworkMode() === pollMode && isWalletPayloadForMode(parsed.data, pollMode)) {
      lastGoodSnapshotAt = Date.now();
      lastGoodSnapshotEpoch = visibleReloadEpoch;
      // No direct cache write here: subscriber `set()` writes through only when the freshness
      // high-water accepts the read, so a poll that started before a deposit can never seed
      // the shared cache (or any mount within the TTL) with the pre-deposit balance.
      for (const sub of subscribers) sub.onBalance(parsed.data);
      broadcastWalletUpdate({ kind: "balance", data: parsed.data });
    }
  }
  if (typeof notif?.unreadCount === "number" && readNetworkMode() === pollMode) {
    setSharedUnreadNotifications(notif.unreadCount, { networkMode: pollMode });
  }
}

function ensureFallbackPoll() {
  if (fallbackTimer || typeof window === "undefined") return;
  fallbackTimer = setInterval(() => void runFallbackPoll(), FALLBACK_POLL_MS);
}

function stopFallbackPoll() {
  if (!fallbackTimer) return;
  clearInterval(fallbackTimer);
  fallbackTimer = null;
}

export function getSharedUnreadNotifications(mode?: NetworkMode): number | null {
  return lastUnreadNotificationsSnapshot[mode ?? readNetworkMode()];
}

/**
 * Trailing-edge coalescing for `fazer:notification-event`. Unread bumps, balance increases and live
 * SSE notification rows often arrive inside the same second (one payment produces all three); each
 * used to dispatch its own event, and every listener downstream (the extension's forced poll relay
 * above all) fired once per dispatch. A short trailing window emits exactly one event carrying the
 * freshest payload no matter how many signals clustered into it.
 */
const NOTIFICATION_EVENT_COALESCE_MS = 500;
let notificationEventTimer: ReturnType<typeof setTimeout> | null = null;
let pendingNotificationPayload: NotificationStreamPayload | null = null;

function dispatchNotificationEventCoalesced(payload: NotificationStreamPayload): void {
  if (typeof window === "undefined") return;
  pendingNotificationPayload = payload;
  if (notificationEventTimer) return;
  notificationEventTimer = setTimeout(() => {
    notificationEventTimer = null;
    const detail = pendingNotificationPayload;
    pendingNotificationPayload = null;
    if (detail) window.dispatchEvent(new CustomEvent("fazer:notification-event", { detail }));
  }, NOTIFICATION_EVENT_COALESCE_MS);
}

export function setSharedUnreadNotifications(
  unreadCount: number,
  opts?: { broadcast?: boolean; networkMode?: NetworkMode },
): void {
  const bucket = opts?.networkMode ?? readNetworkMode();
  const prev = lastUnreadNotificationsSnapshot[bucket];
  const clamped = Math.max(0, unreadCount);
  lastUnreadNotificationsSnapshot[bucket] = clamped;
  const payload: NotificationStreamPayload = { unreadCount: clamped, networkMode: bucket };
  for (const sub of subscribers) {
    sub.onNotification?.(payload);
  }
  for (const listener of notificationListeners) {
    listener(payload);
  }
  if (opts?.broadcast !== false) {
    broadcastWalletUpdate({ kind: "notification", payload });
  }
  if (prev !== null && clamped > prev) {
    dispatchNotificationEventCoalesced(payload);
  }
}

export function subscribeToNotificationEvents(
  listener: (payload: NotificationStreamPayload) => void,
): () => void {
  notificationListeners.add(listener);
  return () => {
    notificationListeners.delete(listener);
  };
}

function openSharedStream() {
  if (typeof window === "undefined") return;
  if (isAuthLatched()) return;
  // Inside a cookie-blocked extension frame the stream can only 401 (EventSource cannot ride the worker
  // proxy); once it has failed without ever opening, stop retrying there and let the fallback REST poll
  // carry live updates. A frame whose cookies do reach the stream keeps its live connection.
  if (frameStreamUnavailable && isExtensionFrameContext()) return;
  const mode = readNetworkMode();
  if (sharedSource && sharedStreamMode !== mode) closeSharedStream();
  if (sharedSource) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  if (appLockBlocksLiveReads()) return;
  if (!isWalletLeaderActive()) return;

  const source = new EventSource(`/api/wallet/stream?networkMode=${mode}`, { withCredentials: true });
  sharedSource = source;
  sharedStreamMode = mode;
  streamOpen = false;
  let everOpened = false;
  source.onopen = () => {
    everOpened = true;
    streamOpen = true;
    streamRetryAttempt = 0;
  };
  source.onerror = () => {
    streamOpen = false;
    if (!everOpened && isExtensionFrameContext()) {
      frameStreamUnavailable = true;
      if (sharedSource === source) closeSharedStream();
      return;
    }
    // EventSource's built-in retry is a fixed beat; closing the source here and reopening on our
    // own jittered backoff stretches reconnects under a sustained outage instead of pinning
    // a ~3s reconnect cadence on the stream function.
    if (sharedSource === source) {
      closeSharedStream();
      scheduleStreamReconnect();
    }
  };

  source.addEventListener("balance", ((event: MessageEvent<string>) => {
    try {
      const raw = JSON.parse(event.data) as { networkMode?: unknown };
      // The stream is mode-scoped; a late event from a closing stream of the previous mode
      // must never reach subscribers or other tabs. Dropping it here at the ingestion point
      // protects every follower tab too, since only the leader rebroadcasts.
      if (typeof raw.networkMode === "string" && raw.networkMode !== readNetworkMode()) return;
      const parsed = walletResponse.safeParse(raw);
      if (!parsed.success) return;
      if (!isWalletPayloadForMode(parsed.data, readNetworkMode())) return;
      lastGoodSnapshotAt = Date.now();
      lastGoodSnapshotEpoch = visibleReloadEpoch;
      for (const sub of subscribers) {
        sub.onBalance(parsed.data);
      }
      broadcastWalletUpdate({ kind: "balance", data: parsed.data });
      // Only a balance increase means a possible deposit landed; forwarding every periodic balance
      // push as a notification event turned each SSE beat into an orb poll.
      const nextBalance = parsed.data.wallet?.balance ?? null;
      const balanceIncreased =
        nextBalance !== null &&
        lastSseBalanceUsdc !== null &&
        Number(nextBalance) > Number(lastSseBalanceUsdc);
      lastSseBalanceUsdc = nextBalance ?? lastSseBalanceUsdc;
      if (balanceIncreased) {
        dispatchNotificationEventCoalesced({ unreadCount: getSharedUnreadNotifications() ?? 0 });
      }
    } catch {
      // ignore malformed SSE payload
    }
  }) as EventListener);

  source.addEventListener("multichain", ((event: MessageEvent<string>) => {
    try {
      const parsed = JSON.parse(event.data) as {
        networkMode?: unknown;
        balances?: MultiChainBalances;
      };
      if (!parsed.balances) return;
      const activeMode = readNetworkMode();
      if (typeof parsed.networkMode === "string" && parsed.networkMode !== activeMode) return;
      if (sharedStreamMode !== null && sharedStreamMode !== activeMode) return;
      // The server omits chains whose read failed instead of zeroing them, so merge over the
      // last-known same-mode snapshot on testnet; mainnet replaces outright with Base-only.
      const cleanIncoming = sanitizeMultichainForMode(activeMode, parsed.balances);
      const prevSameMode =
        lastMultiChainMode === activeMode
          ? sanitizeMultichainForMode(activeMode, lastMultiChainSnapshot)
          : null;
      const merged =
        activeMode === "mainnet"
          ? cleanIncoming
          : mergeMultiChainBalances(prevSameMode, cleanIncoming);
      lastMultiChainSnapshot = merged;
      lastMultiChainMode = activeMode;
      for (const sub of subscribers) {
        sub.onMultiChain(merged);
      }
      broadcastWalletUpdate({ kind: "multichain", networkMode: activeMode, balances: merged });
    } catch {
      // ignore malformed SSE payload
    }
  }) as EventListener);

  source.addEventListener("notification", ((event: MessageEvent<string>) => {
    try {
      const parsed = JSON.parse(event.data) as {
        unreadCount?: unknown;
        notificationId?: unknown;
        createdAt?: unknown;
        category?: unknown;
        cleared?: unknown;
        networkMode?: unknown;
      };
      // The event is stamped with the mode it was written in: the other mode's unread count must
      // never push into this stream (and never rebroadcast to follower tabs either).
      const eventMode = parsed.networkMode === "mainnet" || parsed.networkMode === "testnet" ? parsed.networkMode : null;
      if (eventMode && eventMode !== readNetworkMode()) return;
      if (typeof parsed.unreadCount !== "number") return;
      const payload: NotificationStreamPayload = {
        unreadCount: Math.max(0, parsed.unreadCount),
        ...(eventMode ? { networkMode: eventMode } : {}),
        ...(typeof parsed.notificationId === "string"
          ? { notificationId: parsed.notificationId }
          : {}),
        ...(typeof parsed.createdAt === "string" ? { createdAt: parsed.createdAt } : {}),
        ...(typeof parsed.category === "string" ? { category: parsed.category } : {}),
        ...(parsed.cleared === true ? { cleared: true } : {}),
      };
      lastUnreadNotificationsSnapshot[eventMode ?? readNetworkMode()] = payload.unreadCount;
      for (const sub of subscribers) {
        sub.onNotification?.(payload);
      }
      for (const listener of notificationListeners) {
        listener(payload);
      }
      broadcastWalletUpdate({ kind: "notification", payload });
      if (typeof window !== "undefined") {
        const shouldEmitLive = claimLiveNotificationEmission({
          id: payload.notificationId,
          createdAt: payload.createdAt,
          category: payload.category,
        });
        if (shouldEmitLive) {
          dispatchNotificationEventCoalesced(payload);
        }
      }
    } catch {
      // ignore malformed SSE payload
    }
  }) as EventListener);
}

function closeSharedStream() {
  clearStreamRetry();
  if (!sharedSource) return;
  sharedSource.close();
  sharedSource = null;
  sharedStreamMode = null;
  streamOpen = false;
}

// The tab holds its stream and its leader lease through a 30s hidden grace window, so a
// quick alt-tab costs nothing; only a real pause steps down, closes the stream, and arms
// the resume-time catch-up fetch.
const walletVisibilityController = createVisibilitySseController({
  onPause: () => {
    walletLeader?.stepDown();
    closeSharedStream();
  },
  onResume: (wasPaused) => {
    if (subscribers.size === 0) return;
    // Resume work only after a real pause, or when a tab that started hidden becomes
    // visible for the first time without a stream (openSharedStream dedupes the rest).
    if (!wasPaused && sharedSource) return;
    fallbackFailures = 0;
    fallbackNextAllowedAt = 0;
    walletLeader?.evaluate();
    openSharedStream();
    for (const sub of subscribers) sub.onVisible();
  },
});

// Mode switching chooses reset-over-reuse for shared stream state: snapshots from one network
// are discarded before the other network connects, while per-request caches remain key-partitioned.
subscribeNetworkMode(() => {
  visibleReloadEpoch += 1;
  frameReadBlockedUntil = 0;
  frameStreamUnavailable = false;
  closeSharedStream();
  // Chain rows belong to exactly one network: clear them in every subscriber immediately so
  // the other mode's tokens never render while the new mode's stream reconnects.
  for (const sub of subscribers) sub.onMultiChain({});
  lastMultiChainSnapshot = null;
  lastMultiChainMode = null;
  lastMultiChainUserId = null;
  lastUnreadNotificationsSnapshot = { mainnet: null, testnet: null };
  // Drop the other network's last-live markers so a snapshot is never persisted under the
  // wrong mode after switching.
  lastLiveArcBalance = null;
  lastLiveWalletAddress = null;
  lastSseBalanceUsdc = null;
  lastSharedLockBlocked = null;
  lastGoodSnapshotAt = 0;
  lastGoodSnapshotEpoch = -1;
  streamRetryAttempt = 0;
  // Clear stale backoff state so a slow previous mode never stalls the new mode's first poll.
  fallbackFailures = 0;
  fallbackNextAllowedAt = 0;
  rearmWalletAutoRetry();
  if (subscribers.size > 0) {
    openSharedStream();
    for (const sub of subscribers) sub.onVisible();
  }
});

let pendingPostUnlockRefresh = false;

/**
 * Marks the wallet cache dirty across an App Lock unlock. Protected children unmount while locked,
 * so the unlock event fires while `subscribers.size === 0`; consuming this flag on the first
 * remounted `useLiveWallet` performs a single event-driven balance catch-up (zero idle polling).
 */
export function markWalletNeedsPostUnlockRefresh(): void {
  invalidateApiCache("/api/wallet");
  lastMultiChainSnapshot = null;
  lastMultiChainMode = null;
  lastMultiChainUserId = null;
  lastLiveArcBalance = null;
  visibleReloadEpoch += 1;
  pendingPostUnlockRefresh = true;
}

/**
 * Tears down the tab-level wallet SSE stream and clears cached balance/notification snapshots
 * on logout or account switch so Account A's balances can never bleed into Account B.
 */
export function resetLiveWalletState(): void {
  lastRefreshAttempt = null;
  visibleReloadEpoch += 1;
  pendingPostUnlockRefresh = false;
  frameReadBlockedUntil = 0;
  frameStreamUnavailable = false;
  walletVisibilityController.dispose();
  closeSharedStream();
  stopFallbackPoll();
  disposeWalletLeader();
  fallbackFailures = 0;
  fallbackNextAllowedAt = 0;
  lastMultiChainSnapshot = null;
  lastMultiChainMode = null;
  lastMultiChainUserId = null;
  lastUnreadNotificationsSnapshot = { mainnet: null, testnet: null };
  lastLiveArcBalance = null;
  lastLiveWalletAddress = null;
  lastSseBalanceUsdc = null;
  lastSharedLockBlocked = null;
  lastGoodSnapshotAt = 0;
  lastGoodSnapshotEpoch = -1;
  streamRetryAttempt = 0;
  persistedSnapshotMemo.clear();
  clearDepositWatermarks();
  rearmWalletAutoRetry();
  for (const sub of subscribers) {
    sub.onMultiChain({});
    sub.onNotification?.({ unreadCount: 0 });
  }
  for (const listener of notificationListeners) {
    listener({ unreadCount: 0 });
  }
}

// True once the tab has been visible at least once, so a tab loaded hidden never claims the
// leader lease for streams it cannot open anyway.
let walletTabWasVisible = typeof document !== "undefined" && document.visibilityState === "visible";

function handleVisibilityChange() {
  if (subscribers.size === 0) return;
  if (document.visibilityState === "visible") walletTabWasVisible = true;
  walletVisibilityController.handleVisibilityChange();
}

let visibilityListenerAttached = false;

/**
 * Reacts to shared App Lock transitions: a lock engagement closes the stream immediately, and the
 * unlock reopens it plus runs one catch-up poll, so a locked tab goes fully quiet without ever
 * needing a 423 to tell it to stop.
 */
function applyAppLockStateTransition(state: ReturnType<typeof parseSharedAppLockState>): void {
  const blocked = isSharedAppLockBlocked(state, Date.now());
  const wasBlocked = lastSharedLockBlocked;
  lastSharedLockBlocked = blocked;
  if (blocked) {
    walletLeader?.stepDown();
    closeSharedStream();
    invalidateApiCache("/api/wallet");
    persistedSnapshotMemo.clear();
    lastMultiChainSnapshot = null;
    lastMultiChainMode = null;
    lastMultiChainUserId = null;
    lastLiveArcBalance = null;
    lastLiveWalletAddress = null;
    for (const sub of subscribers) sub.onMultiChain({});
    return;
  }
  if (subscribers.size === 0) return;
  // The gate emits several lock-state events per unlock; only the real unlock edge may rerun the
  // catch-up below, and the catch-up poll itself is deduplicated.
  if (!isAppLockUnlockEdge(wasBlocked, blocked)) return;
  // A fresh unlock is a new auth context: whatever failed while locked may now succeed.
  fallbackFailures = 0;
  fallbackNextAllowedAt = 0;
  frameReadBlockedUntil = 0;
  frameStreamUnavailable = false;
  walletLeader?.evaluate();
  if (isWalletLeaderActive()) {
    openSharedStream();
    const now = Date.now();
    if (shouldRunUnlockCatchUp(lastUnlockCatchUpPollAt, now)) {
      lastUnlockCatchUpPollAt = now;
      void runFallbackPoll();
    }
  }
}

function handleAppLockStateEvent(event: Event): void {
  try {
    const state = parseSharedAppLockState((event as CustomEvent<string>).detail ?? null);
    applyAppLockStateTransition(state);
  } catch {
    // Malformed lock events are best-effort only; the server still enforces either way.
  }
}

function handleOnlineEvent(): void {
  if (subscribers.size === 0) return;
  // Coming back online re-arms the retry ladder and syncs right away.
  fallbackFailures = 0;
  fallbackNextAllowedAt = 0;
  frameReadBlockedUntil = 0;
  frameStreamUnavailable = false;
  rearmWalletAutoRetry();
  walletLeader?.evaluate();
  for (const sub of subscribers) sub.onVisible();
}

function subscribeToWalletStream(sub: StreamSubscriber): () => void {
  subscribers.add(sub);
  if (typeof document !== "undefined" && document.visibilityState === "visible") walletTabWasVisible = true;
  attachWalletSnapshotLockGuard();
  ensureWalletLeader();
  if (!visibilityListenerAttached && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener(APP_LOCK_EVENT, handleAppLockStateEvent);
    window.addEventListener(APP_LOCK_EXTERNAL_EVENT, handleAppLockStateEvent);
    window.addEventListener("online", handleOnlineEvent);
    unsubscribeSessionSyncWallet = subscribeSessionSync((message) => {
      if (message.type === "signed-out") {
        resetLiveWalletState();
      } else if (message.type === "app-lock") {
        applyAppLockStateTransition({
          locked: message.locked,
          lastActiveAt: message.lastActiveAt,
          updatedAt: message.updatedAt,
          ...(message.userId ? { userId: message.userId } : {}),
        });
      }
    });
    visibilityListenerAttached = true;
  }
  if (isWalletLeaderActive()) {
    openSharedStream();
  }
  ensureFallbackPoll();

  return () => {
    subscribers.delete(sub);
    if (subscribers.size === 0) {
      walletVisibilityController.dispose();
      closeSharedStream();
      stopFallbackPoll();
      disposeWalletLeader();
      if (visibilityListenerAttached && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
        window.removeEventListener(APP_LOCK_EVENT, handleAppLockStateEvent);
        window.removeEventListener(APP_LOCK_EXTERNAL_EVENT, handleAppLockStateEvent);
        window.removeEventListener("online", handleOnlineEvent);
        unsubscribeSessionSyncWallet?.();
        unsubscribeSessionSyncWallet = null;
        visibilityListenerAttached = false;
      }
    }
  };
}

/** Minimum gap between manual balance refreshes (pull-to-refresh / desktop icon). */
export const MANUAL_REFRESH_COOLDOWN_MS = 15_000;

export type WalletRefreshOutcome = "refreshed" | "up-to-date" | "busy" | "error";

/**
 * Fetches `/api/wallet` and subscribes to a single shared `/api/wallet/stream` (SSE)
 * connection per browser tab so deposits update the UI immediately when Circle webhooks
 * or internal actions fire, while pausing cleanly when the tab is hidden.
 */
export function useLiveWallet(options?: {
  notifyOnDeposit?: boolean;
  enabled?: boolean;
  includeMultiChain?: boolean;
  includeNotifications?: boolean;
  subscribeStream?: boolean;
}) {
  const pathname = usePathname();
  // Landing demo documents are display-only even when they reuse real app components. This gate
  // is deliberately centralized so a future component cannot reintroduce a live wallet read there.
  const enabled = options?.enabled !== false && !isLandingDemoPath(pathname ?? "");
  const includeMultiChain = options?.includeMultiChain !== false;
  const includeNotifications = options?.includeNotifications !== false;
  const subscribeStream = options?.subscribeStream !== false;
  const { isTma, authReady } = useTelegramWebApp();
  const { initialUser, appLockLocked } = useShellBootstrap();
  const [clientAppLockState, setClientAppLockState] = useState<boolean | null>(() => {
    if (typeof window === "undefined") return null;
    const shared = readSharedAppLockState(initialUser?.id);
    return shared ? isSharedAppLockBlocked(shared, Date.now()) : null;
  });

  useEffect(() => {
    const onLockUpdate = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      const parsed =
        typeof detail === "string"
          ? parseSharedAppLockState(detail)
          : typeof detail === "object" && detail !== null
            ? parseSharedAppLockState(JSON.stringify(detail))
            : null;
      if (parsed) {
        setClientAppLockState(isSharedAppLockBlocked(parsed, Date.now()));
      }
    };
    window.addEventListener(APP_LOCK_EVENT, onLockUpdate);
    window.addEventListener(APP_LOCK_EXTERNAL_EVENT, onLockUpdate);
    return () => {
      window.removeEventListener(APP_LOCK_EVENT, onLockUpdate);
      window.removeEventListener(APP_LOCK_EXTERNAL_EVENT, onLockUpdate);
    };
  }, []);

  const isAppLockEngaged = clientAppLockState ?? appLockLocked;
  const effectiveEnabled = enabled && (!isTma || authReady) && !isAppLockEngaged;
  const { remote, reload, set } = useApi("/api/wallet", walletResponse, {
    ttlMs: Infinity,
    timeoutMs: WALLET_FETCH_TIMEOUT_MS,
    enabled: effectiveEnabled,
    freshnessOf: walletFreshnessOf,
    modeIsolated: true,
    // Remounts (panel view switches, in-app navigation) render the last good read instantly and
    // revalidate quietly: the webhook/SSE pipeline owns freshness, so a navigation remount must
    // never flash the empty loading state or the "Syncing balance..." indicator behind it.
    staleWhileRevalidate: true,
  });
  const [multiChainBalances, setMultiChainBalances] = useState<MultiChainBalances>(() => {
    if (!lastMultiChainSnapshot || Object.keys(lastMultiChainSnapshot).length === 0) return {};
    const mode = readNetworkMode();
    return lastMultiChainMode === mode ? sanitizeMultichainForMode(mode, lastMultiChainSnapshot) : {};
  });
  // Rows skeleton until the first multichain payload of this user/mode context lands. Keep cold
  // load SSR and client hydration identical (both true when memory is empty); the pre-paint
  // layout effect below settles mainnet and hydrated snapshots without a hydration mismatch.
  const [isMultiChainLoading, setIsMultiChainLoading] = useState<boolean>(() => {
    if (!lastMultiChainSnapshot || Object.keys(lastMultiChainSnapshot).length === 0) return true;
    return lastMultiChainMode !== readNetworkMode();
  });
  const [unreadNotifications, setUnreadNotifications] = useState<number>(
    () => lastUnreadNotificationsSnapshot[readNetworkMode()] ?? 0,
  );
  const [isRefreshing, setIsRefreshing] = useState(false);
  const lastManualRefreshAt = useRef(0);
  const refreshInflightRef = useRef(false);
  const lastVisibleReloadRef = useRef<{ at: number; epoch: number } | null>(null);
  const prevBalanceRef = useRef<number | null>(null);
  const prevMultiChainRef = useRef<Record<string, number> | null>(null);
  const notifyOnDeposit = options?.notifyOnDeposit ?? false;
  const [activeUserId, setActiveUserId] = useState<string | null>(() => getActiveUserId());
  const [locallySignedOut, setLocallySignedOut] = useState(false);
  const walletUserId = isAppLockEngaged ? null : activeUserId ?? (locallySignedOut ? null : initialUser?.id ?? null);
  const previousActiveUserRef = useRef<string | null | undefined>(undefined);

  useEffect(() => onActiveUserChange((nextUserId) => {
    setActiveUserId(nextUserId);
    setLocallySignedOut(nextUserId === null);
  }), []);

  // Layout effect, not a passive one: this reset must run before the persisted-snapshot
  // hydration below within the same commit. The common cold-load sequence is mount with
  // walletUserId null (session unresolved) then resolve to the user id, which fires this
  // reset on the SAME user - as a passive effect it ran after the hydration seed and wiped
  // it, leaving rows skeletoned until the first SSE payload despite good last-known values
  // sitting in localStorage. In layout order the reset clears first and the seed refills
  // pre-paint, so only genuine account transitions ever show empty rows.
  useLayoutEffect(() => {
    const previous = previousActiveUserRef.current;
    previousActiveUserRef.current = walletUserId;
    if (previous === undefined || previous === walletUserId) return;
    if (
      previous === null &&
      walletUserId !== null &&
      lastMultiChainUserId === walletUserId &&
      lastMultiChainMode === readNetworkMode() &&
      lastMultiChainSnapshot &&
      Object.keys(lastMultiChainSnapshot).length > 0
    ) {
      setMultiChainBalances(sanitizeMultichainForMode(lastMultiChainMode, lastMultiChainSnapshot));
      setIsMultiChainLoading(false);
      return;
    }
    lastMultiChainSnapshot = null;
    lastMultiChainMode = null;
    lastMultiChainUserId = null;
    lastLiveArcBalance = null;
    lastLiveWalletAddress = null;
    prevMultiChainRef.current = null;
    setMultiChainBalances({});
    setIsMultiChainLoading(true);
  }, [walletUserId]);

  useEffect(() => {
    // Any settled read - fresh data, cached data, or a terminal failure - ends the loading
    // window the mode-transition overlay covers. Failed counts as settled on purpose: the error
    // surface must take over rather than the overlay outwaiting a dead read. Keyed on the remote
    // object rather than its status so stream pushes keep re-marking: a resolution that stamped
    // a hair before the overlay opened (same-commit effect ordering) then never blocks dismissal.
    if (remote.status === "loading") return;
    markWalletResolved(readNetworkMode());
  }, [remote]);

  useEffect(() => {
    if (remote.status === "ready" && remote.data.wallet && remote.data.wallet.unconfigured !== true) {
      const initialMode = readNetworkMode();
      if (!isWalletPayloadForMode(remote.data, initialMode)) return;
      prevBalanceRef.current = Number(remote.data.wallet.balance);
      const numeric = Number(remote.data.wallet.balance);
      // A verified server response re-arms the silent retry ladder and refreshes the
      // persisted last-known-good snapshot, so the next cold start or transient failure
      // shows this balance instead of a panicking $0.00.
      rearmWalletAutoRetry();
      lastGoodSnapshotAt = Date.now();
      lastGoodSnapshotEpoch = visibleReloadEpoch;
      lastLiveArcBalance = remote.data.wallet.balance;
      lastLiveWalletAddress = remote.data.wallet.address;
      const initialPrimary = primaryChainIdForMode(initialMode);
      recordObservedBalanceWatermark({
        userId: walletUserId,
        mode: initialMode,
        chainId: initialPrimary,
        balance: Number.isFinite(numeric) ? numeric : 0,
      });
      persistDisplaySnapshot(walletUserId, initialMode);
      notifyExtensionBalanceUpdated(initialMode, {
        address: remote.data.wallet.address,
        totalUsdc: remote.data.wallet.balance,
        defaultChain: initialPrimary,
        balancesByChain: { [initialPrimary]: Number.isFinite(numeric) ? numeric : 0 },
        fetchedAt: Date.now(),
        etag: null,
      });
    }
  }, [remote, walletUserId]);

  // Bounded silent auto-retry: transient failures retry quietly with exponential backoff
  // (1.5s -> 3s -> 6s) before the manual Retry banner ever appears. Multiple hook instances
  // share one pending retry since the underlying fetch is deduped anyway.
  const retryAttempt = useSyncExternalStore(
    subscribeWalletRetryAttempt,
    getWalletRetryAttemptSnapshot,
    () => 0,
  );
  const isAutoRetrying =
    effectiveEnabled &&
    remote.status === "failed" &&
    isTransientWalletFailure(remote.error.status) &&
    hasPendingWalletAutoRetry(retryAttempt);

  useEffect(() => {
    if (!effectiveEnabled || remote.status !== "failed") return;
    noteFrameReadFailure();
    scheduleWalletAutoRetry(() => reload(), remote.error.status);
  }, [effectiveEnabled, remote, reload]);

  // When the server returns a Last-Known-Good cached balance (stale: true) during a transient
  // RPC blip, keep the real balance visible and retry on a short bounded ladder (2s, 4s, 8s)
  // so a cold-start blip never leaves the user stuck at $0.00 until they manually refresh.
  const staleRetryCountRef = useRef(0);
  useEffect(() => {
    if (!effectiveEnabled || remote.status !== "ready") return;
    if (remote.data.wallet?.stale !== true) {
      staleRetryCountRef.current = 0;
      return;
    }
    const attempt = staleRetryCountRef.current;
    if (attempt >= 3) return;
    const delayMs = 2_000 * 2 ** attempt;
    const timer = setTimeout(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (appLockBlocksLiveReads()) return;
      staleRetryCountRef.current = attempt + 1;
      reload();
    }, delayMs);
    return () => clearTimeout(timer);
  }, [effectiveEnabled, remote, reload]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onSessionSignedIn = () => {
      invalidateApiCache("/api/wallet");
      rearmWalletAutoRetry();
      reload();
    };
    window.addEventListener("fazer:session-signed-in", onSessionSignedIn);
    return () => window.removeEventListener("fazer:session-signed-in", onSessionSignedIn);
  }, [enabled, reload]);

  useEffect(() => {
    if (!effectiveEnabled || !includeMultiChain) return;
    if (lastMultiChainSnapshot && !prevMultiChainRef.current) {
      prevMultiChainRef.current = Object.fromEntries(
        Object.entries(lastMultiChainSnapshot).map(([k, v]) => [k, v.usdc]),
      );
    }
  }, [effectiveEnabled, includeMultiChain]);

  useEffect(() => {
    if (!effectiveEnabled || !includeNotifications || lastUnreadNotificationsSnapshot[readNetworkMode()] !== null) return;
    let cancelled = false;
    void fetchUnreadProbe().then((data) => {
      if (cancelled) return;
      if (typeof data?.unreadCount !== "number") {
        noteFrameReadFailure();
        return;
      }
      setSharedUnreadNotifications(data.unreadCount);
    });
    return () => {
      cancelled = true;
    };
  }, [effectiveEnabled, includeNotifications]);

  const reloadAll = useCallback(() => {
    if (appLockBlocksLiveReads()) return;
    // Explicit user/system-triggered reloads re-arm the silent retry ladder.
    rearmWalletAutoRetry();
    reload();
    void fetchUnreadProbe().then((data) => {
      if (typeof data?.unreadCount !== "number") {
        noteFrameReadFailure();
        return;
      }
      setSharedUnreadNotifications(data.unreadCount);
    });
  }, [reload]);

  const refreshAbortRef = useRef<AbortController | null>(null);
  const refreshStartedAtRef = useRef(0);
  const refreshBalances = useCallback(
    async (opts?: { silent?: boolean; auto?: boolean }): Promise<WalletRefreshOutcome> => {
      if (refreshInflightRef.current) {
        // A request past its bound is stale: abort it and take over instead of staying "busy".
        if (Date.now() - refreshStartedAtRef.current < WALLET_REFRESH_TIMEOUT_MS) return "busy";
        refreshAbortRef.current?.abort();
      }
      if (opts?.auto !== true && Date.now() - lastManualRefreshAt.current < MANUAL_REFRESH_COOLDOWN_MS) {
        return "up-to-date";
      }
      const refreshMode = readNetworkMode();
      // Multiple mounted views can each attempt the same automatic hydration.
      // Share only a timestamp, never the balance or the response.
      const refreshKey = walletUserId ? scopedUserKey(walletUserId, `wallet-refresh-at:${refreshMode}`) : null;
      const now = Date.now();
      if (opts?.auto && lastRefreshAttempt && lastRefreshAttempt.key === refreshKey &&
          lastRefreshAttempt.at <= now && now - lastRefreshAttempt.at < 10_000) {
        return "up-to-date";
      }
      if (refreshKey) lastRefreshAttempt = { key: refreshKey, at: now };
      refreshInflightRef.current = true;
      refreshStartedAtRef.current = Date.now();
      if (opts?.auto !== true) {
        lastManualRefreshAt.current = Date.now();
      }
      setIsRefreshing(true);
      const controller = new AbortController();
      refreshAbortRef.current = controller;
      const timeout = setTimeout(() => controller.abort(), WALLET_REFRESH_TIMEOUT_MS);
      try {
        const res = await extensionFetch("/api/wallet/refresh", {
          method: "POST",
          credentials: "include",
          cache: "no-store",
          headers: networkModeHeaders(),
          signal: controller.signal,
        });
        if (res.status === 429) {
          // Server cooldown hit: cached balances stay visible, no error needed.
          return "up-to-date";
        }
        const data = (await res.json().catch(() => null)) as {
          networkMode?: NetworkMode;
          wallet?: WalletData["wallet"];
          balances?: MultiChainBalances;
        } | null;
        if (!res.ok || !data?.wallet) {
          if (!opts?.silent) toast.error("Couldn't refresh balances right now.");
          return "error";
        }

        if (readNetworkMode() !== refreshMode) {
          // The user switched networks mid-refresh: this response belongs to the previous
          // mode, and the mode switch already triggered a fresh fetch for the active one.
          return "up-to-date";
        }
        const walletPayload: WalletData = { wallet: data.wallet, networkMode: data.networkMode ?? refreshMode };
        if (!isWalletPayloadForMode(walletPayload, refreshMode)) {
          return "up-to-date";
        }
        lastGoodSnapshotAt = Date.now();
        lastGoodSnapshotEpoch = visibleReloadEpoch;
        const cleanIncoming = data.balances
          ? sanitizeMultichainForMode(refreshMode, data.balances)
          : null;
        const mergedBalances = cleanIncoming
          ? (refreshMode === "mainnet"
              ? cleanIncoming
              : mergeMultiChainBalances(
                  lastMultiChainMode === refreshMode ? sanitizeMultichainForMode(refreshMode, lastMultiChainSnapshot) : null,
                  cleanIncoming,
                ))
          : null;
        if (mergedBalances) {
          lastMultiChainSnapshot = mergedBalances;
          lastMultiChainMode = refreshMode;
          const uid = getActiveUserId();
          if (uid && Object.keys(mergedBalances).length > 0) {
            lastMultiChainUserId = uid;
          }
        }
        if (subscribers.size > 0) {
          for (const sub of subscribers) {
            sub.onBalance(walletPayload);
            if (mergedBalances) sub.onMultiChain(mergedBalances);
          }
        } else {
          if (acceptApiDataFresh("/api/wallet", walletFreshnessOf, walletPayload)) {
            set(walletPayload);
            lastLiveArcBalance = walletPayload.wallet!.balance;
            lastLiveWalletAddress = walletPayload.wallet!.address;
          }
          if (mergedBalances) {
            setMultiChainBalances(mergedBalances);
            setIsMultiChainLoading(refreshMode !== "mainnet" && Object.keys(mergedBalances).length === 0);
          }
          persistDisplaySnapshot(walletUserId, refreshMode);
        }
        if (refreshMode === "mainnet" && typeof window !== "undefined") {
          window.dispatchEvent(new Event(TOKENIZED_STOCKS_CHANGED_EVENT));
        }
        return "refreshed";
      } catch {
        if (!opts?.silent && !controller.signal.aborted) {
          toast.error("Network error while refreshing balances.");
        }
        return "error";
      } finally {
        clearTimeout(timeout);
        // An aborted stale request must not unwind the take-over request's in-flight state.
        if (refreshAbortRef.current === controller) {
          refreshAbortRef.current = null;
          refreshInflightRef.current = false;
          setIsRefreshing(false);
        }
      }
    },
    [set, walletUserId],
  );

  // One-shot catch-up after an App Lock unlock: if a bridge or deposit finished while locked
  // (when children were unmounted and SSE was closed), refresh once immediately on remount.
  useEffect(() => {
    if (!effectiveEnabled || !pendingPostUnlockRefresh) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || !pendingPostUnlockRefresh) return;
      pendingPostUnlockRefresh = false;
      void refreshBalances({ silent: true, auto: true });
    });
    return () => {
      cancelled = true;
    };
  }, [effectiveEnabled, refreshBalances]);

  const walletRequestSettled =
    remote.status !== "loading" &&
    !(remote.status === "failed" && (remote.error.status === 401 || remote.error.status === 423));

  useEffect(() => {
    if (!effectiveEnabled || !subscribeStream || !walletRequestSettled) return;
    return subscribeToWalletStream({
      onBalance: (data) => {
        // A late event from the previous mode's closing stream must never apply here.
        if (!isWalletPayloadForMode(data, readNetworkMode())) return;
        // Freshness gate first: a stale snapshot or slow pre-deposit response must never
        // reach the diff baseline, the popup logic, or the screen - this is the client-side
        // half of the "101 -> 102 -> 101" revert fix. `set()` applies the same high-water
        // rule when writing through to the shared cache.
        if (!acceptApiDataFresh("/api/wallet", walletFreshnessOf, data)) return;
        if (!data.wallet) {
          set(data);
          return;
        }
        const nextBalance = Number(data.wallet.balance);
        const prevBalance = prevBalanceRef.current;
        const activeMode = readNetworkMode();
        const primaryChain = primaryChainIdForMode(activeMode);

        const depositToastSuppressed = Date.now() < depositToastSuppressedUntilMs;
        if (notifyOnDeposit && !depositToastSuppressed && prevBalance !== null && nextBalance > prevBalance) {
          const decision = claimDepositToastEmission({
            userId: walletUserId,
            mode: activeMode,
            chainId: primaryChain,
            prevBalance,
            nextBalance,
          });
          if (decision.emit) {
            const primaryLabel = activeMode === "mainnet" ? "Base" : "Arc Testnet";
            toast.success(`+${decision.diff} USDC received on ${primaryLabel}!`);
          }
        } else if (Number.isFinite(nextBalance)) {
          recordObservedBalanceWatermark({
            userId: walletUserId,
            mode: activeMode,
            chainId: primaryChain,
            balance: nextBalance,
          });
        }

        prevBalanceRef.current = nextBalance;
        lastLiveArcBalance = data.wallet.balance;
        lastLiveWalletAddress = data.wallet.address;
        persistDisplaySnapshot(walletUserId, activeMode);
        notifyExtensionBalanceUpdated(activeMode, {
          address: data.wallet.address,
          totalUsdc: data.wallet.balance,
          defaultChain: primaryChain,
          balancesByChain: { [primaryChain]: Number.isFinite(nextBalance) ? nextBalance : 0 },
          fetchedAt: Date.now(),
          etag: null,
        });
        set(data);
      },
      onMultiChain: (balances) => {
        const prev = prevMultiChainRef.current;
        const activeMode = readNetworkMode();
        const cleanBalances = sanitizeMultichainForMode(activeMode, balances);
        const primaryChain = primaryChainIdForMode(activeMode);
        const depositToastSuppressed = Date.now() < depositToastSuppressedUntilMs;
        if (notifyOnDeposit && !depositToastSuppressed && prev) {
          const modeChains = cctpChainsForMode(activeMode);
          for (const [chainId, entry] of Object.entries(cleanBalances)) {
            if (chainId === primaryChain) continue; // the primary chain notifies via `balance`
            const oldVal = prev[chainId] ?? 0;
            if (entry.usdc > oldVal + 0.000001) {
              const decision = claimDepositToastEmission({
                userId: walletUserId,
                mode: activeMode,
                chainId,
                prevBalance: oldVal,
                nextBalance: entry.usdc,
              });
              if (decision.emit) {
                const chainLabel = modeChains[chainId as CctpChainId]?.name ?? CHAIN_DISPLAY_NAME[chainId] ?? chainId;
                toast.success(`+${decision.diff} USDC received on ${chainLabel}!`);
              }
            } else {
              recordObservedBalanceWatermark({
                userId: walletUserId,
                mode: activeMode,
                chainId,
                balance: entry.usdc,
              });
            }
          }
        } else {
          for (const [chainId, entry] of Object.entries(cleanBalances)) {
            if (chainId === primaryChain) continue;
            recordObservedBalanceWatermark({
              userId: walletUserId,
              mode: activeMode,
              chainId,
              balance: entry.usdc,
            });
          }
        }
        prevMultiChainRef.current = Object.fromEntries(
          Object.entries(cleanBalances).map(([k, v]) => [k, v.usdc]),
        );
        lastMultiChainSnapshot = cleanBalances;
        lastMultiChainMode = activeMode;
        if (walletUserId && Object.keys(cleanBalances).length > 0) {
          lastMultiChainUserId = walletUserId;
        }
        setMultiChainBalances(cleanBalances);
        // An empty map is a reset (mode/user switch) or a total fan-out failure: either way the
        // rows are still waiting for real data, so they keep skeletoning instead of flattening
        // to zero defaults. Any keyed payload - even genuine all-zero balances - settles them.
        setIsMultiChainLoading(activeMode !== "mainnet" && Object.keys(cleanBalances).length === 0);
        persistDisplaySnapshot(walletUserId, activeMode);
      },
      onNotification: (payload) => {
        setUnreadNotifications(payload.unreadCount);
      },
      onVisible: () => {
        // Unlock, stream (re)connect and tab-visible events land within moments of each other; one
        // reload covers them all, while a mode or account switch (new epoch) always reloads.
        if (appLockBlocksLiveReads()) return;
        if (isAuthLatched()) return;
        // In a cookie-blocked frame a recently failed read stays failed: bursts must not re-fan it.
        if (frameReadCoolingDown()) return;
        // A connecting or live stream's first balance event is the snapshot; a parallel
        // GET /api/wallet here is a duplicate read.
        if (streamCarriesSnapshot()) return;
        const now = Date.now();
        const last = lastVisibleReloadRef.current;
        if (last && last.epoch === visibleReloadEpoch && now - last.at < VISIBLE_RELOAD_MIN_GAP_MS) return;
        // A tab returning to visible refreshes at most once per snapshot age: anything fresher
        // than this is already live.
        if (now - lastGoodSnapshotAt < VISIBLE_SNAPSHOT_MIN_AGE_MS) return;
        // Once a verified snapshot exists for this session/mode epoch, webhooks/SSE and manual
        // pull-to-refresh own freshness; returning from another tab never auto-refetches.
        if (lastGoodSnapshotAt > 0 && lastGoodSnapshotEpoch === visibleReloadEpoch) return;
        lastVisibleReloadRef.current = { at: now, epoch: visibleReloadEpoch };
        reloadAll();
      },
    });
  }, [effectiveEnabled, subscribeStream, walletRequestSettled, notifyOnDeposit, reloadAll, set, walletUserId]);

  // SSR and the hydration pass both start null; the layout effect swaps in the strictly
  // user-scoped snapshot before the first visible client paint.
  // Reactive (not a `readNetworkMode()` snapshot) so a mainnet/testnet toggle re-renders
  // consumers and settles mode-scoped loading flags immediately.
  const [networkMode] = useNetworkMode();
  const [persistedSnapshot, setPersistedSnapshot] = useState<WalletDisplaySnapshot | null>(null);
  const previousNetworkModeRef = useRef<NetworkMode>(networkMode);
  useLayoutEffect(() => {
    const modeChanged = previousNetworkModeRef.current !== networkMode;
    previousNetworkModeRef.current = networkMode;
    if (modeChanged) {
      prevMultiChainRef.current = null;
      if (lastMultiChainMode !== networkMode) {
        lastMultiChainSnapshot = null;
        lastMultiChainMode = networkMode;
      }
      setMultiChainBalances({});
      setIsMultiChainLoading(networkMode !== "mainnet");
    }
    const update = () => {
      if (lastMultiChainMode !== null && lastMultiChainMode !== networkMode) {
        lastMultiChainSnapshot = null;
        lastMultiChainMode = networkMode;
      }
      const snap = walletUserId ? getPersistedWalletSnapshot(walletUserId, networkMode) : null;
      setPersistedSnapshot(snap);
      // Hydrate the chain rows from the persisted last-known snapshot whenever memory lacks
      // those chains. The hero already uses this snapshot for its total, but the rows only
      // read the in-memory module snapshot - so every cold page load skeletoned rows (and
      // held the hero total hostage to the multichain loading flag) even though perfectly
      // good last-known values sat in localStorage. Live SSE payloads still overwrite
      // per-chain the moment they land; this is strictly a pre-paint display baseline.
      const seed = seedMultichainFromPersisted(lastMultiChainSnapshot, snap?.multichain);
      if (seed) {
        lastMultiChainSnapshot = seed;
        lastMultiChainMode = networkMode;
        if (walletUserId && Object.keys(seed).length > 0) {
          lastMultiChainUserId = walletUserId;
        }
      }
      const baseline = seed ?? lastMultiChainSnapshot;
      if (baseline && Object.keys(baseline).length > 0) {
        const cleanBaseline = sanitizeMultichainForMode(networkMode, baseline);
        setMultiChainBalances((current) => {
          const cur = modeChanged ? {} : sanitizeMultichainForMode(networkMode, current);
          if (cur === cleanBaseline) return cur;
          const merged = { ...cleanBaseline, ...cur };
          return Object.keys(merged).length > Object.keys(cur).length ? merged : cur;
        });
        if (networkMode === "mainnet" || Object.keys(cleanBaseline).length > 1) {
          setIsMultiChainLoading(false);
        }
      }
    };
    update();
    return subscribePersistedWalletSnapshots(update);
  }, [walletUserId, networkMode]);

  const displayRemote = useMemo(() => {
    if (remote.status !== "ready" || remote.data.wallet?.unconfigured !== true) return remote;
    return { ...remote, data: { ...remote.data, wallet: null } };
  }, [remote]);

  // Cookie-blocked extension frames (and testnet views whose SSE stream has not opened yet)
  // hydrate non-primary chain rows through one silent, single-flight POST /api/wallet/refresh
  // per mount and per network-mode switch - never a poll.
  const lastFrameHydrateModeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!effectiveEnabled || !includeMultiChain) return;
    if (!isExtensionFrameContext() && (networkMode !== "testnet" || streamOpen)) return;
    if (lastFrameHydrateModeRef.current === networkMode) return;
    lastFrameHydrateModeRef.current = networkMode;
    void refreshBalances({ silent: true, auto: true });
  }, [effectiveEnabled, includeMultiChain, networkMode, refreshBalances]);

  // "Syncing balance..." can never hang: the multichain flag settles when the wallet request
  // fails, when a ready payload arrives on a mode that emits no `multichain` leg worth waiting
  // for (mainnet emits it inline; a null wallet has nothing to wait on), or at the latest when
  // MULTICHAIN_SETTLE_TIMEOUT_MS elapses while the wallet request is already settled.
  useEffect(() => {
    if (!effectiveEnabled || !subscribeStream || !walletRequestSettled || !isMultiChainLoading) return;
    const timer = setTimeout(() => setIsMultiChainLoading(false), MULTICHAIN_SETTLE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [effectiveEnabled, subscribeStream, walletRequestSettled, isMultiChainLoading]);

  const effectiveMultiChainLoading =
    isMultiChainLoading &&
    !(
      remote.status === "failed" ||
      (remote.status === "ready" && (networkMode === "mainnet" || remote.data.wallet === null))
    );

  const forceReload = useCallback(() => {
    rearmWalletAutoRetry();
    invalidateApiCache("/api/wallet");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WALLET_FETCH_TIMEOUT_MS);
    void fetch("/api/wallet?force=1", {
      credentials: "include",
      cache: "no-store",
      headers: networkModeHeaders(),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          reload();
          return;
        }
        const raw: unknown = await res.json().catch(() => null);
        const parsed = walletResponse.safeParse(raw);
        if (parsed.success && isWalletPayloadForMode(parsed.data, readNetworkMode())) {
          acceptApiDataFresh("/api/wallet", walletFreshnessOf, parsed.data);
          set(parsed.data);
        } else {
          reload();
        }
      })
      .catch(() => {
        reload();
      })
      .finally(() => {
        clearTimeout(timer);
      });
  }, [reload, set]);

  return {
    remote: displayRemote,
    reload: reloadAll,
    forceReload,
    isAutoRetrying,
    refreshBalances,
    isRefreshing,
    set,
    multiChainBalances,
    isMultiChainLoading: effectiveMultiChainLoading,
    unreadNotifications,
    // Last-known-good persisted display state for the current mode, or null on first-ever
    // load. Rendered with a syncing pill whenever live data is absent so a transient failure
    // never shows $0.00.
    persistedSnapshot,
  };
}
