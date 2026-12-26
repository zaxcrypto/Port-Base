"use client";

import { isConfirming } from "@/lib/submission";
import { pendingBase, rememberBase } from "@/components/base-submission";
import { usePathname } from "next/navigation";
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { dedupedJsonMeta } from "@/lib/api/shared-fetch";
import { decimalString } from "@/lib/decimal-string";
import {
  APP_LOCK_EVENT,
  APP_LOCK_EXTERNAL_EVENT,
  isSharedAppLockBlocked,
  parseSharedAppLockState,
  readSharedAppLockState,
} from "@/lib/app-lock-state";
import { fetchWithMfaStepUp } from "@/lib/mfa-step-up-bus";
import { ApiError } from "@/lib/api/client";
import { type Approval, useApproval } from "@/lib/use-approval";
import { FloatingApprovalSheet } from "@/components/floating-approval-sheet";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { isLandingDemoPath } from "@/features/landing-demo/paths";
import { canAutoReadVaults, createVaultReadGate } from "@/lib/vault-read-gate";
import { networkModeHeaders } from "@/lib/network-mode-client";
import { TOKENIZED_STOCKS_CHANGED_EVENT } from "@/lib/tokenized-stocks";
import { dispatchNotificationsChanged } from "@/lib/use-notifications";
import { suppressNextDepositToast } from "@/lib/use-live-wallet";
import {
  getActiveUserId,
  onActiveUserChange,
  onClientStateReset,
  purgeLegacyUnscopedKeys,
  readUserScopedJson,
  removeUserScopedKey,
  writeUserScopedJson,
} from "@/lib/client-state-reset";
import { useNetworkMode } from "@/lib/network-mode-client";
import {
  MOCK_VAULTS,
  INITIAL_USER_POSITIONS,
  INITIAL_CLAIMABLE_REWARDS,
  INITIAL_TRANSACTIONS,
  INITIAL_WALLET_BALANCE,
} from "./mock-data";
import { vaultNetTotals } from "./vault-net-worth";
import type {
  Vault,
  BorrowMarket,
  UserBorrowPosition,
  UserVaultPosition,
  ClaimableReward,
  VaultTransaction,
} from "./types";

export type VaultActionResult = {
  success: false; pending: true; userOpHash?: string; demoRef: ""; txHash?: never; explorerUrl?: never;
} | {
  success: boolean; pending?: false;
  demoRef: string;
  /** Live mainnet mode: the confirmed Base transaction hash. */
  txHash?: string;
  explorerUrl?: string | null;
}

interface VaultContextType {
  vaults: Vault[];
  borrowMarkets: BorrowMarket[];
  positions: UserVaultPosition[];
  borrowPositions: UserBorrowPosition[];
  claimableRewards: ClaimableReward[];
  transactions: VaultTransaction[];
  walletUsdcBalance: number;
  stockBalances: Record<string, number>;
  marketsLoading: boolean;
  marketsUnavailable: boolean;
  /** False while no live state (fetch or last-known-good snapshot) has been seen yet. */
  stateReady: boolean;
  retryMarkets: () => void;
  /**
   * One-shot load for surfaces outside `/vaults` (DeFi tab, drawers): still gated on
   * mainnet, signed-in, app-lock, demo paths and the refusal cooldown; the reads
   * dedupe via the shared in-flight cache.
   */
  requestVaultData: (opts?: { force?: boolean }) => void;
  totalDeposited: number;
  totalPositionValue: number;
  totalEarnings: number;
  averageApy: number;
  totalCollateralUsd: number;
  totalBorrowedUsd: number;
  netWorthUsd: number;
  activePositionsCount: number;
  deposit: (vaultId: string, amount: number, gasRoute?: string) => Promise<VaultActionResult>;
  withdraw: (
    vaultId: string,
    amount: number,
    isFull?: boolean,
    gasRoute?: string
  ) => Promise<VaultActionResult>;
  borrow: (marketId: string, collateralShares: number, borrowUsdc: number, gasRoute?: string) => Promise<VaultActionResult>;
  repay: (positionId: string, repayUsdc: number, isFull?: boolean, gasRoute?: string) => Promise<VaultActionResult>;
  claimReward: (rewardId: string) => Promise<VaultActionResult>;
  claimAllRewards: () => Promise<VaultActionResult>;
  resetDemoState: () => void;
}

interface VaultStateResponse {
  positions: UserVaultPosition[];
  borrowPositions: UserBorrowPosition[];
  claimableRewards: ClaimableReward[];
  transactions: VaultTransaction[];
  walletUsdcBalance: number;
  stockBalances: Record<string, number>;
}

