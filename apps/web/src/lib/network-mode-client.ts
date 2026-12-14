"use client";

import { useSyncExternalStore } from "react";
import { isPinnedExtensionOrigin } from "./fazer-extension-ids";
import { NETWORK_MODE_HEADER, defaultNetworkMode, parseNetworkMode, type NetworkMode } from "./network-mode";

export const NETWORK_MODE_STORAGE_KEY = "fazer:network_mode";
export const NETWORK_MODE_CHANNEL = "fazer:network-mode";
const NETWORK_MODE_EVENT = "fazer:network-mode-changed";

type Listener = () => void;
const listeners = new Set<Listener>();
let channel: BroadcastChannel | null = null;

function emitLocal(intent: boolean, at: number) {
  for (const listener of listeners) listener();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(NETWORK_MODE_EVENT, { detail: { intent, at } }));
  }
}

function broadcast(mode: NetworkMode) {
  try {
    if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
    channel ??= new BroadcastChannel(NETWORK_MODE_CHANNEL);
    channel.postMessage({ networkMode: mode });
  } catch {
    // The storage event below is the compatibility fallback.
  }
}

/** The selected mode. Anything missing or corrupted falls back to the configured product default. */
export function readNetworkMode(): NetworkMode {
  if (typeof window === "undefined") return defaultNetworkMode();
  try {
    return parseNetworkMode(window.localStorage.getItem(NETWORK_MODE_STORAGE_KEY));
  } catch {
    return defaultNetworkMode();
  }
}

export function networkModeHeaders(init?: HeadersInit, explicitMode?: NetworkMode): Headers {
  const headers = new Headers(init);
  headers.set(NETWORK_MODE_HEADER, explicitMode ?? readNetworkMode());
  return headers;
}

/**
 * Epoch milliseconds of the newest local write in this tab (0 when nothing was written yet).
 * Boot hydration compares it against the moment the session fetch started, so a preference the
 * server read before the user toggled can never overwrite the newer local choice.
 */
let lastLocalWriteAt = 0;

/** Epoch ms of the newest local write in this tab; 0 while nothing was written this page load. */
export function lastNetworkModeLocalWriteAt(): number {
  return lastLocalWriteAt;
}

/**
 * Reporter for genuine user writes: surfaces that bridge the mode elsewhere (the extension
 * worker when this page runs inside its iframe) register exactly one sink here. Writes applied
 * FROM a remote source pass `{ remote: true }` so adopted values never echo back as intents.
 */
type NetworkModeWriteReporter = (mode: NetworkMode, at: number) => void;
let writeReporter: NetworkModeWriteReporter | null = null;
export function setNetworkModeWriteReporter(reporter: NetworkModeWriteReporter | null): void {
  writeReporter = reporter;
}

/**
 * In-flight mutation lock. While a user toggle's server persist is in flight - plus a short
 * settle window after it lands - remote-applied writes are dropped wholesale: any opposing mode
 * arriving inside that window is a stale echo of the pre-toggle state by construction (server
 * preference read before the PUT, worker state pushed before the intent commit), and letting it
 * land reverts the optimistic write, which re-fires every sync effect downstream - the seed of
 * the mainnet/testnet ping-pong. Genuine newer remote intents re-arrive after the window because
 * worker state pushes repeat on every commit, so nothing legitimate is lost.
 */
let mutationLockUntil = 0;

/** Begins the mutation lock for a user-initiated mode persist; pairs with endNetworkModeMutation. */
export function beginNetworkModeMutation(): void {
  mutationLockUntil = Number.POSITIVE_INFINITY;
}

/** Releases the mutation lock after a settle window during which in-flight stale echoes drain. */
export function endNetworkModeMutation(settleMs = 1_500): void {
  mutationLockUntil = Date.now() + Math.max(0, settleMs);
}

/** Test hook: remaining mutation-lock deadline, for regression assertions. */
export function networkModeMutationLockUntil(): number {
  return mutationLockUntil;
}

/**
 * Oscillation circuit breaker. A legitimate mode change sequence - a user toggle plus its
 * cross-surface convergence, or two rapid account-switch hydrations - never needs more than two
 * value flips inside one second. An echo loop, by contrast, only sustains itself through constant
 * back-and-forth flipping. Remote writes that would flip the value while two or more flips have
 * already landed inside the rolling window are therefore dropped: convergence traffic passes
 * freely, starvation is guaranteed for any ping-pong no matter which plane feeds it, and the
 * window draining always re-admits the first legitimate push afterwards.
 */
const FLIP_WINDOW_MS = 1_000;
const FLIP_BREAKER_THRESHOLD = 2;
const flipTimes: number[] = [];

function noteFlip(now: number): void {
  flipTimes.push(now);
  while (flipTimes.length > 0 && now - (flipTimes[0] ?? 0) >= FLIP_WINDOW_MS) flipTimes.shift();
}

function remoteFlipBlocked(now: number): boolean {
  while (flipTimes.length > 0 && now - (flipTimes[0] ?? 0) >= FLIP_WINDOW_MS) flipTimes.shift();
  return flipTimes.length >= FLIP_BREAKER_THRESHOLD;
}

