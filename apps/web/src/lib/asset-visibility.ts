"use client";

import { useCallback, useSyncExternalStore } from "react";
import { getActiveUserId, onActiveUserChange } from "@/lib/active-user";
import { scopedUserKey } from "@/lib/user-scoped-key";

/**
 * Asset visibility preferences: which portfolio rows the user has explicitly chosen to show or
 * hide, layered over the catalog's default enablement.
 *
 * Keys are namespaced so a stock symbol can never collide with a testnet chain id:
 *   `asset:<SYMBOL>` - mainnet assets (stocks keyed by canonical B20 ticker, ETH; USDC pinned)
 *   `chain:<chainId>` - testnet chain rows (USDC-per-chain)
 *
 * Resolution is tri-state:
 *   1. an explicit user override (shown or hidden) always wins
 *   2. otherwise the catalog's defaultEnabled applies (Tier 1 on, Tier 2/3 off)
 *   3. callers without catalog context pass defaultEnabled=true, matching the legacy behavior
 *
 * Hidden means: the row does not render, its value does not count toward the hero total, and
 * (for tokenized stocks) the price/balance fetch itself skips the asset so hidden positions are
 * never requested at all. The store is user-scoped localStorage and a same-tab custom event
 * keeps every mounted consumer in sync.
 */
export const ASSET_VISIBILITY_CHANGED_EVENT = "fazer:asset-visibility-changed";

const VISIBILITY_PREFS_SUFFIX = "hidden-assets";

/**
 * One-time normalization for keys written before the catalog went canonical: seed-era rows keyed
 * stocks by their bare or legacy tickers (`asset:TSLA`, `asset:SPACEX`); the catalog keys them by
 * canonical B20 symbol (`asset:TSLAc`, `asset:SPCXc`). Rewriting at read time means an existing
 * user's hide/show choices survive the migration exactly.
 */
const LEGACY_STOCK_KEY_MAP = new Map<string, string>([
  ["asset:NFLX", "asset:NFLXC"], ["asset:META", "asset:METAC"], ["asset:COIN", "asset:COINC"],
  ["asset:AMZN", "asset:AMZNC"], ["asset:NVDA", "asset:NVDAC"], ["asset:AAPL", "asset:AAPLC"],
  ["asset:MCD", "asset:MCDC"], ["asset:MSFT", "asset:MSFTC"], ["asset:TSLA", "asset:TSLAC"],
  ["asset:SPACEX", "asset:SPCXC"], ["asset:SPCX", "asset:SPCXC"], ["asset:GOOGL", "asset:GOOGLC"],
  ["asset:CRCL", "asset:CRCLC"], ["asset:SNDK", "asset:SNDKC"],
]);

function normalizeVisibilityKey(key: string): string {
  return LEGACY_STOCK_KEY_MAP.get(key) ?? key;
}

function normalizeSet(keys: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const key of keys) out.add(normalizeVisibilityKey(key));
  return out;
}

/** The mainnet settlement asset is the wallet itself: hiding it would make the hero meaningless. */
const ALWAYS_VISIBLE_KEYS = new Set(["asset:USDC"]);

export function assetVisibilityKeyForAsset(symbol: string): string {
  // Uppercase by design: the key is a case-insensitive asset identity (canonical B20 tickers
  // differ from bare ones only by the trailing c, which survives uppercasing), so a user can
  // never end up with split preferences across casing variants of the same asset.
  return `asset:${symbol.trim().toUpperCase()}`;
}

export function assetVisibilityKeyForChain(chainId: string): string {
  return `chain:${chainId.trim().toLowerCase()}`;
}

export function isVisibilityLocked(key: string): boolean {
  return ALWAYS_VISIBLE_KEYS.has(key);
}

export interface VisibilityPrefs {
  hidden: ReadonlySet<string>;
  shown: ReadonlySet<string>;
}

const EMPTY_SET: Set<string> = new Set();
const EMPTY_PREFS: VisibilityPrefs = { hidden: EMPTY_SET, shown: EMPTY_SET };

let snapshotCache: { userId: string | null; raw: string | null; prefs: VisibilityPrefs } | null = null;

function asStringSet(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set();
  return new Set(value.filter((entry): entry is string => typeof entry === "string"));
}

function parsePrefsRaw(raw: string | null): VisibilityPrefs {
  if (!raw) return EMPTY_PREFS;
  try {
    const parsed = JSON.parse(raw) as unknown;
    // Legacy shape: a bare array of hidden keys, written before tri-state prefs existed.
    if (Array.isArray(parsed)) {
      const hidden = normalizeSet(asStringSet(parsed));
      return hidden.size === 0 ? EMPTY_PREFS : { hidden, shown: EMPTY_SET };
    }
    if (parsed && typeof parsed === "object") {
      const obj = parsed as { hidden?: unknown; shown?: unknown };
      const hidden = normalizeSet(asStringSet(obj.hidden));
      const shown = normalizeSet(asStringSet(obj.shown));
      if (hidden.size === 0 && shown.size === 0) return EMPTY_PREFS;
      return { hidden, shown };
    }
    return EMPTY_PREFS;
  } catch {
    return EMPTY_PREFS;
  }
}

