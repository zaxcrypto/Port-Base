"use client";

import { GlassTabs } from "@/components/glass-tabs";
import { useNetworkMode } from "@/lib/network-mode-client";
import { useVaults } from "../vault-context";

export type VaultTabKey = "vaults" | "borrow" | "positions" | "rewards" | "portfolio";

interface VaultsTabsNavProps {
  activeTab: VaultTabKey;
  onTabChange: (tab: VaultTabKey) => void;
}

export function VaultsTabsNav({ activeTab, onTabChange }: VaultsTabsNavProps) {
  const { activePositionsCount, claimableRewards } = useVaults();
  const [networkMode] = useNetworkMode();
  const pendingRewards = claimableRewards.filter((r) => r.status === "claimable").length;

  const tabs: Array<{ key: VaultTabKey; label: string; count?: number }> = [
    { key: "vaults", label: "Vaults" },
    // Borrowing USDC against B20 tokenized stocks is a live Base Mainnet (Morpho Blue) feature.
    ...(networkMode === "mainnet" ? [{ key: "borrow" as const, label: "Borrow" }] : []),
    { key: "positions", label: "Positions", count: activePositionsCount > 0 ? activePositionsCount : undefined },
    { key: "rewards", label: "Rewards", count: pendingRewards > 0 ? pendingRewards : undefined },
    { key: "portfolio", label: "Portfolio" },
  ];

  return (
    <GlassTabs
      tabs={tabs}
      active={activeTab}
      onChange={onTabChange}
      ariaLabel="Vaults sections"
      className="justify-center"
    />
  );
}
