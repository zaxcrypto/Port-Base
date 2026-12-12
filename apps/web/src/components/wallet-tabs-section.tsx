"use client";

import { useState } from "react";
import { ActivityList } from "@/components/activity";
import { TokenChainList } from "@/components/token-chain-list";
import { DefiPositionList } from "@/components/defi-position-list";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { primaryChainIdForMode } from "@/lib/chain";
import { useNetworkMode } from "@/lib/network-mode-client";
import { resolveChainBalanceDisplay } from "@/lib/wallet-display-state";
import { GlassTabs } from "@/components/glass-tabs";

export type WalletTab = "tokens" | "defi" | "activity";

const WALLET_TABS: { id: WalletTab; label: string }[] = [
  { id: "tokens", label: "Tokens" },
  { id: "defi", label: "DeFi" },
  { id: "activity", label: "Activity" },
];

/** Tokens, DeFi & Activity tabs above the wallet list. */
export function WalletTabsHeader({ activeTab, onChange }: { activeTab: WalletTab; onChange?: (tab: WalletTab) => void }) {
  return (
    <GlassTabs
      tabs={WALLET_TABS.map((tab) => ({ key: tab.id, label: tab.label }))}
      active={activeTab}
      onChange={onChange}
      className="mb-3"
      ariaLabel="Wallet sections"
    />
  );
}

export function WalletTabsSection({ walletBalance }: { walletBalance?: number }) {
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

  return (
    <div className="flex flex-col">
      {/* Top Header: Tokens, DeFi & Activity Tabs */}
      <WalletTabsHeader activeTab={activeTab} onChange={setActiveTab} />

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
