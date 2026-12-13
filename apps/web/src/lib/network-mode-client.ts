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

export function writeNetworkMode(input: unknown, opts?: { remote?: boolean }): NetworkMode {
  const mode = parseNetworkMode(input);
  if (typeof window === "undefined") return mode;
  // Only genuine local writes move the clock: remote-applied values are the worker's own state
  // echoing back and must never count as fresher local intent.
  if (!opts?.remote) lastLocalWriteAt = Date.now();
  if (mode !== readNetworkMode()) {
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
  if (!opts?.remote) writeReporter?.(mode, Date.now());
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
        if ((mode === "mainnet" || mode === "testnet") && mode !== readNetworkMode()) {
          try {
            window.localStorage.setItem(NETWORK_MODE_STORAGE_KEY, mode);
          } catch {
            // Ignore storage failures and still notify listeners.
          }
          emitLocal(false, 0);
        }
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
