"use client";

import { useState } from "react";
import { ActivityList } from "@/components/activity";
import { TokenChainList, type TokenRowSwipeHandler } from "@/components/token-chain-list";
import type { AssetDetailTarget } from "@/components/asset-detail-sheet";
import { DefiPositionList } from "@/components/defi-position-list";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { primaryChainIdForMode } from "@/lib/chain";
import { useNetworkMode } from "@/lib/network-mode-client";
import { resolveChainBalanceDisplay } from "@/lib/wallet-display-state";
import { GlassTabs } from "@/components/glass-tabs";
import { ManageAssetsDrawer } from "@/components/manage-assets-drawer";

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
    <div className="mb-1 xl:mb-3">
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
  const displayMultiChain =
    Object.keys(multiChainBalances).length > 0
      ? multiChainBalances
      : (persistedSnapshot?.multichain ?? multiChainBalances);
  const liveWallet = remote.status === "ready" ? remote.data.wallet : null;
  const [activeTab, setActiveTab] = useState<WalletTab>("tokens");
  const [manageOpen, setManageOpen] = useState(false);

  return (
    <div className="flex flex-col">
      {/* Top Header: Tokens, DeFi & Activity Tabs */}
      <WalletTabsHeader activeTab={activeTab} onChange={setActiveTab} />

      <ManageAssetsDrawer isOpen={manageOpen} onClose={() => setManageOpen(false)} networkMode={networkMode} />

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
