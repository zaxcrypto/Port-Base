"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { TokenChainList, type TokenRowSwipeHandler } from "@/components/token-chain-list";
import type { AssetDetailTarget } from "@/components/asset-detail-sheet";
import { useLazyMount } from "@/lib/use-lazy-mount";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { primaryChainIdForMode } from "@/lib/chain";
import { useNetworkMode } from "@/lib/network-mode-client";
import { resolveChainBalanceDisplay, sanitizeMultichainForMode } from "@/lib/wallet-display-state";
import { GlassTabs } from "@/components/glass-tabs";

const ManageAssetsDrawer = dynamic(
  () => import("@/components/manage-assets-drawer").then((m) => m.ManageAssetsDrawer),
  { ssr: false },
);
const DefiPositionList = dynamic(
  () => import("@/components/defi-position-list").then((m) => m.DefiPositionList),
  { ssr: false },
);
const ActivityList = dynamic(
  () => import("@/components/activity").then((m) => m.ActivityList),
  { ssr: false },
);

export type WalletTab = "tokens" | "defi" | "activity";

const WALLET_TABS: { id: WalletTab; label: string }[] = [
  { id: "tokens", label: "Tokens" },
  { id: "defi", label: "DeFi" },
  { id: "activity", label: "Activity" },
];

/** Tokens, DeFi & Activity tabs above the wallet list. */
export function WalletTabsHeader({
  activeTab,
  onChange,
}: {
  activeTab: WalletTab;
  onChange?: (tab: WalletTab) => void;
}) {
  return (
    <div className="mb-1 md:mb-3">
      <GlassTabs
        tabs={WALLET_TABS.map((tab) => ({ key: tab.id, label: tab.label }))}
        active={activeTab}
        onChange={onChange}
        ariaLabel="Wallet sections"
        fluid
      />
    </div>
  );
}

export function WalletTabsSection({
  walletBalance,
  onSwipeSend,
  onSwipeReceive,
  onRowTap,
}: {
  walletBalance?: number;
  onSwipeSend?: TokenRowSwipeHandler;
  onSwipeReceive?: TokenRowSwipeHandler;
  onRowTap?: (target: AssetDetailTarget) => void;
}) {
  const { remote, multiChainBalances, isMultiChainLoading, persistedSnapshot } = useLiveWallet();
  const [networkMode] = useNetworkMode();
  const primaryChain = primaryChainIdForMode(networkMode);
  // Live values win in prop -> wallet -> multichain -> snapshot order. Once the wallet
  // request settles, a terminal zero keeps an unconfigured or unreachable primary-chain row
  // from skeletoning forever.
  const arcDisplay = resolveChainBalanceDisplay({
    remoteStatus: remote.status,
    propBalance: walletBalance,
    walletBalance: remote.status === "ready" ? remote.data.wallet?.balance : null,
    multiChainBalance: multiChainBalances[primaryChain]?.usdc,
    snapshotBalance: persistedSnapshot?.balance,
  });
  const liveBalance = arcDisplay.kind === "value" ? arcDisplay.usdc : undefined;
  const isArcLoading = arcDisplay.kind === "loading";
  const displayMultiChain = sanitizeMultichainForMode(
    networkMode,
    persistedSnapshot?.multichain && Object.keys(persistedSnapshot.multichain).length > 0
      ? { ...persistedSnapshot.multichain, ...multiChainBalances }
      : multiChainBalances,
  );
  const liveWallet = remote.status === "ready" ? remote.data.wallet : null;
  const [activeTab, setActiveTab] = useState<WalletTab>("tokens");
  const [manageOpen, setManageOpen] = useState(false);
  const renderManage = useLazyMount(manageOpen);

  return (
    <div className="flex flex-col">
      {/* Top Header: Tokens, DeFi & Activity Tabs */}
      <WalletTabsHeader activeTab={activeTab} onChange={setActiveTab} />

      {renderManage ? (
        <ManageAssetsDrawer isOpen={manageOpen} onClose={() => setManageOpen(false)} networkMode={networkMode} />
      ) : null}

      {/* Tab Content */}
      <div>
        {activeTab === "tokens" ? (
          <TokenChainList
            currentWalletBalance={liveBalance}
            multiChainBalances={displayMultiChain}
            isLoading={isArcLoading}
            isMultiChainLoading={isMultiChainLoading}
            selectedWalletFilter="All Wallets"
            networkMode={networkMode}
            ethBalance={liveWallet?.ethBalance !== undefined ? Number(liveWallet.ethBalance) : undefined}
            ethPrice={liveWallet?.ethPrice}
            onSwipeSend={onSwipeSend}
            onSwipeReceive={onSwipeReceive}
            onRowTap={onRowTap}
            onManageAssets={() => setManageOpen(true)}
          />
        ) : activeTab === "defi" ? (
          <DefiPositionList selectedWalletFilter="All Wallets" />
        ) : (
          <ActivityList />
        )}
      </div>
    </div>
  );
}
