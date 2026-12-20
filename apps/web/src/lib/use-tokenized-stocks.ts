"use client";

import { useCallback, useEffect, useState } from "react";
import { getActiveUserId, onActiveUserChange } from "@/lib/active-user";
import { dedupedJsonMeta, invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { APP_LOCK_EVENT } from "@/lib/app-lock-state";
import { appLockBlocksLiveReads } from "@/lib/use-live-wallet";
import { scopedUserKey } from "@/lib/user-scoped-key";
import { assetVisibilityKeyForAsset, useAssetVisibility } from "@/lib/asset-visibility";
import { useTokenizedStockCatalog } from "@/lib/use-tokenized-stock-catalog";
import { TOKENIZED_STOCKS_CHANGED_EVENT, type TokenizedStocksResponse } from "./tokenized-stocks";

const STOCKS_SNAPSHOT_SUFFIX = "base-stocks-snapshot";
const STOCKS_URL = "/api/tokenized-stocks";
// Several surfaces mount this hook at once; a shared in-flight read plus a short TTL collapses
// them into one request. The CHANGED event invalidates before reloading so post-mutation reads stay fresh.
const STOCKS_SHARED_TTL_MS = Infinity;

type StocksSnapshot = { userId: string; data: TokenizedStocksResponse; savedAt: number };

function readStocksSnapshot(userId: string | null): TokenizedStocksResponse | null {
  if (!userId || typeof window === "undefined") return null;
  const key = scopedUserKey(userId, STOCKS_SNAPSHOT_SUFFIX);
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StocksSnapshot> | null;
    if (!parsed || parsed.userId !== userId || typeof parsed.data !== "object" || parsed.data === null) {
      window.localStorage.removeItem(key);
      return null;
    }
    return parsed.data;
  } catch {
    window.localStorage.removeItem(key);
    return null;
  }
}

function writeStocksSnapshot(userId: string, data: TokenizedStocksResponse): void {
  try {
    window.localStorage.setItem(
      scopedUserKey(userId, STOCKS_SNAPSHOT_SUFFIX),
      JSON.stringify({ userId, data, savedAt: Date.now() } satisfies StocksSnapshot),
    );
  } catch {
    // best-effort snapshot
  }
}

const EMPTY_STOCKS_RESPONSE: TokenizedStocksResponse = { stocks: [], totalUsdValue: 0, asOf: "" };

/**
 * `respectVisibility` is the portfolio's privacy gate: the manage-assets hidden set travels with
 * the request as `?symbols=`, so hidden stocks are never priced or balance-read at all. Explicit
 * money flows (send/swap) keep the default unfiltered read - hiding is a display preference, it
 * must never block moving funds.
 */
export function useTokenizedStocks(enabled = true, respectVisibility = false) {
  const [userId, setUserId] = useState<string | null>(() => getActiveUserId());
  const { isVisible } = useAssetVisibility();
  const catalogHook = useTokenizedStockCatalog(enabled && respectVisibility);
  // The privacy gate resolves against the validated catalog, not the static seeds: Tier 1 rows
  // default on, Tier 2/3 stay off unless the user showed them, and an explicit override always
  // wins. While the catalog is still loading the request simply waits - an absent filter would
  // leak hidden positions, an empty one would blank the portfolio, so neither is acceptable.
  const catalogPending = respectVisibility && catalogHook.loading && catalogHook.entries.length === 0;
  const symbolsParam = respectVisibility
    ? catalogPending
      ? null
      : catalogHook.entries
          .filter((entry) => entry.contractAddress)
          .filter((entry) => isVisible(assetVisibilityKeyForAsset(entry.symbol), entry.defaultEnabled))
          .map((entry) => entry.symbol)
          .join(",")
    : null;
  // `userId` rides inside the state so one account's stocks can never render for another:
  // after an account switch `state.userId !== userId` hides the previous payload until the
  // new user's fetch (or their own scoped snapshot) lands.
  const [state, setState] = useState<{ userId: string | null; data: TokenizedStocksResponse | null; error: boolean }>(
    () => {
      const uid = getActiveUserId();
      return { userId: uid, data: enabled && uid ? readStocksSnapshot(uid) : null, error: false };
    },
  );

  useEffect(() => onActiveUserChange(setUserId), []);

  const reload = useCallback(async () => {
    if (!enabled || !userId) return;
    // Locked sessions get a 423 on every protected read; wait for the unlock event instead.
    if (appLockBlocksLiveReads()) return;
    if (catalogPending) return;
    if (symbolsParam !== null && symbolsParam.length === 0) {
      // Every stock hidden: no request fires at all - the strongest form of the privacy gate.
      setState({ userId, data: EMPTY_STOCKS_RESPONSE, error: false });
      return;
    }
    const url = symbolsParam === null ? STOCKS_URL : `${STOCKS_URL}?symbols=${encodeURIComponent(symbolsParam)}`;
    try {
      const { status, data: fresh } = await dedupedJsonMeta<TokenizedStocksResponse>(url, {
        ttlMs: STOCKS_SHARED_TTL_MS,
        timeoutMs: 8_000,
      });
      if (status < 200 || status >= 300 || !fresh) throw new Error(String(status));
      writeStocksSnapshot(userId, fresh);
      setState({ userId, data: fresh, error: false });
    } catch {
      setState((current) => ({
        userId,
        data: (current.userId === userId ? current.data : null) ?? readStocksSnapshot(userId),
        error: true,
      }));
    }
  }, [enabled, userId, symbolsParam, catalogPending]);

  useEffect(() => {
    if (!enabled || !userId) return;
    const timer = window.setTimeout(() => {
      // Hydrate the new user's own scoped snapshot (or nothing) on account switch, then fetch.
      setState((current) =>
        current.userId === userId
          ? current
          : { userId, data: readStocksSnapshot(userId), error: false },
      );
      void reload();
    }, 0);
    const listener = () => {
      invalidateSharedFetch(STOCKS_URL, { dropInflight: true });
      void reload();
    };
    window.addEventListener(TOKENIZED_STOCKS_CHANGED_EVENT, listener);
    // Fires for every shared lock-state write; the reload itself no-ops while still blocked, so an
    // unlock edge resumes the read and a lock edge costs nothing.
    const onAppLockEvent = () => void reload();
    window.addEventListener(APP_LOCK_EVENT, onAppLockEvent);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(TOKENIZED_STOCKS_CHANGED_EVENT, listener);
      window.removeEventListener(APP_LOCK_EVENT, onAppLockEvent);
    };
  }, [enabled, userId, reload]);

  const data = state.userId === userId ? state.data : null;
  const error = state.userId === userId && state.error;
  const loading = enabled && userId !== null && data === null && !error;

  return { data, stocks: data?.stocks ?? [], totalUsdValue: data?.totalUsdValue ?? 0, loading, error, reload };
}
