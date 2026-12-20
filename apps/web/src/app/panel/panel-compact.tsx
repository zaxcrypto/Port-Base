"use client";

import { ArrowDownToLine, Bell, PanelRight, Plus, RotateCcw, Send, Settings, type LucideIcon } from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";
import { ActivityList } from "@/components/activity";
import { GlassTabs } from "@/components/glass-tabs";
import { Amount } from "@/components/amount";
import { ClaimDrawer } from "@/components/claim-drawer";
import { NotificationsDrawer } from "@/components/notifications-drawer";
import { ReceiveDrawer } from "@/components/receive-drawer";
import { useSession } from "@/components/session";
import { TokenChainList } from "@/components/token-chain-list";
import { primaryChainIdForMode } from "@/lib/chain";
import { useNetworkMode } from "@/lib/network-mode-client";
import { Skeleton } from "@/components/ui/skeleton";
import { UserProfileDrawer } from "@/components/user-profile-drawer";
import { useSelfProfileData } from "@/features/profile/use-self-profile";
import { errorMessage } from "@/lib/api/messages";
import { openWalletInSidePanel, useInExtensionFrame } from "@/lib/use-floating-button";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { useVaults } from "@/features/vaults/vault-context";
import { useTokenizedStocks } from "@/lib/use-tokenized-stocks";
import { allowedMultichainIdsForMode, portfolioHeroTotal, resolveChainBalanceDisplay } from "@/lib/wallet-display-state";
import { cn } from "@/lib/utils";

/** Round quick action inside the compact hero, matching the mobile wallet's QuickAction circle. */
function HeroAction({
  label,
  icon: Icon,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col items-center gap-1 rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring cursor-pointer"
    >
      <span
        data-action-circle=""
        className="grid size-12 place-items-center rounded-full hero-liquid-glass-compact text-white active:scale-95"
      >
        <Icon className="size-5 stroke-[1.75] text-white" aria-hidden="true" />
      </span>
      <span className="text-[11px] font-medium text-white/90 group-hover:text-white">
        {label}
      </span>
    </button>
  );
}

const COMPACT_TABS: { key: "tokens" | "activity"; label: string }[] = [
  { key: "tokens", label: "Tokens" },
  { key: "activity", label: "Activity" },
];

/**
 * Compact wallet home shared 1:1 across extension Popup and Floating Orb surfaces (`?surface=popup`
 * and `?surface=float`). Uses a fixed non-overlapping 3-tier vertical flex stack:
 * 1) Fixed curved hero header (avatar, bell, balance, 5 action buttons)
 * 2) Full-width Tokens | Activity tab bar cleanly below the curved hero edge
 * 3) Dedicated scrollable list container with clean bottom clearance and zero visible scrollbars
 */
