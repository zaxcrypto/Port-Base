"use client";

import { useEffect, useLayoutEffect, useState, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { EarnOverviewHero } from "./components/earn-overview-hero";
import { VaultsTabsNav, type VaultTabKey } from "./components/vaults-tabs-nav";
import { VaultCard } from "./components/vault-card";
import { VaultCardSkeleton } from "./components/vault-card-skeleton";
import { VaultFiltersBar, type VaultSortOption } from "./components/vault-filters-bar";
import { MyPositionsTab } from "./components/my-positions-tab";
import { ClaimRewardsTab } from "./components/claim-rewards-tab";
import { VaultActivityList } from "./components/vault-activity-list";
import { VaultDepositDrawer } from "./components/vault-deposit-drawer";
import { VaultWithdrawDrawer } from "./components/vault-withdraw-drawer";
import { VaultDetailsDrawer } from "./components/vault-details-drawer";
import { BorrowTab } from "./components/borrow-tab";
import { VaultBorrowDrawer } from "./components/vault-borrow-drawer";
import { VaultRepayDrawer } from "./components/vault-repay-drawer";
import { useVaults } from "./vault-context";
import { useLazyMount } from "@/lib/use-lazy-mount";
import { useNetworkMode } from "@/lib/network-mode-client";
import type { BorrowMarket, UserBorrowPosition, Vault, UserVaultPosition, VaultNetwork } from "./types";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

export function VaultsView({ inDrawer = false }: { inDrawer?: boolean } = {}) {
  const { vaults, positions, borrowMarkets, marketsUnavailable, retryMarkets, requestVaultData } = useVaults();
  const [networkMode] = useNetworkMode();
  const isMainnet = networkMode === "mainnet";

  const searchParams = useSearchParams();
  const initialTabParam = searchParams?.get("tab") as VaultTabKey | null;
  const initialVaultParam = searchParams?.get("vault");
  const initialMarketParam = searchParams?.get("market");

  const [activeTab, setActiveTab] = useState<VaultTabKey>(
    initialTabParam && ["vaults", "positions", "rewards", "portfolio", ...(isMainnet ? ["borrow"] : [])].includes(initialTabParam)
      ? initialTabParam
      : "vaults"
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedNetwork, setSelectedNetwork] = useState<"All" | VaultNetwork>("All");
  const [sortBy, setSortBy] = useState<VaultSortOption>("tvl");

  // Drawer Modals state
  const [depositVault, setDepositVault] = useState<Vault | null>(null);
  const [withdrawVault, setWithdrawVault] = useState<Vault | null>(null);
  const [withdrawPosition, setWithdrawPosition] = useState<UserVaultPosition | null>(null);
  const [borrowMarket, setBorrowMarket] = useState<BorrowMarket | null>(null);

  // Vault data only loads while this view is actually shown: on /vaults the provider's
  // auto-read covers it (deduped), in the VaultsDrawer this mount is the on-demand trigger.
  useEffect(() => {
    requestVaultData();
  }, [requestVaultData]);

  // Borrow preselect deep-link (`/vaults?tab=borrow&market=NVDAc`): the asset detail sheet's
  // Borrow quick action lands here. Matches by market id, bare symbol or canonical ticker once
  // markets load; consumes exactly once so manual drawer closes stay closed.
  const [marketPreselectConsumed, setMarketPreselectConsumed] = useState(false);
  useEffect(() => {
    if (!initialMarketParam || marketPreselectConsumed || !isMainnet) return;
    if (borrowMarkets.length === 0) return;
    const clean = initialMarketParam.trim().toLowerCase();
    const match = borrowMarkets.find(
      (market) =>
        market.id.toLowerCase() === clean ||
        market.symbol.toLowerCase() === clean ||
        `${market.symbol}c`.toLowerCase() === clean,
    );
    /* eslint-disable react-hooks/set-state-in-effect -- one-time deep-link consume reacting to async market data */
    if (match) {
      setActiveTab("borrow");
      setBorrowMarket(match);
    }
    setMarketPreselectConsumed(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [initialMarketParam, marketPreselectConsumed, isMainnet, borrowMarkets]);
  const [repayPosition, setRepayPosition] = useState<UserBorrowPosition | null>(null);
  const [detailsVault, setDetailsVault] = useState<Vault | null>(() => {
    if (!initialVaultParam) return null;
    return (
      vaults.find(
        (v) =>
          v.id === initialVaultParam ||
          v.name.toLowerCase() === initialVaultParam.toLowerCase() ||
          v.id.includes(initialVaultParam) ||
          initialVaultParam.includes(v.id)
      ) || null
    );
  });

  const renderDeposit = useLazyMount(Boolean(depositVault));
  const renderWithdraw = useLazyMount(Boolean(withdrawVault && withdrawPosition));
  const renderBorrow = useLazyMount(Boolean(borrowMarket));
  const renderRepay = useLazyMount(Boolean(repayPosition));
  const renderDetails = useLazyMount(Boolean(detailsVault));

  // Clear open vault sheets when Next.js 16 <Activity> hides /vaults so returning never flashes them.
  useLayoutEffect(() => {
    return () => {
      setDepositVault(null);
      setWithdrawVault(null);
      setWithdrawPosition(null);
      setBorrowMarket(null);
      setRepayPosition(null);
      setDetailsVault(null);
    };
  }, []);

  // Filtered & sorted available vaults
  const filteredVaults = useMemo(() => {
    return vaults
      .filter((v) => {
        if (!isMainnet && selectedNetwork !== "All" && v.network !== selectedNetwork) return false;
        if (searchQuery) {
          const q = searchQuery.toLowerCase();
          const matchName = v.name.toLowerCase().includes(q);
          const matchCurator = v.curator.name.toLowerCase().includes(q);
          if (!matchName && !matchCurator) return false;
        }
        return true;
      })
      .sort((a, b) => {
        // Cap-full vaults (maxDepositUsdc === 0) cannot accept deposits no matter what, so
        // they always sink below open vaults while keeping the chosen ordering inside each
        // group - depositing is impossible, but existing positions stay visible.
        const aCap = a.maxDepositUsdc === 0 ? 1 : 0;
        const bCap = b.maxDepositUsdc === 0 ? 1 : 0;
        if (aCap !== bCap) return aCap - bCap;
        if (sortBy === "apy") return b.apy - a.apy;
        if (sortBy === "tvl") return b.tvl - a.tvl;
        if (sortBy === "liquidity") return b.liquidity - a.liquidity;
        return 0;
      });
  }, [vaults, selectedNetwork, searchQuery, sortBy, isMainnet]);

  const handleOpenDeposit = (vault: Vault) => {
    setDepositVault(vault);
  };

  const handleOpenWithdraw = (vault: Vault, pos?: UserVaultPosition) => {
    const position = pos || positions.find((p) => p.vaultId === vault.id) || null;
    if (position) {
      setWithdrawVault(vault);
      setWithdrawPosition(position);
    }
  };

  const handleHeroDepositClick = () => {
    // Default to the highest yield vault or first vault
    if (vaults.length > 0) {
      setDepositVault(vaults[0]);
    }
  };

  const handleHeroWithdrawClick = () => {
    setActiveTab("positions");
  };

  const handleHeroClaimClick = () => {
    setActiveTab("rewards");
  };

  return (
    <div
      className={cn(
        "flex flex-col",
        inDrawer
          ? "flex-1 min-h-0 h-full overflow-hidden px-0"
          : "flex-1 min-h-0 h-full md:h-auto overflow-hidden md:overflow-visible w-full md:max-w-lg mx-auto px-4 sm:px-6 md:px-0"
      )}
    >
      {/* Top Segmented Navigation Tabs: Frozen in place */}
      <div className="shrink-0 z-20 pt-0 pb-0">
        {!isMainnet ? (
          <div className="mb-2 flex justify-center">
            <span className="inline-flex items-center rounded-full border border-border/80 bg-white dark:bg-card px-3 py-1 text-[11.5px] font-medium text-muted-foreground shadow-2xs">
              Testnet simulation - balances are simulated
            </span>
          </div>
        ) : null}
        <VaultsTabsNav activeTab={activeTab} onTabChange={setActiveTab} />
      </div>

      {/* Main Tabbed Content Surface */}
      <section
        aria-labelledby="vaults-content"
        className={cn(
          "flex flex-col",
          inDrawer
            ? "flex-1 min-h-0 pt-0.5 overflow-hidden"
            : "flex-1 min-h-0 pt-0.5 overflow-hidden md:overflow-visible md:surface md:rounded-[28px] md:p-6 md:mt-2 md:shadow-sm md:min-h-min md:flex-initial"
        )}
      >
        {/* TAB 1: AVAILABLE VAULTS */}
        {activeTab === "vaults" ? (
          <div
            className={cn(
              "flex flex-col",
              inDrawer
                ? "flex-1 min-h-0 overflow-hidden"
                : "flex-1 min-h-0 overflow-hidden md:overflow-visible md:flex-initial md:h-auto"
            )}
          >
            <div className="shrink-0 z-10">
              <VaultFiltersBar
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                selectedNetwork={selectedNetwork}
                onNetworkChange={setSelectedNetwork}
                sortBy={sortBy}
                onSortChange={setSortBy}
              />
            </div>

            <div
              className={cn(
                "pt-0.5 pb-0 md:pb-6",
                inDrawer
                  ? "flex-1 min-h-0 overflow-y-auto thin-scrollbar overscroll-contain"
                  : "flex-1 min-h-0 overflow-y-auto md:overflow-visible overscroll-contain md:overscroll-auto thin-scrollbar md:min-h-min md:flex-initial"
              )}
            >
              <div className={cn("space-y-2.5 sm:space-y-3", inDrawer ? "pb-6" : "pb-28 md:pb-0")}>
                {/* Structured skeleton cards whenever nothing renderable exists yet - cold
                    first visit, network-mode switch reload or simply "no cache and no data" -
                    never blank empty card shells. Each skeleton mirrors the real VaultCard
                    geometry (name/curator/APY/TVL rows plus action pills) so data swaps in
                    with zero layout jump. */}
                {isMainnet && vaults.length === 0 && !marketsUnavailable
                  ? [0, 1, 2].map((i) => <VaultCardSkeleton key={i} />)
                  : isMainnet && marketsUnavailable
                    ? (
                      <div className="rounded-[24px] bg-card border border-border/80 p-6 text-center space-y-3">
                        <p className="text-[13.5px] font-medium text-muted-foreground">
                          Vault markets are unavailable right now.
                        </p>
                        <button
                          type="button"
                          onClick={retryMarkets}
                          className="px-6 h-10 rounded-full bg-theme-btn text-white text-[14px] font-semibold hover:opacity-95 active:scale-95 transition-all cursor-pointer"
                        >
                          Retry
                        </button>
                      </div>
                    )
                  : filteredVaults.map((vault) => {
                  const userPos = positions.find((p) => p.vaultId === vault.id)?.currentValueUsdc;
                  return (
                    <VaultCard
                      key={vault.id}
                      vault={vault}
                      userPosition={userPos}
                      onDeposit={handleOpenDeposit}
                      onWithdraw={(v) => handleOpenWithdraw(v)}
                      onViewDetails={setDetailsVault}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}

        {/* TAB: BORROW (Base Mainnet only) */}
        {activeTab === "borrow" && isMainnet ? (
          <div
            className={cn(
              "pb-0 md:pb-6",
              inDrawer
                ? "flex-1 min-h-0 overflow-y-auto thin-scrollbar overscroll-contain"
                : "flex-1 min-h-0 overflow-y-auto md:overflow-visible overscroll-contain md:overscroll-auto thin-scrollbar md:min-h-min md:flex-initial"
            )}
          >
            <div className={cn(inDrawer ? "pb-6" : "pb-28 md:pb-0")}>
              <BorrowTab onBorrow={setBorrowMarket} onRepay={setRepayPosition} />
            </div>
          </div>
        ) : null}

        {/* TAB 2: MY POSITIONS */}
        {activeTab === "positions" ? (
          <div
            className={cn(
              "pb-0 md:pb-6",
              inDrawer
                ? "flex-1 min-h-0 overflow-y-auto thin-scrollbar overscroll-contain"
                : "flex-1 min-h-0 overflow-y-auto md:overflow-visible overscroll-contain md:overscroll-auto thin-scrollbar md:min-h-min md:flex-initial"
            )}
          >
            <div className={cn(inDrawer ? "pb-6" : "pb-28 md:pb-0")}>
              <MyPositionsTab
                onDepositMore={handleOpenDeposit}
                onWithdraw={(vault, pos) => handleOpenWithdraw(vault, pos)}
                onExploreVaults={() => setActiveTab("vaults")}
                onRepay={setRepayPosition}
                onBorrow={isMainnet ? () => setActiveTab("borrow") : undefined}
              />
            </div>
          </div>
        ) : null}

        {/* TAB 3: CLAIM REWARDS */}
        {activeTab === "rewards" ? (
          <div
            className={cn(
              "pb-0 md:pb-6",
              inDrawer
                ? "flex-1 min-h-0 overflow-y-auto thin-scrollbar overscroll-contain"
                : "flex-1 min-h-0 overflow-y-auto md:overflow-visible overscroll-contain md:overscroll-auto thin-scrollbar md:min-h-min md:flex-initial"
            )}
          >
            <div className={cn(inDrawer ? "pb-6" : "pb-28 md:pb-0")}>
              <ClaimRewardsTab />
            </div>
          </div>
        ) : null}

        {/* TAB 4: PORTFOLIO & HISTORY */}
        {activeTab === "portfolio" ? (
          <div
            className={cn(
              "pt-1 pb-0 md:pb-6",
              inDrawer
                ? "flex-1 min-h-0 overflow-y-auto thin-scrollbar overscroll-contain"
                : "flex-1 min-h-0 overflow-y-auto md:overflow-visible overscroll-contain md:overscroll-auto thin-scrollbar md:min-h-min md:flex-initial"
            )}
          >
            <div className={cn("space-y-6", inDrawer ? "pb-6" : "pb-28 md:pb-0")}>
              <EarnOverviewHero
                onDepositClick={handleHeroDepositClick}
                onWithdrawClick={handleHeroWithdrawClick}
                onClaimClick={handleHeroClaimClick}
                onBorrowClick={isMainnet ? () => setActiveTab("borrow") : undefined}
              />

              {isMainnet ? <PortfolioBreakdown /> : null}

              <div className="pt-2">
                <h3 className="text-[15px] font-bold text-foreground pb-3 px-1">Vault Activity</h3>
                <VaultActivityList />
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* Interactive Drawers */}
      {renderDeposit ? (
        <VaultDepositDrawer
          vault={depositVault}
          isOpen={Boolean(depositVault)}
          onClose={() => setDepositVault(null)}
        />
      ) : null}

      {renderWithdraw ? (
        <VaultWithdrawDrawer
          vault={withdrawVault}
          position={withdrawPosition}
          isOpen={Boolean(withdrawVault && withdrawPosition)}
          onClose={() => {
            setWithdrawVault(null);
            setWithdrawPosition(null);
          }}
        />
      ) : null}

      {isMainnet ? (
        <>
          {renderBorrow ? (
            <VaultBorrowDrawer market={borrowMarket} isOpen={Boolean(borrowMarket)} onClose={() => setBorrowMarket(null)} />
          ) : null}
          {renderRepay ? (
            <VaultRepayDrawer position={repayPosition} isOpen={Boolean(repayPosition)} onClose={() => setRepayPosition(null)} />
          ) : null}
        </>
      ) : null}

      {renderDetails ? (
        <VaultDetailsDrawer
          vault={detailsVault}
          isOpen={Boolean(detailsVault)}
          onClose={() => setDetailsVault(null)}
          onDepositClick={handleOpenDeposit}
          onWithdrawClick={handleOpenWithdraw}
        />
      ) : null}
    </div>
  );
}

function PortfolioBreakdown() {
  const { totalPositionValue, totalCollateralUsd, totalBorrowedUsd, netWorthUsd, stateReady } = useVaults();
  if (!stateReady) {
    return (
      <div className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs space-y-2.5">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-3.5 w-full" />
        <Skeleton className="h-3.5 w-full" />
        <Skeleton className="h-3.5 w-2/3" />
      </div>
    );
  }
  const rows: Array<{ label: string; value: number; negative?: boolean }> = [
    { label: "Earn Deposits", value: totalPositionValue },
    { label: "Pledged Collateral", value: totalCollateralUsd },
    { label: "Borrowed Debt", value: totalBorrowedUsd, negative: true },
  ];
  return (
    <div className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs space-y-2.5">
      <h3 className="text-[15px] font-bold text-foreground">Net Worth Breakdown</h3>
      {rows.map((row) => (
        <div key={row.label} className="flex items-center justify-between text-[13px]">
          <span className="font-medium text-muted-foreground">{row.label}</span>
          <span className="font-semibold fazer-num text-foreground">
            {row.negative && row.value > 0 ? "-" : ""}${row.value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </div>
      ))}
      <div className="flex items-center justify-between text-[13px] pt-2 border-t fazer-hairline">
        <span className="font-semibold text-foreground">Net Worth</span>
        <span className="font-bold fazer-num text-foreground">
          ${netWorthUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
      </div>
    </div>
  );
}
