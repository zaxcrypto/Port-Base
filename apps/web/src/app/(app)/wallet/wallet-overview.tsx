"use client";

import { RotateCw } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Amount } from "@/components/amount";
import { toast } from "@/components/dynamic-island-toast";
import { Skeleton } from "@/components/ui/skeleton";
import type { TokenRowSwipe } from "@/components/token-chain-list";
import type { EvmChainId } from "@/app/(app)/send/send-wizard";
import type { ParsedPaymentQr } from "@/lib/qr-parser";
import { useSession } from "@/components/session";
import { meResponse } from "@/lib/api/contract";
import { useApi } from "@/lib/api/use-api";
import { useSelfProfileData } from "@/features/profile/use-self-profile";
import { useLazyMount } from "@/lib/use-lazy-mount";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { useVaults } from "@/features/vaults/vault-context";
import { assetVisibilityKeyForAsset, assetVisibilityKeyForChain, useAssetVisibility } from "@/lib/asset-visibility";
import { useTokenizedStocks } from "@/lib/use-tokenized-stocks";
import {
  allowedMultichainIdsForMode,
  portfolioHeroTotal,
  resolveWalletDisplay,
  resolveWalletLiveTotal,
  sanitizeMultichainForMode,
} from "@/lib/wallet-display-state";
import { primaryChainIdForMode } from "@/lib/chain";
import { useNetworkMode } from "@/lib/network-mode-client";
import { usePullToRefresh, type PullRefreshOutcome } from "@/lib/use-pull-to-refresh";
import { WalletHeroCard } from "./wallet-hero-card";

const SendDrawer = dynamic(
  () => import("@/components/send-drawer").then((m) => m.SendDrawer),
  { ssr: false },
);
const ClaimDrawer = dynamic(
  () => import("@/components/claim-drawer").then((m) => m.ClaimDrawer),
  { ssr: false },
);
const ReceiveDrawer = dynamic(
  () => import("@/components/receive-drawer").then((m) => m.ReceiveDrawer),
  { ssr: false },
);
const QrScannerOverlay = dynamic(
  () => import("@/components/qr-scanner-overlay").then((m) => m.QrScannerOverlay),
  { ssr: false },
);
const NotificationsDrawer = dynamic(
  () => import("@/components/notifications-drawer").then((m) => m.NotificationsDrawer),
  { ssr: false },
);
const UserProfileDrawer = dynamic(
  () => import("@/components/user-profile-drawer").then((m) => m.UserProfileDrawer),
  { ssr: false },
);

/**
 * The balance and address, from `GET /api/wallet` + live SSE stream on Arc Testnet.
 *
 * Mobile collapsing header: `scrollRef` is the page's scroll container and `rootRef` the shared
 * ancestor the `--hero-h` spacer var is written to. A passive scroll listener updates a single
 * `--collapse` custom property (0→1 over COLLAPSE_DISTANCE px) inside requestAnimationFrame, no
 * React state per frame, and every animated part is a `calc(var(--collapse) * …)` transform or the
 * card's clip-path, so it tracks the finger 1:1 without layout work. Geometry vars (--bal-dy,
 * --nav-dy, --clip-max) come from offsetTop/offsetHeight, which ignore transforms.
 */
