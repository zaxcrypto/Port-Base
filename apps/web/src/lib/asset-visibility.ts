"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { getActiveUserId, onActiveUserChange } from "@/lib/active-user";
import { scopedUserKey } from "@/lib/user-scoped-key";

const ASSET_VISIBILITY_API = "/api/settings/asset-visibility";

let hydratedUserId: string | null = null;
let hydratingUserId: string | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSave: { userId: string; prefs: VisibilityPrefs } | null = null;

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

function serializePrefs(prefs: VisibilityPrefs): string {
  return JSON.stringify({ hidden: [...prefs.hidden].sort(), shown: [...prefs.shown].sort() });
}

function scheduleServerSave(userId: string, prefs: VisibilityPrefs): void {
  if (typeof window === "undefined" || typeof fetch !== "function" || typeof window.setTimeout !== "function") return;
  pendingSave = { userId, prefs };
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const job = pendingSave;
    pendingSave = null;
    if (!job || getActiveUserId() !== job.userId) return;
    void fetch(ASSET_VISIBILITY_API, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hidden: [...job.prefs.hidden], shown: [...job.prefs.shown] }),
    }).catch(() => {
      // Local cache still holds the user's choice; next toggle or session retries.
    });
  }, 250);
}

/**
 * Hydrates the active user's visibility prefs from `/api/settings/asset-visibility` once per
 * user per page session so enabled/hidden stocks stay synced across devices and restarts.
 * If the server has never stored prefs yet (`null`) and localStorage already has overrides,
 * pushes them up once to migrate existing users seamlessly.
 */
export async function syncAssetVisibilityFromServer(userId: string | null = getActiveUserId()): Promise<void> {
  if (!userId || typeof window === "undefined" || typeof fetch !== "function") return;
  if (hydratedUserId === userId || hydratingUserId === userId) return;
  hydratingUserId = userId;
  try {
    const res = await fetch(ASSET_VISIBILITY_API, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json().catch(() => null)) as { prefs?: { hidden?: unknown; shown?: unknown } | null } | null;
    if (!data || getActiveUserId() !== userId) return;
    hydratedUserId = userId;
    if (data.prefs === null || data.prefs === undefined) {
      const local = readVisibilityPrefs(userId);
      if (local.hidden.size > 0 || local.shown.size > 0) {
        scheduleServerSave(userId, local);
      }
      return;
    }
    const serverPrefs: VisibilityPrefs = {
      hidden: normalizeSet(asStringSet(data.prefs.hidden)),
      shown: normalizeSet(asStringSet(data.prefs.shown)),
    };
    const local = readVisibilityPrefs(userId);
    if (serializePrefs(local) !== serializePrefs(serverPrefs)) {
      writeVisibilityPrefs(userId, serverPrefs);
      emitVisibilityChanged();
    }
  } catch {
    // Offline or transient error: keep localStorage cache intact and retry on next mount.
  } finally {
    if (hydratingUserId === userId) hydratingUserId = null;
  }
}

/**
 * Flips one key's effective visibility for the active user, persisting the explicit override in
 * both localStorage (instant UI) and the server database (cross-device sync).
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
  const next = { hidden, shown };
  writeVisibilityPrefs(userId, next);
  emitVisibilityChanged();
  scheduleServerSave(userId, next);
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
  useEffect(() => {
    const uid = getActiveUserId();
    if (uid) void syncAssetVisibilityFromServer(uid);
    return onActiveUserChange((nextUserId) => {
      if (nextUserId) void syncAssetVisibilityFromServer(nextUserId);
    });
  }, []);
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
  if (hydratedUserId === userId) hydratedUserId = null;
  if (hydratingUserId === userId) hydratingUserId = null;
  if (saveTimer !== null && pendingSave?.userId === userId) {
    clearTimeout(saveTimer);
    saveTimer = null;
    pendingSave = null;
  }
  window.localStorage.removeItem(scopedUserKey(userId, VISIBILITY_PREFS_SUFFIX));
  emitVisibilityChanged();
}