/** Monotonic count of actual mode value changes in this page load; oscillation telemetry for tests. */
let modeFlipCount = 0;
export function networkModeFlipCount(): number {
  return modeFlipCount;
}

export function writeNetworkMode(input: unknown, opts?: { remote?: boolean }): NetworkMode {
  const mode = parseNetworkMode(input);
  if (typeof window === "undefined") return mode;
  const changed = mode !== readNetworkMode();
  if (opts?.remote && changed) {
    const now = Date.now();
    // The mutation lock and the flip breaker apply only to value-CHANGING remote writes; a
    // same-value application is already a no-op below and needs no arbitration.
    if (now < mutationLockUntil) return readNetworkMode();
    if (remoteFlipBlocked(now)) return readNetworkMode();
  }
  if (changed) {
    // Only genuine local writes move the clock: remote-applied values are the worker's own state
    // echoing back and must never count as fresher local intent. Redundant same-value writes move
    // nothing either: re-stamping on them would defeat every freshness comparison downstream.
    if (!opts?.remote) lastLocalWriteAt = Date.now();
    noteFlip(Date.now());
    modeFlipCount += 1;
    try {
      window.localStorage.setItem(NETWORK_MODE_STORAGE_KEY, mode);
    } catch {
      // Private browsing can refuse storage; the in-memory event still switches this tab.
    }
    // Remote-applied writes never broadcast: every same-origin surface gets its own worker push,
    // and a rebroadcast here would be mistaken for a fresh local intent elsewhere.
    if (!opts?.remote) broadcast(mode);
    emitLocal(!opts?.remote, Date.now());
  }
  // The reporter fires only on real value changes: a redundant same-value write carries no new
  // intent, and re-posting one would re-stamp the worker's arbitration clock for nothing.
  if (!opts?.remote && changed) writeReporter?.(mode, Date.now());
  return mode;
}

/** The user id boot hydration already applied the server preference for in this page load. */
let hydratedForUserId: string | null = null;

/**
 * Applies the server-persisted network mode preference once per user per page load, so every
 * authenticated surface boots in the environment the account actually selected instead of whatever
 * this browser's localStorage happens to hold. The server value is authoritative, with one exception:
 * a local write newer than `fetchStartedAt` (the user toggled while the session fetch was in flight)
 * always wins. A same-value preference applies silently without emitting a change, so subscribers
 * such as use-live-wallet reload only when the environment truly switches.
 */
/**
 * Whether the extension worker bridges mode state for this browser surface: true for top-level
 * tabs the content script marked, and for the framed web app inside the panel/float/popup. When
 * true the worker's intent record is the fresher authority and server-preference reads must not
 * be applied over it - the worker already incorporates them on its own cold start.
 */
export function extensionWorkerBridgesMode(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof document !== "undefined" && document.documentElement?.dataset?.fazerExtensionSync === "1") return true;
  return window.parent !== window && isPinnedExtensionOrigin(window.location?.ancestorOrigins?.[0]);
}

export function hydrateNetworkModeFromServer(userId: string, mode: unknown, fetchStartedAt: number): void {
  if (typeof window === "undefined") return;
  if (hydratedForUserId === userId) return;
  hydratedForUserId = userId;
  if (lastLocalWriteAt > fetchStartedAt) return;
  if (extensionWorkerBridgesMode()) return;
  const parsed = parseNetworkMode(mode);
  if (parsed !== readNetworkMode()) writeNetworkMode(parsed, { remote: true });
}

/**
 * Drops the once-per-page-load hydration marker. Sign-out wipes the localStorage key along with
 * every other piece of client state, so a later sign-in within the same page load - even of the
 * same account - must hydrate afresh.
 */
export function resetNetworkModeHydration(): void {
  hydratedForUserId = null;
  lastLocalWriteAt = 0;
  // The mode key itself is wiped on sign-out, so the sync guards reset with it: a lingering
  // mutation lock or a half-full flip window must never carry into the next sign-in's hydration.
  mutationLockUntil = 0;
  flipTimes.length = 0;
}

export function subscribeNetworkMode(listener: Listener): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== NETWORK_MODE_STORAGE_KEY) return;
    listener();
  };
  if (typeof window !== "undefined") {
    window.addEventListener(NETWORK_MODE_EVENT, listener);
    window.addEventListener("storage", onStorage);
    if (typeof BroadcastChannel !== "undefined") {
      channel ??= new BroadcastChannel(NETWORK_MODE_CHANNEL);
      channel.onmessage = (event) => {
        const mode = (event.data as { networkMode?: unknown } | null)?.networkMode;
        // Cross-tab echoes are remote-originated sync, not local intent: they funnel through the
        // same chokepoint as worker pushes so the mutation lock and flip embargo cover every
        // non-user write path, and they never rebroadcast or report back.
        if (mode === "mainnet" || mode === "testnet") writeNetworkMode(mode, { remote: true });
      };
    }
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener(NETWORK_MODE_EVENT, listener);
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function useNetworkMode(): [NetworkMode, (mode: NetworkMode) => void] {
  const mode = useSyncExternalStore(subscribeNetworkMode, readNetworkMode, () => defaultNetworkMode());
  return [mode, writeNetworkMode];
}
