"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useLayoutEffect, useState } from "react";
import { ChevronDown, ArrowUpRight } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { useVaults } from "@/features/vaults/vault-context";
import { useNetworkMode } from "@/lib/network-mode-client";
import { VaultWithdrawDrawer } from "@/features/vaults/components/vault-withdraw-drawer";
import { VaultRepayDrawer } from "@/features/vaults/components/vault-repay-drawer";
import { MarqueeText } from "@/components/marquee-text";
import { formatStockAmount } from "@/lib/tokenized-stocks";
import type { UserBorrowPosition, UserVaultPosition, Vault } from "@/features/vaults/types";
import { cn } from "@/lib/utils";

function formatSignedUsd(value: number): string {
  const formatted = Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return value < 0 ? `-$${formatted}` : `$${formatted}`;
}

export interface DefiPositionListProps {
  selectedWalletFilter?: string;
  inDrawer?: boolean;
}

export function DefiPositionList({
  selectedWalletFilter = "All Wallets",
  inDrawer = false,
}: DefiPositionListProps) {
  const { positions, vaults, borrowPositions, borrowMarkets, requestVaultData } = useVaults();
  const [networkMode] = useNetworkMode();
  const isMainnet = networkMode === "mainnet";
  const [expandedVaultId, setExpandedVaultId] = useState<string | null>(null);
  const [withdrawTarget, setWithdrawTarget] = useState<{
    vault: Vault;
    position: UserVaultPosition;
  } | null>(null);
  const [repayTarget, setRepayTarget] = useState<UserBorrowPosition | null>(null);

  useLayoutEffect(() => () => {
    setWithdrawTarget(null);
    setRepayTarget(null);
  }, []);

  // This list only mounts when its tab/section is visible, so mounting is the "actually shown" signal.
  useEffect(() => {
    requestVaultData();
  }, [requestVaultData]);

  // Filter positions by selected wallet filter
  const filteredPositions = positions.filter((pos) => {
    if (pos.currentValueUsdc <= 0) return false;

    const provider = pos.walletProvider || "circle";
    if (selectedWalletFilter === "Circle Wallet") {
      return provider === "circle";
    }
    if (selectedWalletFilter === "Rabby Wallet") {
      return provider === "rabby";
    }
    if (selectedWalletFilter === "OKX Wallet") {
      return provider === "okx";
    }
    // "All Wallets" includes all
    return true;
  });

  const toggleExpand = (vaultId: string) => {
    setExpandedVaultId((prev) => (prev === vaultId ? null : vaultId));
  };

  const handleWithdrawClick = (
    e: React.MouseEvent,
    position: UserVaultPosition
  ) => {
    e.stopPropagation();

    // Flexible lookup with fallback to ensure withdraw modal always opens
    let vault = vaults.find(
      (v) =>
        v.id === position.vaultId ||
        v.name.toLowerCase() === position.vaultName.toLowerCase() ||
        v.name.toLowerCase().includes(position.vaultName.toLowerCase()) ||
        position.vaultName.toLowerCase().includes(v.name.toLowerCase()) ||
        v.id.includes(position.vaultId) ||
        position.vaultId.includes(v.id)
    );

    if (!vault) {
      vault = {
        id: position.vaultId,
        name: position.vaultName,
        symbol: "USDC",
        network: position.network,
        curator: {
          name: "Morpho",
          avatarText: "MO",
          verified: true,
          description: `Curated lending facility on Morpho Blue on ${position.network}.`,
        },
        apy: position.apy || 2.04,
        baseApy: position.apy || 2.04,
        rewardsApy: 0,
        tvl: 5_290_000,
        liquidity: 5_290_000,
        managementFee: 0,
        performanceFee: 0,
        status: "active",
        exposure: [],
        description: `${position.vaultName} on Morpho Blue on ${position.network} network.`,
        strategy: "Automated lending facility on Morpho Blue.",
        riskTier: "Low Risk",
        historicalApy: [],
      };
    }

    setWithdrawTarget({ vault, position });
  };

  const activeBorrows = isMainnet
    ? borrowPositions.filter((p) => p.borrowedUsdc > 0 || p.collateralShares > 0)
    : [];

  if (filteredPositions.length === 0 && activeBorrows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center p-8 text-center rounded-[24px] bg-card border border-border/80 shadow-[0_2px_8px_rgba(0,0,0,0.02)] my-2">
        <h3 className="text-[16px] font-bold text-foreground tracking-tight">
          No Active DeFi Positions
        </h3>
        <p className="text-[13px] text-muted-foreground max-w-xs mt-1 mb-4 leading-normal">
          {selectedWalletFilter !== "All Wallets"
            ? `No vault deposits found for ${selectedWalletFilter}. Switch filters or deposit to start earning.`
            : `Deposit USDC into curated Morpho vaults on ${isMainnet ? "Base" : "Arc"} network to start earning automated institutional yield.`}
        </p>
        <Link
          href="/vaults"
          className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full bg-theme-btn text-white text-[13px] font-semibold tracking-tight shadow-none hover:opacity-90 active:scale-95 transition-all"
        >
          <span>Explore Vaults</span>
          <ArrowUpRight className="size-3.5" />
        </Link>
      </div>
    );
  }

  return (
    <>
      <div className={cn("space-y-2.5", inDrawer ? "pb-4" : "pb-28 md:pb-6")}>
        {filteredPositions.map((pos) => {
          const isExpanded = expandedVaultId === pos.vaultId;
          const protocolName = pos.protocol || "Morpho";
          const protocolIcon = pos.protocolIcon || "/brand/tokens/morpho.svg";

          return (
            <div
              key={pos.vaultId}
              className={cn(
                "rounded-[22px] bg-card border border-border/80 shadow-[0_2px_8px_rgba(0,0,0,0.02)] transition-all overflow-hidden",
                isExpanded ? "border-border ring-1 ring-border/50" : "hover:border-border"
              )}
            >
              {/* Collapsed Header / Position Row */}
              <div
                role="button"
                tabIndex={0}
                onClick={() => toggleExpand(pos.vaultId)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggleExpand(pos.vaultId);
                  }
                }}
                className="w-full flex items-center justify-between p-3.5 sm:p-4 text-left cursor-pointer select-none transition-colors"
                aria-expanded={isExpanded}
                aria-label={`${protocolName} ${pos.vaultName} position`}
              >
                {/* Left: Protocol Icon, Name, and Quick Withdraw Action (Pure White / Theme style, no blue) */}
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative size-11 shrink-0 rounded-full bg-muted/40 p-1 flex items-center justify-center border border-border/60">
                    <Image
                      src={protocolIcon}
                      alt={protocolName}
                      width={36}
                      height={36}
                      className="size-8 object-contain rounded-full"
                    />
                  </div>

                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-[15px] sm:text-[16px] font-bold tracking-tight text-foreground truncate">
                      {protocolName}
                    </span>

                    {/* Quick Withdraw Pill Button (Porcelain white in light mode, card glass in dark mode) */}
                    <button
                      type="button"
                      onClick={(e) => handleWithdrawClick(e, pos)}
                      className="inline-flex items-center px-3 py-1 rounded-full bg-white dark:bg-card text-foreground border border-border shadow-none hover:bg-neutral-50 dark:hover:bg-white/10 text-[12px] font-semibold transition-all active:scale-95 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Withdraw
                    </button>
                  </div>
                </div>

                {/* Right: Total Current Position Value & Expand Chevron */}
                <div className="flex items-center gap-2.5 shrink-0 pl-2">
                  <div className="text-right">
                    <span className="text-[15px] sm:text-[16px] font-bold tracking-tight text-foreground">
                      ${pos.currentValueUsdc.toLocaleString("en-US", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </span>
                  </div>

                  <ChevronDown
                    className={cn(
                      "size-4 text-muted-foreground transition-transform duration-200",
                      isExpanded && "rotate-180"
                    )}
                  />
                </div>
              </div>

              {/* Expandable Position Details Drawer */}
              <AnimatePresence initial={false}>
                {isExpanded ? (
                  <motion.div
                    key="expanded-details"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.22, ease: "easeOut" }}
                    className="overflow-hidden border-t fazer-hairline bg-muted/20"
                  >
                    <div className="p-4 sm:p-4.5 pt-3.5 space-y-3.5">
                      {/* Sub-header: Yield Vault Name & Current Value */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white dark:bg-card text-foreground border border-border/80 shadow-2xs shrink-0 whitespace-nowrap">
                            Yield
                          </span>
                          <MarqueeText text={pos.vaultName} className="text-[13.5px] sm:text-[14px] font-bold text-foreground tracking-tight min-w-0" />
                        </div>
                        <span className="text-[13.5px] sm:text-[14px] font-bold text-foreground fazer-num whitespace-nowrap shrink-0">
                          ${pos.currentValueUsdc.toLocaleString("en-US", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>

                      {/* 3-Column Metrics: SUPPLIED | AMOUNT | USD VALUE */}
                      <div className="grid grid-cols-3 gap-2 py-2 px-3 rounded-2xl bg-card border border-border/70 text-left">
                        {/* Supplied Token */}
                        <div>
                          <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                            Supplied
                          </div>
                          <div className="flex items-center gap-1.5 mt-1.5">
                            <Image
                              src="/brand/usdc-token.svg"
                              alt="USDC"
                              width={20}
                              height={20}
                              className="size-5 rounded-full shrink-0"
                            />
                            <span className="text-[13px] font-bold text-foreground">
                              USDC
                            </span>
                          </div>
                        </div>

                        {/* Supplied Amount (Perfect Center Column Alignment) */}
                        <div className="text-center">
                          <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                            Amount
                          </div>
                          <div className="text-[13px] font-bold text-foreground mt-1.5 truncate">
                            {pos.currentValueUsdc.toLocaleString("en-US", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 4,
                            })}
                          </div>
                        </div>

                        {/* USD Value */}
                        <div className="text-right">
                          <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                            USD Value
                          </div>
                          <div className="text-[13px] font-bold text-foreground mt-1.5">
                            ${pos.currentValueUsdc.toLocaleString("en-US", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </div>
                        </div>
                      </div>

                      {/* Action Buttons: View Details & Withdraw (Exact 2-column balanced grid matching VaultCard style) */}
                      <div className="grid grid-cols-2 gap-2.5 pt-2 border-t fazer-hairline">
                        <Link
                          href={`/vaults?vault=${encodeURIComponent(pos.vaultId)}`}
                          className="h-10 rounded-full bg-white dark:bg-card border border-border/80 text-foreground hover:bg-neutral-50 dark:hover:bg-white/10 text-[13px] sm:text-[13.5px] font-semibold tracking-tight transition-all active:scale-95 cursor-pointer flex items-center justify-center gap-1.5 shadow-none select-none whitespace-nowrap px-3"
                        >
                          <span>View Details</span>
                          <ArrowUpRight className="size-3.5 text-muted-foreground shrink-0" />
                        </Link>

                        <button
                          type="button"
                          onClick={(e) => handleWithdrawClick(e, pos)}
                          className="h-10 rounded-full bg-theme-btn text-white text-[13px] sm:text-[13.5px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center select-none whitespace-nowrap px-3"
                        >
                          Withdraw
                        </button>
                      </div>
                    </div>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          );
        })}

        {activeBorrows.map((pos) => {
          const expandKey = `borrow:${pos.id}`;
          const isExpanded = expandedVaultId === expandKey;
          const market = borrowMarkets.find((m) => m.id === pos.marketId || m.symbol === pos.collateralSymbol);
          const priceUsd = market?.priceUsd ?? null;
          const collateralUsd = priceUsd !== null ? pos.collateralShares * priceUsd : null;
          const netUsd = collateralUsd !== null ? collateralUsd - pos.borrowedUsdc : -pos.borrowedUsdc;

          return (
            <div
              key={expandKey}
              className={cn(
                "rounded-[22px] bg-card border border-border/80 shadow-[0_2px_8px_rgba(0,0,0,0.02)] transition-all overflow-hidden",
                isExpanded ? "border-border ring-1 ring-border/50" : "hover:border-border"
              )}
            >
              {/* Collapsed Header / Borrow Position Row */}
              <div
                role="button"
                tabIndex={0}
                onClick={() => toggleExpand(expandKey)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggleExpand(expandKey);
                  }
                }}
                className="w-full flex items-center justify-between p-3.5 sm:p-4 text-left cursor-pointer select-none transition-colors"
                aria-expanded={isExpanded}
                aria-label={`Morpho ${pos.collateralSymbol} borrow position`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative size-11 shrink-0 rounded-full bg-muted/40 p-1 flex items-center justify-center border border-border/60">
                    <Image
                      src="/brand/tokens/morpho.svg"
                      alt="Morpho"
                      width={36}
                      height={36}
                      className="size-8 object-contain rounded-full"
                    />
                  </div>

                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-[15px] sm:text-[16px] font-bold tracking-tight text-foreground truncate">
                      Morpho
                    </span>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRepayTarget(pos);
                      }}
                      className="inline-flex items-center px-3 py-1 rounded-full bg-white dark:bg-card text-foreground border border-border shadow-none hover:bg-neutral-50 dark:hover:bg-white/10 text-[12px] font-semibold transition-all active:scale-95 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Repay
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0 pl-2">
                  <div className="text-right">
                    <span className="text-[15px] sm:text-[16px] font-bold tracking-tight text-foreground fazer-num whitespace-nowrap">
                      {formatSignedUsd(netUsd)}
                    </span>
                  </div>

                  <ChevronDown
                    className={cn(
                      "size-4 text-muted-foreground transition-transform duration-200",
                      isExpanded && "rotate-180"
                    )}
                  />
                </div>
              </div>

              <AnimatePresence initial={false}>
                {isExpanded ? (
                  <motion.div
                    key="expanded-borrow-details"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.22, ease: "easeOut" }}
                    className="overflow-hidden border-t fazer-hairline bg-muted/20"
                  >
                    <div className="p-4 sm:p-4.5 pt-3.5 space-y-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white dark:bg-card text-foreground border border-border/80 shadow-2xs shrink-0 whitespace-nowrap">
                            Borrow
                          </span>
                          <MarqueeText
                            text={`${pos.collateralSymbol} Collateral`}
                            className="text-[13.5px] sm:text-[14px] font-bold text-foreground tracking-tight min-w-0"
                          />
                        </div>
                        <span className="text-[13.5px] sm:text-[14px] font-bold text-foreground fazer-num whitespace-nowrap shrink-0">
                          {formatSignedUsd(netUsd)}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 py-2 px-3 rounded-2xl bg-card border border-border/70 text-left">
                        <div className="min-w-0">
                          <div className="text-[10.5px] sm:text-[11px] font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">
                            Collateral
                          </div>
                          <MarqueeText
                            text={`${formatStockAmount(pos.collateralShares)} ${pos.collateralSymbol}`}
                            className="text-[12.5px] sm:text-[13px] font-bold text-foreground mt-1.5 fazer-num"
                          />
                        </div>

                        <div className="min-w-0 text-center">
                          <div className="text-[10.5px] sm:text-[11px] font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">
                            Borrowed
                          </div>
                          <div className="text-[12.5px] sm:text-[13px] font-bold text-foreground mt-1.5 fazer-num whitespace-nowrap">
                            ${pos.borrowedUsdc.toLocaleString("en-US", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </div>
                        </div>

                        <div className="min-w-0 text-right">
                          <div className="text-[10.5px] sm:text-[11px] font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">
                            Net Value
                          </div>
                          <div className="text-[12.5px] sm:text-[13px] font-bold text-foreground mt-1.5 fazer-num whitespace-nowrap">
                            {formatSignedUsd(netUsd)}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5 pt-2 border-t fazer-hairline">
                        <Link
                          href="/vaults"
                          className="h-10 rounded-full bg-white dark:bg-card border border-border/80 text-foreground hover:bg-neutral-50 dark:hover:bg-white/10 text-[13px] sm:text-[13.5px] font-semibold tracking-tight transition-all active:scale-95 cursor-pointer flex items-center justify-center gap-1.5 shadow-none select-none whitespace-nowrap px-3"
                        >
                          <span>View Vaults</span>
                          <ArrowUpRight className="size-3.5 text-muted-foreground shrink-0" />
                        </Link>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRepayTarget(pos);
                          }}
                          className="h-10 rounded-full bg-theme-btn text-white text-[13px] sm:text-[13.5px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center select-none whitespace-nowrap px-3"
                        >
                          Repay
                        </button>
                      </div>
                    </div>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          );
        })}
      </div>

      {/* Existing Earn Kit / Morpho Withdrawal Flow Modal */}
      {withdrawTarget ? (
        <VaultWithdrawDrawer
          vault={withdrawTarget.vault}
          position={withdrawTarget.position}
          isOpen={Boolean(withdrawTarget)}
          onClose={() => setWithdrawTarget(null)}
        />
      ) : null}

      {/* Existing Morpho Blue Repay Flow Modal */}
      {repayTarget ? (
        <VaultRepayDrawer
          position={repayTarget}
          isOpen={Boolean(repayTarget)}
          onClose={() => setRepayTarget(null)}
        />
      ) : null}
    </>
  );
}