function readVisibilityPrefs(userId: string | null): VisibilityPrefs {
  if (!userId || typeof window === "undefined") return EMPTY_PREFS;
  const raw = window.localStorage.getItem(scopedUserKey(userId, VISIBILITY_PREFS_SUFFIX));
  if (snapshotCache && snapshotCache.userId === userId && snapshotCache.raw === raw) {
    return snapshotCache.prefs;
  }
  const prefs = parsePrefsRaw(raw);
  snapshotCache = { userId, raw, prefs };
  return prefs;
}

function writeVisibilityPrefs(userId: string, prefs: VisibilityPrefs): void {
  snapshotCache = null;
  try {
    window.localStorage.setItem(
      scopedUserKey(userId, VISIBILITY_PREFS_SUFFIX),
      JSON.stringify({ hidden: [...prefs.hidden], shown: [...prefs.shown] }),
    );
  } catch {
    // best-effort persistence
  }
}

function emitVisibilityChanged(): void {
  window.dispatchEvent(new Event(ASSET_VISIBILITY_CHANGED_EVENT));
}

/**
 * Resolves one key's effective visibility for the active user: explicit override first, catalog
 * default otherwise. Locked keys are always visible regardless of either.
 */
export function resolveAssetVisibility(key: string, defaultEnabled: boolean, prefs?: VisibilityPrefs): boolean {
  if (isVisibilityLocked(key)) return true;
  const store = prefs ?? readVisibilityPrefs(getActiveUserId());
  if (store.hidden.has(key)) return false;
  if (store.shown.has(key)) return true;
  return defaultEnabled;
}

/**
 * Flips one key's effective visibility for the active user, persisting the explicit override so
 * it survives catalog default changes and reloads.
 */
export function toggleAssetVisibility(key: string, defaultEnabled = true): void {
  if (isVisibilityLocked(key)) return;
  const userId = getActiveUserId();
  if (!userId) return;
  const prefs = readVisibilityPrefs(userId);
  const currentlyVisible = resolveAssetVisibility(key, defaultEnabled, prefs);
  const hidden = new Set(prefs.hidden);
  const shown = new Set(prefs.shown);
  hidden.delete(key);
  shown.delete(key);
  if (currentlyVisible) {
    hidden.add(key);
  } else {
    shown.add(key);
  }
  writeVisibilityPrefs(userId, { hidden, shown });
  emitVisibilityChanged();
}

/** Legacy helper: true when a key is explicitly hidden (chain rows predate the tri-state store). */
export function isAssetHiddenKey(key: string): boolean {
  return readVisibilityPrefs(getActiveUserId()).hidden.has(key);
}

/**
 * React binding over the visibility store. Re-reads when the active user switches and when any
 * consumer toggles a key, so the portfolio rows, the hero total and the manage drawer never drift.
 */
export function useAssetVisibility() {
  const subscribe = useCallback((onStoreChange: () => void) => {
    const offUser = onActiveUserChange(onStoreChange);
    const onChanged = () => onStoreChange();
    window.addEventListener(ASSET_VISIBILITY_CHANGED_EVENT, onChanged);
    return () => {
      offUser();
      window.removeEventListener(ASSET_VISIBILITY_CHANGED_EVENT, onChanged);
    };
  }, []);
  const prefs = useSyncExternalStore(
    subscribe,
    () => readVisibilityPrefs(getActiveUserId()),
    () => EMPTY_PREFS,
  );
  const isVisible = useCallback(
    (key: string, defaultEnabled = true) => resolveAssetVisibility(key, defaultEnabled, prefs),
    [prefs],
  );
  // Legacy chain-row surface: chains are always default-visible, so hidden-only reads stay exact.
  const isHidden = useCallback((key: string) => prefs.hidden.has(key), [prefs]);
  const toggle = useCallback((key: string, defaultEnabled = true) => toggleAssetVisibility(key, defaultEnabled), []);
  return { prefs, isVisible, isHidden, toggle };
}

/** Test-time reset helper: clears the active user's prefs without touching other users. */
export function clearHiddenAssetsForActiveUser(): void {
  const userId = getActiveUserId();
  if (!userId || typeof window === "undefined") return;
  snapshotCache = null;
  window.localStorage.removeItem(scopedUserKey(userId, VISIBILITY_PREFS_SUFFIX));
  emitVisibilityChanged();
}