const EMPTY_LIVE_STATE: VaultStateResponse = {
  positions: [],
  borrowPositions: [],
  claimableRewards: [],
  transactions: [],
  walletUsdcBalance: 0,
  stockBalances: {},
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Cheap change-detector for the position set, used by the post-action refetch retry. */
function liveStateSignature(state: VaultStateResponse): string {
  const earn = state.positions.map((p) => `${p.vaultId}:${p.currentValueUsdc}`).join(",");
  const borrow = state.borrowPositions.map((p) => `${p.marketId}:${p.borrowedUsdc}:${p.collateralShares}`).join(",");
  return `${earn}|${borrow}`;
}

function notifyBalancesChanged(opts?: { suppressDepositToast?: boolean }) {
  if (opts?.suppressDepositToast) suppressNextDepositToast();
  try {
    window.dispatchEvent(new Event(TOKENIZED_STOCKS_CHANGED_EVENT));
  } catch {
    // non-browser contexts
  }
}

const VAULT_STORAGE_SUFFIX = "vault_state";

interface PersistedVaultState {
  positions: UserVaultPosition[];
  walletUsdcBalance: number;
  claimableRewards: ClaimableReward[];
  transactions: VaultTransaction[];
  /** Live-rail snapshot fields (mainnet only): hydrated stale-while-revalidate on mount. */
  savedAt?: number;
  borrowPositions?: UserBorrowPosition[];
  stockBalances?: Record<string, number>;
  liveVaults?: Vault[];
  liveBorrowMarkets?: BorrowMarket[];
}

/** A persisted live snapshot is only trusted for display while it is fresh. */
const LIVE_SNAPSHOT_TTL_MS = 24 * 60 * 60_000;

const VaultContext = createContext<VaultContextType | null>(null);

const MAINNET_MARKETS_CACHE_TTL_MS = 60_000;

// One gate for every provider instance in the tab: a refused read (401/403/423/429) silences the automatic
// reads for a minute instead of re-firing on each mount, remount or re-render.
const vaultReadGate = createVaultReadGate();

// Base Morpho market metadata is public and non-user-specific, so a short module-level
// SWR cache lets /vaults remount instantly on mainnet while quietly revalidating.
let cachedMainnetMarkets: { vaults: Vault[]; borrowMarkets: BorrowMarket[]; fetchedAt: number } | null = null;

function freshMainnetMarketsCache() {
  return cachedMainnetMarkets && Date.now() - cachedMainnetMarkets.fetchedAt < MAINNET_MARKETS_CACHE_TTL_MS
    ? cachedMainnetMarkets
    : null;
}

export function VaultProvider({ children }: { children: React.ReactNode }) {
  const [activeUserId, setActiveUserId] = useState<string | null>(() => getActiveUserId());
  // Shared client App Lock state: while the lock is engaged the provider must not auto-read vaults
  // (the server answers 423). SSR-safe default false keeps hydration markup identical.
  const [appLockBlocked, setAppLockBlocked] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return isSharedAppLockBlocked(readSharedAppLockState(), Date.now());
  });
  // The live client store via useSyncExternalStore: SSR hydration snaps straight to the real
  // networkMode on mount, so a mainnet client never renders one frame of testnet vaults.
  const [networkMode] = useNetworkMode();
  const isMainnet = networkMode === "mainnet";
  const storageSuffix = `${VAULT_STORAGE_SUFFIX}:${networkMode}`;
  const [positions, setPositions] = useState<UserVaultPosition[]>(INITIAL_USER_POSITIONS);
  const [walletUsdcBalance, setWalletUsdcBalance] = useState<number>(INITIAL_WALLET_BALANCE);
  const [claimableRewards, setClaimableRewards] = useState<ClaimableReward[]>(INITIAL_CLAIMABLE_REWARDS);
  const [transactions, setTransactions] = useState<VaultTransaction[]>(INITIAL_TRANSACTIONS);

  // Live mainnet state: Base MetaMorpho markets + on-chain positions from /api/vaults/*.
  const [liveVaults, setLiveVaults] = useState<Vault[]>(() => freshMainnetMarketsCache()?.vaults ?? []);
  const [liveBorrowMarkets, setLiveBorrowMarkets] = useState<BorrowMarket[]>(
    () => freshMainnetMarketsCache()?.borrowMarkets ?? [],
  );
  const [liveState, setLiveState] = useState<VaultStateResponse>(EMPTY_LIVE_STATE);
  const [liveStateLoaded, setLiveStateLoaded] = useState(false);
  const [marketsLoading, setMarketsLoading] = useState(false);
  const [marketsUnavailable, setMarketsUnavailable] = useState(false);
  const liveVaultsRef = useRef(liveVaults);
  const liveStateRef = useRef(liveState);
  const applyLiveState = useCallback((next: VaultStateResponse) => {
    liveStateRef.current = next;
    setLiveState(next);
    setLiveStateLoaded(true);
  }, []);

  useEffect(() => {
    liveVaultsRef.current = liveVaults;
  }, [liveVaults]);

  const refreshMarkets = useCallback(async (opts?: { manual?: boolean }) => {
    if (!opts?.manual && vaultReadGate.blocked()) return;
    setMarketsLoading(true);
    try {
      const { status, data } = await dedupedJsonMeta<{ vaults?: Vault[]; borrowMarkets?: BorrowMarket[] }>("/api/vaults/markets");
      vaultReadGate.note(status);
      if (status < 200 || status >= 300 || !data) throw new Error(`Vault markets ${status}`);
      const body = data;
      if (Array.isArray(body.vaults) && body.vaults.length > 0) {
        setLiveVaults(body.vaults);
        liveVaultsRef.current = body.vaults;
        cachedMainnetMarkets = {
          vaults: body.vaults,
          borrowMarkets: Array.isArray(body.borrowMarkets) ? body.borrowMarkets : [],
          fetchedAt: Date.now(),
        };
        setMarketsUnavailable(false);
      } else {
        setMarketsUnavailable(liveVaultsRef.current.length === 0);
      }
      if (Array.isArray(body.borrowMarkets)) setLiveBorrowMarkets(body.borrowMarkets);
    } catch {
      setMarketsUnavailable(liveVaultsRef.current.length === 0);
    } finally {
      setMarketsLoading(false);
    }
  }, []);

  const retryMarkets = useCallback(() => {
    // An explicit tap on Retry always goes to the network, even inside a refusal cooldown.
    vaultReadGate.reset();
    void refreshMarkets({ manual: true });
  }, [refreshMarkets]);

  const refreshLiveState = useCallback(async (opts?: { manual?: boolean }) => {
    if (!opts?.manual && vaultReadGate.blocked()) return;
    try {
      const { status, data } = await dedupedJsonMeta<VaultStateResponse>("/api/vaults/state");
      vaultReadGate.note(status);
      // A failure (5xx/refusal/network) never overwrites the last-known-good state.
      if (status >= 200 && status < 300 && data) applyLiveState(data);
    } catch {
      // Empty until the action API responds.
    }
  }, [applyLiveState]);

  // A new auth context (account switch, unlock/lock, mode switch) lifts a refusal cooldown and re-reads once.
  const [readEpoch, setReadEpoch] = useState(0);
  const lastVaultHomeRequestKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const onContextChange = () => {
      vaultReadGate.reset();
      lastVaultHomeRequestKeyRef.current = null;
      setReadEpoch((n) => n + 1);
    };
    // App Lock updates are frequent; only one that lands during a refusal cooldown (e.g. the 423 of a locked
    // session) can change the answer, so every other update is ignored.
    const onLockEvent = () => {
      if (vaultReadGate.blocked()) onContextChange();
    };
    const onLockState = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      const parsed =
        typeof detail === "string"
          ? parseSharedAppLockState(detail)
          : typeof detail === "object" && detail !== null
            ? parseSharedAppLockState(JSON.stringify(detail))
            : null;
      if (parsed) setAppLockBlocked(isSharedAppLockBlocked(parsed, Date.now()));
    };
    window.addEventListener(APP_LOCK_EVENT, onLockEvent);
    window.addEventListener(APP_LOCK_EVENT, onLockState);
    window.addEventListener(APP_LOCK_EXTERNAL_EVENT, onLockState);
    const unsubUser = onActiveUserChange(onContextChange);
    return () => {
      window.removeEventListener(APP_LOCK_EVENT, onLockEvent);
      window.removeEventListener(APP_LOCK_EVENT, onLockState);
      window.removeEventListener(APP_LOCK_EXTERNAL_EVENT, onLockState);
      unsubUser();
    };
  }, []);

  const pathname = usePathname();
  const onVaultsRoute = pathname?.startsWith("/vaults") === true;
  const requestVaultData = useCallback((opts?: { force?: boolean }) => {
    if (!isMainnet || !activeUserId || appLockBlocked) {
      lastVaultHomeRequestKeyRef.current = null;
      return;
    }
    if (pathname && isLandingDemoPath(pathname)) return;
    if (opts?.force) {
      vaultReadGate.reset();
      lastVaultHomeRequestKeyRef.current = null;
      void refreshMarkets({ manual: true });
      void refreshLiveState({ manual: true });
      return;
    }
    if (vaultReadGate.blocked()) return;
    const requestKey = `${activeUserId}:${readEpoch}:mainnet`;
    if (lastVaultHomeRequestKeyRef.current === requestKey) return;
    lastVaultHomeRequestKeyRef.current = requestKey;
    void refreshMarkets();
    void refreshLiveState();
  }, [isMainnet, activeUserId, appLockBlocked, pathname, readEpoch, refreshMarkets, refreshLiveState]);
  const autoRead = canAutoReadVaults({ isMainnet, userId: activeUserId, pathname, appLockBlocked, onVaultsRoute });
  useEffect(() => {
    if (!autoRead || vaultReadGate.blocked()) return;
    const t = setTimeout(() => {
      void refreshMarkets();
      void refreshLiveState();
    }, 0);
    return () => clearTimeout(t);
  }, [autoRead, readEpoch, refreshMarkets, refreshLiveState]);

  const onAnotherSite = useOnAnotherSite();
  const vaultApprover = useApproval({ passkeyOnly: onAnotherSite });

  const postAction = useCallback(async (payload: Record<string, unknown>, approval: Approval | null = null): Promise<VaultActionResult> => {
    const owner = getActiveUserId();
    if (networkMode === "mainnet" && payload.idempotencyKey && (!owner || pendingBase("vault"))) {
      throw new Error("Check the pending vault action before submitting.");
    }
    suppressNextDepositToast(30_000);
    const res = await fetchWithMfaStepUp(
      "/api/vaults/action",
      {
        method: "POST",
        headers: networkModeHeaders({ "content-type": "application/json" }, networkMode),
        body: JSON.stringify({ ...payload, ...(approval ?? {}) }),
      },
      "vault",
      "Confirm Vault Action",
    );
    const body = (await res.json().catch(() => null)) as
      | { ok?: boolean; userOpHash?: string; demoRef?: string; txHash?: string; explorerUrl?: string; state?: VaultStateResponse; error?: { code?: string; message?: string } | string; message?: string }
      | null;
    if (res.ok && isConfirming(res.status, body)) {
      rememberBase("vault", owner, { idempotencyKey: String(payload.idempotencyKey), userOpHash: body?.userOpHash });
      return { success: false, pending: true, userOpHash: body?.userOpHash, demoRef: "" };
    }
    if (!res.ok || !body?.ok) {
      const message =
        typeof body?.error === "object" && body.error?.message ? body.error.message :
        typeof body?.error === "string" ? body.error :
        body?.message ??
        "Vault action failed";
      const code = typeof body?.error === "object" && body.error?.code ? body.error.code : "INTERNAL";
      throw new ApiError(res.status, code as ApiError["code"], message);
    }
    if (body.state) {
      applyLiveState(body.state);
    } else {
      // The confirmed tx can outrun the RPC/indexer read behind /api/vaults/state, so
      // refetch a few times until the position set actually changes (bounded, and a
      // refusal stops it immediately - no polling loop).
      const before = liveStateSignature(liveStateRef.current);
      for (let attempt = 0; attempt < 3; attempt++) {
        await refreshLiveState({ manual: true });
        if (liveStateSignature(liveStateRef.current) !== before) break;
        if (vaultReadGate.blocked()) break;
        if (attempt < 2) await sleep(1_500);
      }
    }
    notifyBalancesChanged({ suppressDepositToast: true });
    dispatchNotificationsChanged();
    return { success: true, demoRef: body.txHash ?? body.demoRef ?? "", txHash: body.txHash, explorerUrl: body.explorerUrl ?? null };
  }, [refreshLiveState, applyLiveState, networkMode]);

  // Every live vault action needs a fresh approval (passkey/PIN/password) bound to the exact
  // action - the same FloatingApprovalSheet flow the gateway deposit and send wizard use.
  const liveDeposit = useCallback(
    async (vaultId: string, amount: number, gasRoute?: string) => {
      const vault = liveVaults.find((v) => v.id === vaultId);
      const idempotencyKey = crypto.randomUUID();
      return vaultApprover.run(
        { type: "transfer", kind: "vault", chain: "base", recipient: vaultId, amount: decimalString(amount, 6), idempotencyKey },
        (approval) =>
          postAction({
            ...(gasRoute ? { gasRoute } : {}),
            action: "deposit",
            vaultId,
            vaultName: vault?.name ?? vaultId,
            apy: vault?.apy ?? 0,
            amount,
            idempotencyKey,
            ...(onAnotherSite ? { onAnotherSite: true } : {}),
          }, approval),
      );
    },
    [postAction, liveVaults, vaultApprover, onAnotherSite],
  );

  const liveWithdraw = useCallback(
    async (vaultId: string, amount: number, isFull = false, gasRoute?: string) => {
      const idempotencyKey = crypto.randomUUID();
      return vaultApprover.run(
        { type: "transfer", kind: "vault", chain: "base", recipient: vaultId, amount: decimalString(amount, 6), idempotencyKey },
        (approval) =>
          postAction({ action: "withdraw", vaultId, amount, isFull, idempotencyKey, ...(gasRoute ? { gasRoute } : {}), ...(onAnotherSite ? { onAnotherSite: true } : {}) }, approval),
      );
    },
    [postAction, vaultApprover, onAnotherSite],
  );

  const liveBorrow = useCallback(
    async (marketId: string, collateralShares: number, borrowUsdc: number, gasRoute?: string) => {
      const market = liveBorrowMarkets.find((m) => m.id === marketId);
      if (!market) throw new Error("Borrow market not found");
      const idempotencyKey = crypto.randomUUID();
      return vaultApprover.run(
        { type: "transfer", kind: "vault", chain: "base", recipient: marketId, amount: decimalString(borrowUsdc, 6), idempotencyKey },
        (approval) =>
          postAction({ action: "borrow", market, collateralShares, borrowUsdc, idempotencyKey, ...(gasRoute ? { gasRoute } : {}), ...(onAnotherSite ? { onAnotherSite: true } : {}) }, approval),
      );
    },
    [postAction, liveBorrowMarkets, vaultApprover, onAnotherSite],
  );

  const liveRepay = useCallback(
    async (positionId: string, repayUsdc: number, isFull = false, gasRoute?: string) => {
      const idempotencyKey = crypto.randomUUID();
      return vaultApprover.run(
        { type: "transfer", kind: "vault", chain: "base", recipient: positionId, amount: decimalString(repayUsdc, 6), idempotencyKey },
        (approval) =>
          postAction({ action: "repay", positionId, repayUsdc, isFull, idempotencyKey, ...(gasRoute ? { gasRoute } : {}), ...(onAnotherSite ? { onAnotherSite: true } : {}) }, approval),
      );
    },
    [postAction, vaultApprover, onAnotherSite],
  );

  // A mid-session mode switch lifts any refusal cooldown and re-reads once, so the new mode's
  // markets and positions fetch immediately instead of sitting behind the prior mode's gate.
  const prevNetworkModeRef = useRef(networkMode);
  useEffect(() => {
    if (prevNetworkModeRef.current === networkMode) return;
    prevNetworkModeRef.current = networkMode;
    vaultReadGate.reset();
    setReadEpoch((n) => n + 1);
  }, [networkMode]);

  useEffect(() => {
    purgeLegacyUnscopedKeys();
    const hydrateForUser = (uid: string | null) => {
      setActiveUserId(uid);
      if (isMainnet) {
        // Live rail: hydrate from the persisted last-known-good snapshot (fresh entries only),
        // then the background revalidate replaces it - no blank cards, no zero flash.
        const saved = uid ? readUserScopedJson<PersistedVaultState>(uid, storageSuffix) : null;
        const fresh = saved && typeof saved.savedAt === "number" && Date.now() - saved.savedAt < LIVE_SNAPSHOT_TTL_MS;
        if (fresh && saved) {
          applyLiveState({
            positions: Array.isArray(saved.positions) ? saved.positions : [],
            borrowPositions: Array.isArray(saved.borrowPositions) ? saved.borrowPositions : [],
            claimableRewards: Array.isArray(saved.claimableRewards) ? saved.claimableRewards : [],
            transactions: Array.isArray(saved.transactions) ? saved.transactions : [],
            walletUsdcBalance:
              typeof saved.walletUsdcBalance === "number" && Number.isFinite(saved.walletUsdcBalance)
                ? saved.walletUsdcBalance
                : 0,
            stockBalances: saved.stockBalances && typeof saved.stockBalances === "object" ? saved.stockBalances : {},
          });
          if (Array.isArray(saved.liveVaults) && saved.liveVaults.length > 0 && liveVaultsRef.current.length === 0) {
            setLiveVaults(saved.liveVaults);
            liveVaultsRef.current = saved.liveVaults;
          }
          if (Array.isArray(saved.liveBorrowMarkets) && saved.liveBorrowMarkets.length > 0) {
            setLiveBorrowMarkets(saved.liveBorrowMarkets);
          }
        } else {
          applyLiveState(EMPTY_LIVE_STATE);
          setLiveStateLoaded(false);
        }
        setPositions(INITIAL_USER_POSITIONS);
        setWalletUsdcBalance(INITIAL_WALLET_BALANCE);
        setClaimableRewards(INITIAL_CLAIMABLE_REWARDS);
        setTransactions(INITIAL_TRANSACTIONS);
        return;
      }
      if (!uid) {
        setPositions(INITIAL_USER_POSITIONS);
        setWalletUsdcBalance(INITIAL_WALLET_BALANCE);
        setClaimableRewards(INITIAL_CLAIMABLE_REWARDS);
        setTransactions(INITIAL_TRANSACTIONS);
        return;
      }
      const saved = readUserScopedJson<PersistedVaultState>(uid, storageSuffix);
      if (!saved) {
        setPositions(INITIAL_USER_POSITIONS);
        setWalletUsdcBalance(INITIAL_WALLET_BALANCE);
        setClaimableRewards(INITIAL_CLAIMABLE_REWARDS);
        setTransactions(INITIAL_TRANSACTIONS);
        return;
      }
      setPositions(Array.isArray(saved.positions) ? saved.positions : INITIAL_USER_POSITIONS);
      setWalletUsdcBalance(
        typeof saved.walletUsdcBalance === "number" && Number.isFinite(saved.walletUsdcBalance)
          ? saved.walletUsdcBalance
          : INITIAL_WALLET_BALANCE,
      );
      setClaimableRewards(
        Array.isArray(saved.claimableRewards) ? saved.claimableRewards : INITIAL_CLAIMABLE_REWARDS,
      );
      setTransactions(Array.isArray(saved.transactions) ? saved.transactions : INITIAL_TRANSACTIONS);
    };

    const initialUid = getActiveUserId();
    if (initialUid) {
      queueMicrotask(() => hydrateForUser(initialUid));
    }

    const unsubUser = onActiveUserChange(hydrateForUser);
    const unsubReset = onClientStateReset(() => {
      cachedMainnetMarkets = null;
      applyLiveState(EMPTY_LIVE_STATE);
      setLiveStateLoaded(false);
      setLiveVaults([]);
      setLiveBorrowMarkets([]);
      setPositions(INITIAL_USER_POSITIONS);
      setWalletUsdcBalance(INITIAL_WALLET_BALANCE);
      setClaimableRewards(INITIAL_CLAIMABLE_REWARDS);
      setTransactions(INITIAL_TRANSACTIONS);
    });
    return () => {
      unsubUser();
      unsubReset();
    };
  }, [storageSuffix, isMainnet, applyLiveState]);

  // Save to user-scoped localStorage when state updates. On mainnet the persisted entry is
  // the live last-known-good snapshot (written only after a real read landed, so an empty
  // initial state can never clobber a good cache); on testnet it is the demo state.
  useEffect(() => {
    if (!activeUserId) return;
    if (isMainnet) {
      if (!liveStateLoaded) return;
      writeUserScopedJson<PersistedVaultState>(activeUserId, storageSuffix, {
        savedAt: Date.now(),
        positions: liveState.positions,
        borrowPositions: liveState.borrowPositions,
        walletUsdcBalance: liveState.walletUsdcBalance,
        claimableRewards: liveState.claimableRewards,
        transactions: liveState.transactions,
        stockBalances: liveState.stockBalances,
        liveVaults,
        liveBorrowMarkets,
      });
      return;
    }
    writeUserScopedJson<PersistedVaultState>(activeUserId, storageSuffix, {
      savedAt: Date.now(),
      positions,
      walletUsdcBalance,
      claimableRewards,
      transactions,
    });
  }, [activeUserId, isMainnet, storageSuffix, positions, walletUsdcBalance, claimableRewards, transactions, liveState, liveStateLoaded, liveVaults, liveBorrowMarkets]);

  // Computed metrics (pure aggregation in vault-net-worth.ts so it stays unit-testable).
  const effectivePositions = isMainnet ? liveState.positions : positions;
  // Borrow positions exist only on the live Base Mainnet rail (Morpho Blue against B20 collateral).
  const effectiveBorrows = isMainnet ? liveState.borrowPositions : [];
  const effectiveBorrowMarkets = isMainnet ? liveBorrowMarkets : [];
  const {
    totalDeposited,
    totalPositionValue,
    totalEarnings,
    totalCollateralUsd,
    totalBorrowedUsd,
    netWorthUsd,
    activePositionsCount,
  } = vaultNetTotals(effectivePositions, effectiveBorrows, effectiveBorrowMarkets);
  // stateReady: on mainnet wait for the first live read or a hydrated snapshot before
  // rendering real cards; when borrow positions exist, also wait for collateral market prices
  // so debt is never subtracted while collateral value is still missing.
  const needsBorrowPrices = isMainnet && liveState.borrowPositions.length > 0 && liveBorrowMarkets.length === 0 && !marketsUnavailable;
  const stateReady = !isMainnet || (liveStateLoaded && !needsBorrowPrices);

  const averageApy =
    effectivePositions.length > 0 && totalPositionValue > 0
      ? effectivePositions.reduce((acc, pos) => acc + pos.apy * pos.currentValueUsdc, 0) / totalPositionValue
      : 5.06;

  // Simulate Deposit
  const deposit = async (
    vaultId: string,
    amount: number,
    gasRoute?: string
  ): Promise<VaultActionResult> => {
    if (isMainnet) return liveDeposit(vaultId, amount, gasRoute);
    const vault = MOCK_VAULTS.find((v) => v.id === vaultId);
    if (!vault) throw new Error("Vault not found");
    if (amount <= 0 || amount > walletUsdcBalance) throw new Error("Invalid deposit amount");

    // Deduct from wallet balance
    setWalletUsdcBalance((prev) => Math.max(0, prev - amount));

    // Update or create user position
    const demoRef = `DEMO-DEP-${Math.floor(100000 + Math.random() * 900000)}`;
    const nowStr = new Date().toISOString().replace("T", " ").substring(0, 16);

    setPositions((prev) => {
      const existing = prev.find((p) => p.vaultId === vaultId);
      if (existing) {
        return prev.map((p) => {
          if (p.vaultId !== vaultId) return p;
          const newDeposited = p.depositedUsdc + amount;
          const newCurrent = p.currentValueUsdc + amount;
          const newShares = p.shares + amount * 0.98;
          return {
            ...p,
            depositedUsdc: Number(newDeposited.toFixed(2)),
            currentValueUsdc: Number(newCurrent.toFixed(2)),
            shares: Number(newShares.toFixed(2)),
          };
        });
      }

      const newPos: UserVaultPosition = {
        vaultId: vault.id,
        vaultName: vault.name,
        protocol: "Morpho",
        protocolIcon: "/brand/tokens/morpho.svg",
        network: vault.network,
        depositedUsdc: Number(amount.toFixed(2)),
        currentValueUsdc: Number(amount.toFixed(2)),
        shares: Number((amount * 0.98).toFixed(2)),
        unrealizedProfitUsdc: 0.0,
        depositDate: nowStr.split(" ")[0],
        apy: vault.apy,
        walletProvider: "circle",
      };
      return [newPos, ...prev];
    });

    // Record transaction
    const newTx: VaultTransaction = {
      id: `tx-${Date.now()}`,
      type: "deposit",
      vaultId: vault.id,
      vaultName: vault.name,
      amount,
      asset: "USDC",
      date: nowStr,
      status: "completed",
      demoRef,
    };
    setTransactions((prev) => [newTx, ...prev]);

    return { success: true, demoRef };
  };

  // Simulate Withdraw
  const withdraw = async (
    vaultId: string,
    amount: number,
    isFull = false,
    gasRoute?: string
  ): Promise<VaultActionResult> => {
    if (isMainnet) return liveWithdraw(vaultId, amount, isFull, gasRoute);
    const existing = positions.find((p) => p.vaultId === vaultId);
    if (!existing) throw new Error("Position not found");

    const withdrawAmount = isFull ? existing.currentValueUsdc : Math.min(amount, existing.currentValueUsdc);
    if (withdrawAmount <= 0) throw new Error("Invalid withdrawal amount");

    // Add back to wallet balance
    setWalletUsdcBalance((prev) => Number((prev + withdrawAmount).toFixed(2)));

    // Update position
    const demoRef = `DEMO-WTH-${Math.floor(100000 + Math.random() * 900000)}`;
    const nowStr = new Date().toISOString().replace("T", " ").substring(0, 16);

    setPositions((prev) => {
      return prev
        .map((p) => {
          if (p.vaultId !== vaultId) return p;
          const newCurrent = Math.max(0, p.currentValueUsdc - withdrawAmount);
          const ratio = p.currentValueUsdc > 0 ? newCurrent / p.currentValueUsdc : 0;
          return {
            ...p,
            currentValueUsdc: Number(newCurrent.toFixed(2)),
            depositedUsdc: Number((p.depositedUsdc * ratio).toFixed(2)),
            shares: Number((p.shares * ratio).toFixed(2)),
            unrealizedProfitUsdc: Number((p.unrealizedProfitUsdc * ratio).toFixed(2)),
          };
        })
        .filter((p) => p.currentValueUsdc > 0);
    });

    // Record transaction
    const newTx: VaultTransaction = {
      id: `tx-${Date.now()}`,
      type: "withdraw",
      vaultId: existing.vaultId,
      vaultName: existing.vaultName,
      amount: withdrawAmount,
      asset: "USDC",
      date: nowStr,
      status: "completed",
      demoRef,
    };
    setTransactions((prev) => [newTx, ...prev]);

    return { success: true, demoRef };
  };

  // Simulate Claim Reward
  const claimReward = async (
    rewardId: string
  ): Promise<VaultActionResult> => {
    if (isMainnet) return postAction({ action: "claimReward", rewardId });
    const target = claimableRewards.find((r) => r.id === rewardId && r.status === "claimable");
    if (!target) throw new Error("Reward not found or already claimed");

    const demoRef = `DEMO-CLM-${Math.floor(100000 + Math.random() * 900000)}`;
    const nowStr = new Date().toISOString().replace("T", " ").substring(0, 16);

    setClaimableRewards((prev) =>
      prev.map((r) => (r.id === rewardId ? { ...r, status: "claimed" } : r))
    );

    const newTx: VaultTransaction = {
      id: `tx-${Date.now()}`,
      type: "claim",
      vaultId: target.vaultId,
      vaultName: target.vaultName,
      amount: target.amount,
      asset: target.token,
      date: nowStr,
      status: "completed",
      demoRef,
    };
    setTransactions((prev) => [newTx, ...prev]);

    return { success: true, demoRef };
  };

  const claimAllRewards = async (): Promise<VaultActionResult> => {
    if (isMainnet) return postAction({ action: "claimAllRewards" });
    const claimables = claimableRewards.filter((r) => r.status === "claimable");
    if (claimables.length === 0) throw new Error("No claimable rewards");

    const demoRef = `DEMO-CLM-ALL-${Math.floor(100000 + Math.random() * 900000)}`;
    const nowStr = new Date().toISOString().replace("T", " ").substring(0, 16);

    setClaimableRewards((prev) => prev.map((r) => ({ ...r, status: "claimed" })));

    const newTxs: VaultTransaction[] = claimables.map((target) => ({
      id: `tx-${Date.now()}-${target.id}`,
      type: "claim",
      vaultId: target.vaultId,
      vaultName: target.vaultName,
      amount: target.amount,
      asset: target.token,
      date: nowStr,
      status: "completed",
      demoRef,
    }));
    setTransactions((prev) => [...newTxs, ...prev]);

    return { success: true, demoRef };
  };

  const borrow = async (
    marketId: string,
    collateralShares: number,
    borrowUsdc: number,
    gasRoute?: string
  ): Promise<VaultActionResult> => {
    if (isMainnet) return liveBorrow(marketId, collateralShares, borrowUsdc, gasRoute);
    return { success: false, demoRef: "" };
  };

  const repay = async (
    positionId: string,
    repayUsdc: number,
    isFull = false,
    gasRoute?: string
  ): Promise<VaultActionResult> => {
    if (isMainnet) return liveRepay(positionId, repayUsdc, isFull, gasRoute);
    return { success: false, demoRef: "" };
  };

  const resetDemoState = () => {
    if (isMainnet) {
      void postAction({ action: "reset" }).catch(() => {});
      return;
    }
    setPositions(INITIAL_USER_POSITIONS);
    setWalletUsdcBalance(INITIAL_WALLET_BALANCE);
    setClaimableRewards(INITIAL_CLAIMABLE_REWARDS);
    setTransactions(INITIAL_TRANSACTIONS);
    removeUserScopedKey(activeUserId, storageSuffix);
    purgeLegacyUnscopedKeys();
  };

  return (
    <VaultContext.Provider
      value={{
        // Demo vault state is testnet-only: on mainnet every list and balance is empty so
        // mock data can never masquerade as live mainnet balances.
        vaults: isMainnet ? liveVaults : MOCK_VAULTS,
        borrowMarkets: isMainnet ? liveBorrowMarkets : [],
        positions: isMainnet ? liveState.positions : positions,
        borrowPositions: isMainnet ? liveState.borrowPositions : [],
        claimableRewards: isMainnet ? liveState.claimableRewards : claimableRewards,
        transactions: isMainnet ? liveState.transactions : transactions,
        walletUsdcBalance: isMainnet ? liveState.walletUsdcBalance : walletUsdcBalance,
        stockBalances: isMainnet ? liveState.stockBalances : {},
        marketsLoading: isMainnet && marketsLoading,
        marketsUnavailable: isMainnet && marketsUnavailable,
        stateReady,
        retryMarkets,
        requestVaultData,
        totalDeposited,
        totalPositionValue,
        totalEarnings,
        averageApy,
        totalCollateralUsd,
        totalBorrowedUsd,
        netWorthUsd,
        activePositionsCount,
        deposit,
        withdraw,
        borrow,
        repay,
        claimReward,
        claimAllRewards,
        resetDemoState,
      }}
    >
      {children}
      <FloatingApprovalSheet approver={vaultApprover} />
    </VaultContext.Provider>
  );
}

export function useVaults(): VaultContextType {
  const context = useContext(VaultContext);
  if (!context) {
    throw new Error("useVaults must be used within a VaultProvider");
  }
  return context;
}