export function WalletOverview({
  scrollRef,
  rootRef,
  swipeSend = null,
  swipeReceive = null,
  externalSheetOpen = false,
}: {
  scrollRef?: RefObject<HTMLDivElement | null>;
  rootRef?: RefObject<HTMLDivElement | null>;
  /** iPhone-style row swipe intents, owned by the shell because the rows live in the sibling
   * tabs subtree: a fresh object identity opens the matching drawer exactly once, preselected. */
  swipeSend?: TokenRowSwipe | null;
  swipeReceive?: TokenRowSwipe | null;
  externalSheetOpen?: boolean;
}) {
  const { remote, reload, forceReload, isAutoRetrying, refreshBalances, isRefreshing, multiChainBalances, isMultiChainLoading, unreadNotifications, persistedSnapshot } =
    useLiveWallet({
      notifyOnDeposit: true,
    });
  const { session } = useSession();
  const sessionUser = session.status === "signed-in" ? session.user : null;

  const [isSendOpen, setIsSendOpen] = useState(false);
  const [isClaimOpen, setIsClaimOpen] = useState(false);
  const [isReceiveOpen, setIsReceiveOpen] = useState(false);
  const [isScanOpen, setIsScanOpen] = useState(false);
  const [scannedQr, setScannedQr] = useState<ParsedPaymentQr | null>(null);
  const [sendPreset, setSendPreset] = useState<{
    asset: string | null;
    chain: EvmChainId | "solana" | null;
  } | null>(null);
  const [receiveEmblem, setReceiveEmblem] = useState<{ icon: string; alt: string } | null>(null);

  // Consume exactly-once swipe intents from the shell with React's adjust-state-during-render
  // pattern: every swipe creates a fresh object identity, so comparing against the last consumed
  // intent fires exactly once per swipe and repeated swipes of the same row still re-fire.
  // Mainnet rows carry an asset symbol (USDC/ETH/a live stock); testnet rows carry the
  // settlement chain (every row is USDC, so the chain is the meaningful preselection).
  const [consumedSwipeSend, setConsumedSwipeSend] = useState<TokenRowSwipe | null>(null);
  if (swipeSend && swipeSend !== consumedSwipeSend) {
    setConsumedSwipeSend(swipeSend);
    setScannedQr(null);
    setSendPreset({
      asset: swipeSend.chain === null ? swipeSend.symbol : null,
      chain: (swipeSend.chain as EvmChainId | "solana" | null) ?? null,
    });
    setIsSendOpen(true);
  }

  const [consumedSwipeReceive, setConsumedSwipeReceive] = useState<TokenRowSwipe | null>(null);
  if (swipeReceive && swipeReceive !== consumedSwipeReceive) {
    setConsumedSwipeReceive(swipeReceive);
    setReceiveEmblem({ icon: swipeReceive.icon, alt: swipeReceive.symbol });
    setIsReceiveOpen(true);
  }
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const renderSend = useLazyMount(isSendOpen);
  const renderClaim = useLazyMount(isClaimOpen);
  const renderReceive = useLazyMount(isReceiveOpen);
  const renderScan = useLazyMount(isScanOpen);
  const renderProfile = useLazyMount(isProfileOpen);
  const renderNotifications = useLazyMount(isNotificationsOpen);
  const selfProfile = useSelfProfileData(isProfileOpen);

  // Close transient hero drawers when Next.js 16 <Activity> hides /wallet so returning stays clean.
  useLayoutEffect(() => {
    return () => {
      setIsSendOpen(false);
      setIsClaimOpen(false);
      setIsReceiveOpen(false);
      setIsScanOpen(false);
      setIsProfileOpen(false);
      setIsNotificationsOpen(false);
    };
  }, []);

  // Native-feeling pull-to-refresh on the mobile/TMA scroll container (desktop uses the
  // xl-only refresh icon + SSE/fallback auto-sync). Frozen while any sheet is open.
  const pullIndicatorRef = useRef<HTMLDivElement>(null);
  const pullIconRef = useRef<HTMLSpanElement>(null);
  const internalScrollRef = useRef<HTMLDivElement>(null);
  const anySheetOpen =
    isSendOpen ||
    isClaimOpen ||
    isReceiveOpen ||
    isScanOpen ||
    isProfileOpen ||
    isNotificationsOpen ||
    externalSheetOpen;
  const reportRefreshToast = useCallback((status: "start" | PullRefreshOutcome) => {
    const id = "manual-wallet-refresh";
    if (status === "start") {
      toast.loading("Syncing balance...", { id, duration: 20_000 });
    } else if (status === "refreshed") {
      toast.success("Balance updated", { id, duration: 2200 });
    } else if (status === "up-to-date") {
      toast("Balance is up to date", { id, duration: 2000 });
    } else if (status === "busy") {
      toast.dismiss(id);
    } else {
      toast.error("Couldn't refresh balance. Try again.", { id, duration: 3000 });
    }
  }, []);
  const [networkMode] = useNetworkMode();
  const { netWorthUsd: defiNetWorthUsd, stateReady: vaultStateReady, requestVaultData } = useVaults();
  const handleManualRefresh = useCallback(async () => {
    reportRefreshToast("start");
    if (networkMode === "mainnet") {
      requestVaultData({ force: true });
    }
    const result = await refreshBalances({ silent: true });
    reportRefreshToast(result);
    return result;
  }, [networkMode, requestVaultData, refreshBalances, reportRefreshToast]);
  usePullToRefresh({
    scrollRef: scrollRef ?? internalScrollRef,
    indicatorRef: pullIndicatorRef,
    iconRef: pullIconRef,
    disabled: anySheetOpen,
    refresh: () => {
      if (networkMode === "mainnet") {
        requestVaultData({ force: true });
      }
      return refreshBalances({ silent: true });
    },
    onStatus: reportRefreshToast,
  });

  // Signed-in user's Fazer profile (@username, display name, avatar)
  const me = useApi("/api/me", meResponse, {
    ttlMs: Infinity,
    timeoutMs: 15_000,
    enabled: session.status === "signed-in",
  });
  const fazerProfile = me.remote.status === "ready" ? (me.remote.data.profile ?? null) : null;

  // Social account status

  const wallet = remote.status === "ready" ? remote.data.wallet : null;
  // 423/401 are never sync failures: 423 means App Lock is correctly engaged (the
  // ShellAppLockGate owns that UX) and 401 means the session needs re-auth - retrying
  // /api/wallet can fix neither, so the "Couldn't sync wallet" banner must never
  // mask them. Only genuine network/RPC/5xx failures earn the retryable banner.
  const syncAuthOrLocked = remote.status === "failed" && (remote.error?.status === 423 || remote.error?.status === 401);
  const syncBannerFailed = remote.status === "failed" && !syncAuthOrLocked;
  // Structured diagnostic code on every genuine sync failure: a user or support report
  // of WALLET_SYNC_NETWORK vs WALLET_SYNC_500 vs WALLET_SYNC_429 identifies the failure
  // class immediately instead of guessing behind a generic banner.
  const syncDiagCode = syncBannerFailed
    ? `WALLET_SYNC_${remote.status === "failed" && remote.error?.status ? remote.error.status : "NETWORK"}`
    : null;
  const walletBalance = wallet ? Number(wallet.balance) : null;
  // A ready `/api/wallet` response is definitive even when the wallet is null (unconfigured):
  // the hero settles at zero plus any resolved chain values instead of skeletoning forever.
  const primaryChain = primaryChainIdForMode(networkMode);
  const {
    data: tokenizedStocksData,
    loading: tokenizedStocksLoading,
    totalUsdValue: tokenizedStockTotalRaw,
  } = useTokenizedStocks(networkMode === "mainnet", true);
  const { isHidden: isAssetHidden } = useAssetVisibility();
  useEffect(() => {
    if (networkMode === "mainnet" && (session.status === "signed-in" || session.status === "loading")) {
      requestVaultData();
    }
  }, [networkMode, session.status, requestVaultData]);
  const tokenizedStockTotal = tokenizedStockTotalRaw;
  const ethUsdValue =
    networkMode === "mainnet" && !isAssetHidden(assetVisibilityKeyForAsset("ETH"))
      ? (wallet?.ethUsdValue ?? 0)
      : 0;
  const allowedChains = allowedMultichainIdsForMode(networkMode);
  const effectiveMultiChain = sanitizeMultichainForMode(
    networkMode,
    persistedSnapshot?.multichain && Object.keys(persistedSnapshot.multichain).length > 0
      ? { ...persistedSnapshot.multichain, ...multiChainBalances }
      : multiChainBalances,
  );
  const usdcTotalRaw = resolveWalletLiveTotal({
    remoteStatus: remote.status,
    walletBalance,
    multiChainBalances: effectiveMultiChain,
    multiChainLoading: isMultiChainLoading,
    primaryChainId: primaryChain,
    allowedChainIds: allowedChains,
  });
  // Hidden testnet chain rows come out of the hero sum too. This mirrors resolveWalletLiveTotal's
  // contribution rule exactly: the primary chain contributes walletBalance when it is known (its
  // multichain entry is skipped then), otherwise its own entry; every other chain contributes its entry.
  const hiddenChainsDeduction = (() => {
    if (networkMode !== "testnet" || usdcTotalRaw === null) return 0;
    const walletBalanceKnown = typeof walletBalance === "number" && Number.isFinite(walletBalance);
    const chainIds = new Set([...Object.keys(effectiveMultiChain), primaryChain]);
    let sum = 0;
    for (const chainId of chainIds) {
      if (!isAssetHidden(assetVisibilityKeyForChain(chainId))) continue;
      if (chainId === primaryChain && walletBalanceKnown) {
        sum += walletBalance;
      } else {
        const usdc = effectiveMultiChain[chainId]?.usdc;
        if (typeof usdc === "number" && Number.isFinite(usdc)) sum += usdc;
      }
    }
    return sum;
  })();
  const usdcTotal = usdcTotalRaw === null ? null : usdcTotalRaw - hiddenChainsDeduction;
  // The mainnet hero total adds the Base Stocks (B20) portfolio and the gas ETH position on
  // top of live on-chain USDC; testnet stays pure USDC across Arc + CCTP chains.
  // On mainnet, wait until USDC + tokenized stocks + DeFi vaults are ALL settled before
  // revealing the live Hero balance so it never jumps through 3 partial totals on cold load.
  const mainnetLegsReady =
    networkMode !== "mainnet" ||
    ((!tokenizedStocksLoading || tokenizedStocksData !== null) && vaultStateReady);
  const liveTotal =
    usdcTotal === null || !mainnetLegsReady
      ? null
      : portfolioHeroTotal({
          stablecoinTotal: usdcTotal,
          tokenizedStockTotal,
          ethUsdValue,
          defiNetWorthUsd,
          mainnet: networkMode === "mainnet",
        });
  // Google Pay-grade display rule: a transient load or failure never renders $0.00. Zero only
  // appears when the server explicitly verified it. While live data is absent we show the
  // persisted last-known total with a calm syncing pill, or skeletons on first-ever load.
  const snapshotTotal = (() => {
    if (!persistedSnapshot) return null;
    const arc = Number(persistedSnapshot.balance);
    if (!Number.isFinite(arc)) return null;
    const others = Object.entries(persistedSnapshot.multichain ?? {}).reduce(
      (sum, [chainId, entry]) =>
        chainId === primaryChain || !allowedChains.has(chainId) ? sum : sum + (entry?.usdc ?? 0),
      0,
    );
    return portfolioHeroTotal({
      stablecoinTotal: arc + others,
      tokenizedStockTotal,
      ethUsdValue,
      defiNetWorthUsd,
      mainnet: networkMode === "mainnet",
    });
  })();
  const display = resolveWalletDisplay({
    liveTotal,
    snapshotTotal,
    failed: remote.status === "failed",
  });

  // While a snapshot shows and the live wallet is still syncing (or auto-retrying), the
  // floating island toast owns the "Syncing balance..." signal so the hero card never
  // grows an inline banner. Only a terminal failure keeps the inline pill + Retry.
  const isSyncingBalanceToast = display.kind === "snapshot" && (!syncBannerFailed || isAutoRetrying);

  useEffect(() => {
    if (isSyncingBalanceToast) {
      toast.loading("Syncing balance...", { id: "wallet-balance-sync", duration: 15_000 });
    } else {
      toast.dismiss("wallet-balance-sync");
    }
  }, [isSyncingBalanceToast]);

  useEffect(() => () => {
    toast.dismiss("wallet-balance-sync");
    toast.dismiss("manual-wallet-refresh");
  }, []);

  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);

  // Fallback to Grok-bot styled 3D avatar if avatarUrl is missing or blocked
  const rawAvatar = fazerProfile?.avatarUrl ?? sessionUser?.avatarUrl;
  const userAvatar = rawAvatar && rawAvatar !== failedAvatarUrl ? rawAvatar : "/ai-avatars/grok-bot.svg";

  const wrapRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const balRef = useRef<HTMLDivElement>(null);
  const balInnerRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const card = cardRef.current;
    const top = topRef.current;
    const bal = balRef.current;
    const balInner = balInnerRef.current;
    const nav = navRef.current;
    if (!wrap || !card || !top || !bal || !balInner || !nav) return;
    const root = rootRef?.current ?? wrap.closest<HTMLDivElement>('[data-wallet-root="true"]');
    const scrollEl =
      scrollRef?.current ?? root?.querySelector<HTMLDivElement>('[data-wallet-scroll="true"]') ?? null;
    if (!scrollEl || !root) return;

    const mobileMq = window.matchMedia("(max-width: 767.5px)");
    const COLLAPSE_DISTANCE = 200;
    const ROW_GAP = 14;
    const BOTTOM_PAD = 15;
    const NAV_SCALE = 0.78;
    const TARGET_COLLAPSED_BAL_H = 22;

    let heroHeightInitialized = false;
    let pendingHeroHeightMeasure = false;

    const measure = () => {
      // offsetTop/offsetHeight are pure layout: transforms never skew them, so this stays exact
      // at any --p value.
      const topMid = top.offsetTop + top.offsetHeight / 2;
      const balMid = bal.offsetTop + balInner.offsetTop + balInner.offsetHeight / 2;
      wrap.style.setProperty("--bal-dy", `${Math.max(0, balMid - topMid).toFixed(2)}px`);

      const balH = balInner.offsetHeight || 54;
      const balW = balInner.offsetWidth || 220;
      const sideInset = (top.offsetLeft + top.offsetWidth + 16) * 2;
      const maxCollapsedW = Math.max(120, card.offsetWidth - sideInset);
      const balScale = Math.min(1, TARGET_COLLAPSED_BAL_H / balH, maxCollapsedW / balW);
      wrap.style.setProperty("--bal-scale-delta", (1 - balScale).toFixed(4));

      const navCollapsedTop = top.offsetTop + top.offsetHeight + ROW_GAP;
      wrap.style.setProperty(
        "--nav-dy",
        `${Math.max(0, nav.offsetTop - navCollapsedTop).toFixed(2)}px`,
      );

      const circleEl = nav.querySelector<HTMLElement>("[data-action-circle]");
      const circleH = circleEl?.offsetHeight || 56;
      const collapsedCardH = navCollapsedTop + circleH * NAV_SCALE + BOTTOM_PAD;
      const cardCollapse = Math.max(0, card.offsetHeight - collapsedCardH);
      wrap.style.setProperty("--card-collapse", `${cardCollapse.toFixed(2)}px`);

      // Never mutate the top spacer height while the user is mid-scroll: changing an element
      // above the viewport during an active swipe causes mobile WebViews to clamp or cancel
      // the first scroll gesture. Defer the spacer update until scrollTop returns to 0.
      if (!heroHeightInitialized || scrollEl.scrollTop <= 0) {
        root.style.setProperty("--hero-h", `${wrap.offsetHeight}px`);
        heroHeightInitialized = true;
        pendingHeroHeightMeasure = false;
      } else {
        pendingHeroHeightMeasure = true;
      }
    };

    const apply = () => {
      if (pendingHeroHeightMeasure && scrollEl.scrollTop <= 0) {
        root.style.setProperty("--hero-h", `${wrap.offsetHeight}px`);
        pendingHeroHeightMeasure = false;
      }
      const p = mobileMq.matches
        ? Math.min(1, Math.max(0, scrollEl.scrollTop / COLLAPSE_DISTANCE))
        : 0;
      wrap.style.setProperty("--p", p.toFixed(4));
    };

    const settle = () => {
      measure();
      apply();
    };

    let cancelled = false;
    measure();
    apply();
    void document.fonts?.ready.then(() => {
      if (!cancelled) settle();
    });

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!cancelled) settle();
          })
        : null;
    ro?.observe(wrap);
    ro?.observe(card);

    scrollEl.addEventListener("scroll", apply, { passive: true });
    window.addEventListener("resize", settle);
    mobileMq.addEventListener("change", settle);
    return () => {
      cancelled = true;
      ro?.disconnect();
      scrollEl.removeEventListener("scroll", apply);
      window.removeEventListener("resize", settle);
      mobileMq.removeEventListener("change", settle);
    };
  }, [scrollRef, rootRef]);

  return (
    <div ref={wrapRef} data-wallet-hero-wrap="true" className="pointer-events-none md:pointer-events-auto">
      <WalletHeroCard
        cardRef={cardRef}
        topRef={topRef}
        balRef={balRef}
        balInnerRef={balInnerRef}
        navRef={navRef}
        busy={remote.status === "loading"}
        avatarUrl={userAvatar}
        onAvatarError={() => {
          if (rawAvatar) setFailedAvatarUrl(rawAvatar);
        }}
        onOpenProfile={() => setIsProfileOpen(true)}
        onOpenNotifications={() => setIsNotificationsOpen(true)}
        hasUnread={unreadNotifications > 0}
        pullIndicator={
          // Floating circular pull-to-refresh badge (mobile/TMA only); transform & opacity
          // are driven by refs inside usePullToRefresh so the page stays stationary.
          <div
            ref={pullIndicatorRef}
            aria-hidden="true"
            className="md:hidden pointer-events-none absolute left-1/2 top-0 z-20 size-10 rounded-full fazer-android-solid bg-background/95 dark:bg-card/95 backdrop-blur-xl border fazer-hairline text-foreground shadow-lg flex items-center justify-center will-change-transform"
            style={{ transform: "translate3d(-50%, -64px, 0) scale(0.92)", opacity: 0 }}
          >
            <span ref={pullIconRef} className="inline-flex items-center justify-center">
              <RotateCw className="size-4.5" aria-hidden="true" />
            </span>
          </div>
        }
        statusBanner={
          <>
            {display.kind === "snapshot" && syncBannerFailed && !isAutoRetrying ? (
              <div
                role="status"
                className="wallet-scroll-driven pointer-events-auto relative z-20 mx-auto mt-11 sm:mt-12 md:mt-1 mb-2 w-fit max-w-[calc(100%-2rem)] flex items-center gap-2 rounded-full bg-white/15 border border-white/25 pl-3 pr-1.5 py-1 text-white shadow-sm"
                style={{ opacity: "calc(1 - min(1, var(--p, 0) * 1.6))" }}
              >
                <span className="min-w-0 truncate text-[11.5px] font-medium text-white/95">
                  Offline - showing last balance{syncDiagCode ? ` · ${syncDiagCode}` : ""}
                </span>
                <button
                  type="button"
                  onClick={forceReload}
                  className="inline-flex items-center gap-1 rounded-full bg-white/20 hover:bg-white/30 px-2.5 py-0.5 text-[11px] font-semibold text-white cursor-pointer shrink-0 active:scale-95"
                >
                  <RotateCw className="size-3" aria-hidden="true" />
                  Retry
                </button>
              </div>
            ) : syncBannerFailed && !isAutoRetrying ? (
              <div
                role="alert"
                className="wallet-scroll-driven pointer-events-auto relative z-20 mx-auto mt-11 sm:mt-12 md:mt-1 mb-2 w-fit max-w-[calc(100%-2rem)] flex items-center gap-2 rounded-full bg-white/15 border border-white/25 pl-3 pr-1.5 py-1 text-white shadow-sm"
                style={{ opacity: "calc(1 - min(1, var(--p, 0) * 1.6))" }}
              >
                <span className="min-w-0 truncate text-[11.5px] font-medium text-white/95">
                  Couldn&apos;t sync wallet{syncDiagCode ? ` · ${syncDiagCode}` : ""}
                </span>
                <button
                  type="button"
                  onClick={forceReload}
                  className="inline-flex items-center gap-1 rounded-full bg-white/20 hover:bg-white/30 px-2.5 py-0.5 text-[11px] font-semibold text-white cursor-pointer shrink-0 active:scale-95"
                >
                  <RotateCw className="size-3" aria-hidden="true" />
                  Retry
                </button>
              </div>
            ) : null}
          </>
        }
        balanceTopCompact={syncBannerFailed}
        balance={
          <>
            {display.kind !== "skeleton" && display.totalUsdc !== null ? (
              <>
                <Amount
                  prefix="$"
                  value={display.totalUsdc}
                  maximumFractionDigits={2}
                  showUnit={false}
                  className="text-[54px] sm:text-[64px] font-bold text-white tracking-tight leading-none [&_.text-muted-foreground]:text-white/70"
                />
                {/* Desktop-only manual refresh (mobile uses pull-to-refresh). */}
                <button
                  type="button"
                  onClick={() => void handleManualRefresh()}
                  disabled={isRefreshing}
                  aria-label="Refresh balances"
                  title="Refresh balances across all chains"
                  className="wallet-scroll-driven pointer-events-auto absolute left-full ml-2 top-1/2 -translate-y-1/2 size-7.5 sm:size-8 hidden md:flex items-center justify-center text-white/45 hover:text-white/75 cursor-pointer active:scale-90 disabled:opacity-40 disabled:cursor-wait shrink-0"
                  style={{ opacity: "calc(1 - min(1, var(--p, 0) * 2))" }}
                >
                  <RotateCw
                    className={isRefreshing ? "size-4 animate-spin" : "size-4"}
                    aria-hidden="true"
                  />
                </button>
              </>
            ) : (
              <Skeleton className={`h-16 w-56 rounded-2xl bg-white/15 ${display.syncing ? "animate-pulse" : ""}`} />
            )}
          </>
        }
        onSend={() => setIsSendOpen(true)}
        onReceive={() => setIsReceiveOpen(true)}
        onClaim={() => setIsClaimOpen(true)}
        onScan={() => setIsScanOpen(true)}
      />

      {renderSend ? (
        <SendDrawer
          isOpen={isSendOpen}
          initialQrScan={scannedQr}
          initialAsset={sendPreset?.asset ?? null}
          initialChain={sendPreset?.chain ?? null}
          onClose={() => {
            setIsSendOpen(false);
            setScannedQr(null);
            setSendPreset(null);
            reload();
          }}
        />
      ) : null}

      {renderScan ? (
        <QrScannerOverlay
          isOpen={isScanOpen}
          onClose={() => setIsScanOpen(false)}
          onScan={(parsed) => {
            setScannedQr(parsed);
            setIsSendOpen(true);
          }}
          onOpenMyQr={() => setIsReceiveOpen(true)}
        />
      ) : null}

      {renderClaim ? (
        <ClaimDrawer
          isOpen={isClaimOpen}
          onClose={() => {
            setIsClaimOpen(false);
            reload();
          }}
        />
      ) : null}

      {renderReceive ? (
        <ReceiveDrawer
          isOpen={isReceiveOpen}
          onClose={() => {
            setIsReceiveOpen(false);
            setReceiveEmblem(null);
          }}
          address={wallet?.address}
          emblemIcon={receiveEmblem?.icon ?? null}
          emblemAlt={receiveEmblem?.alt}
        />
      ) : null}

      {renderNotifications ? (
        <NotificationsDrawer
          isOpen={isNotificationsOpen}
          onClose={() => setIsNotificationsOpen(false)}
        />
      ) : null}

      {renderProfile ? (
        <UserProfileDrawer
          isOpen={isProfileOpen}
          onClose={() => setIsProfileOpen(false)}
          user={selfProfile}
        />
      ) : null}
    </div>
  );
}