export function PanelCompactHome({
  onSend,
  onRefund,
  onOpenSettings,
}: {
  onSend: () => void;
  onRefund: () => void;
  onOpenSettings: () => void;
}) {
  const { remote, reload, multiChainBalances, isMultiChainLoading, unreadNotifications, persistedSnapshot } = useLiveWallet();
  const { session } = useSession();
  const sessionUser = session.status === "signed-in" ? session.user : null;
  const [tab, setTab] = useState<"tokens" | "activity">("tokens");
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const selfProfile = useSelfProfileData(profileOpen);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const inExtensionFrame = useInExtensionFrame();

  const wallet = remote.status === "ready" ? remote.data.wallet : null;
  const [networkMode] = useNetworkMode();
  const primaryChain = primaryChainIdForMode(networkMode);
  const arcBalance = wallet ? Number(wallet.balance) : 0;
  const allowedChains = allowedMultichainIdsForMode(networkMode);
  const otherChains = Object.entries(multiChainBalances).reduce(
    (sum, [chainId, entry]) =>
      chainId === primaryChain || !allowedChains.has(chainId) ? sum : sum + (entry?.usdc ?? 0),
    0,
  );
  // Same hero total as the full wallet overview: mainnet adds the Base tokenized-stock
  // portfolio and the gas ETH position on top of stablecoin rows. The hook hydrates from the
  // persisted per-user snapshot synchronously and shares the TokenChainList fetch through the
  // dedupe cache, so this never flashes low and never costs an extra request.
  const { totalUsdValue: tokenizedStockTotal } = useTokenizedStocks(networkMode === "mainnet", true);
  const { netWorthUsd: defiNetWorthUsd, requestVaultData } = useVaults();
  useEffect(() => {
    if (networkMode === "mainnet" && session.status === "signed-in") {
      requestVaultData();
    }
  }, [networkMode, session.status, requestVaultData]);
  const ethUsdValue = networkMode === "mainnet" ? (wallet?.ethUsdValue ?? 0) : 0;
  const totalPortfolio = portfolioHeroTotal({
    stablecoinTotal: arcBalance + otherChains,
    tokenizedStockTotal,
    ethUsdValue,
    defiNetWorthUsd,
    mainnet: networkMode === "mainnet",
  });
  const arcDisplay = resolveChainBalanceDisplay({
    remoteStatus: remote.status,
    walletBalance: wallet ? arcBalance : null,
    multiChainBalance: multiChainBalances[primaryChain]?.usdc,
    snapshotBalance: persistedSnapshot?.balance,
  });

  const rawAvatar = selfProfile?.avatarUrl ?? sessionUser?.avatarUrl;
  const userAvatar = rawAvatar || "/ai-avatars/grok-bot.svg";

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Canonical mobile drawers overlaid cleanly in-frame. */}
      <ReceiveDrawer isOpen={receiveOpen} onClose={() => setReceiveOpen(false)} address={wallet?.address} />
      <ClaimDrawer isOpen={claimOpen} onClose={() => setClaimOpen(false)} />
      <UserProfileDrawer isOpen={profileOpen} onClose={() => setProfileOpen(false)} user={selfProfile} />
      <NotificationsDrawer isOpen={notificationsOpen} onClose={() => setNotificationsOpen(false)} />

      {/* 1. Fixed non-overlapping curved hero card at the top */}
      <section
        data-compact-hero
        aria-labelledby="compact-balance"
        aria-busy={remote.status === "loading"}
        className="relative z-10 w-full shrink-0 overflow-hidden rounded-b-[36px] bg-theme-hero px-5 pt-3 pb-4 text-white"
      >
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden select-none">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/world-map-dots.jpg"
            alt=""
            className="wallet-hero-map size-full object-cover object-right grayscale opacity-20 mix-blend-soft-light"
          />
          <div className="absolute inset-0 bg-theme-hero-overlay" />
        </div>

        {/* Top header bar inside hero: profile avatar on left, notifications bell on right */}
        <div className="relative z-20 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setProfileOpen(true)}
            aria-label="Open your profile"
            title="Open your profile"
            className="block size-9 overflow-hidden rounded-full border border-white/[0.24] bg-white/[0.13] cursor-pointer select-none transition-all hover:scale-105 hover:bg-white/[0.22] active:scale-95"
          >
            <Image src={userAvatar} alt="" width={36} height={36} referrerPolicy="no-referrer" className="size-full object-cover" unoptimized />
          </button>

          <div className="flex items-center gap-2">
            {inExtensionFrame ? (
              <button
                type="button"
                onClick={openWalletInSidePanel}
                className="flex size-9 items-center justify-center rounded-full border border-white/[0.24] bg-white/[0.13] text-white cursor-pointer select-none hover:bg-white/[0.22] active:scale-95"
                aria-label="Open in Side Panel"
                title="Open in Side Panel"
              >
                <PanelRight className="size-4.5 stroke-[2] text-white" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setNotificationsOpen(true)}
              className="relative flex size-9 items-center justify-center rounded-full border border-white/[0.24] bg-white/[0.13] text-white cursor-pointer select-none hover:bg-white/[0.22] active:scale-95"
              aria-label="Open notifications"
              title="Open notifications"
            >
              <Bell className="size-4.5 stroke-[2] text-white" />
              {unreadNotifications > 0 ? (
                <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-destructive" />
              ) : null}
            </button>
          </div>
        </div>

        <h2 id="compact-balance" className="sr-only">
          Balance
        </h2>

        {remote.status === "failed" ? (
          <div
            role="alert"
            className="relative z-20 mx-auto mt-2 w-fit max-w-full flex items-center gap-2 rounded-full bg-white/15 border border-white/25 pl-3 pr-1.5 py-1 text-white shadow-sm"
          >
            <span className="text-[11.5px] font-medium text-white/95 truncate">
              {errorMessage(remote.error, "Couldn't sync wallet")}
            </span>
            <button
              type="button"
              onClick={reload}
              className="inline-flex items-center gap-1 rounded-full bg-white/20 hover:bg-white/30 px-2.5 py-0.5 text-[11px] font-semibold text-white cursor-pointer shrink-0 active:scale-95"
            >
              Retry
            </button>
          </div>
        ) : null}

        {/* Centered balance */}
        <div className={cn("relative z-10 flex flex-col items-center justify-center text-center", remote.status === "failed" ? "pt-1" : "pt-0")}>
          {remote.status !== "loading" ? (
            <Amount
              prefix="$"
              value={totalPortfolio}
              maximumFractionDigits={2}
              showUnit={false}
              className="text-[38px] font-bold text-white tracking-tight leading-none fazer-num [&_.text-muted-foreground]:text-white/70"
            />
          ) : (
            <Skeleton className="h-11 w-44 rounded-2xl bg-white/15 animate-pulse" />
          )}
        </div>

        {/* 5-button action bar */}
        <nav
          aria-label="Wallet actions"
          className="relative z-10 mt-3.5 flex items-center justify-center gap-3 max-w-sm mx-auto"
        >
          <HeroAction label="Send" icon={Send} onClick={onSend} />
          <HeroAction label="Receive" icon={Plus} onClick={() => setReceiveOpen(true)} />
          <HeroAction label="Claim" icon={ArrowDownToLine} onClick={() => setClaimOpen(true)} />
          <HeroAction label="Refund" icon={RotateCcw} onClick={onRefund} />
          <HeroAction label="Settings" icon={Settings} onClick={onOpenSettings} />
        </nav>
      </section>

      {/* 2. Full-width Tokens | Activity bar sitting cleanly below the curved hero edge */}
      <div
        data-compact-tabs
        className="relative z-10 w-full shrink-0 bg-background px-4 pt-3"
      >
        <GlassTabs
          tabs={COMPACT_TABS}
          active={tab}
          onChange={setTab}
          ariaLabel="Wallet sections"
        />
      </div>

      {/* 3. Dedicated scrollable list container with hidden scrollbars and clean bottom breathing room */}
      <div
        data-compact-scroll
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-6"
      >
        {tab === "tokens" ? (
          <TokenChainList
            currentWalletBalance={arcDisplay.kind === "value" ? arcDisplay.usdc : undefined}
            multiChainBalances={multiChainBalances}
            isLoading={arcDisplay.kind === "loading"}
            isMultiChainLoading={isMultiChainLoading}
            selectedWalletFilter="All Wallets"
            inDrawer
            networkMode={networkMode}
            ethBalance={wallet?.ethBalance !== undefined ? Number(wallet.ethBalance) : undefined}
            ethPrice={wallet?.ethPrice}
          />
        ) : (
          <ActivityList limit={8} newTab />
        )}
      </div>
    </div>
  );
}
