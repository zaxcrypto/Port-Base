"use client";

import Image from "next/image";
import { DrawerPortal } from "@/components/drawer-shell";
import { motion, AnimatePresence } from "motion/react";
import { X, ShieldCheck, ArrowUpRight, TrendingUp, AlertCircle, Percent } from "lucide-react";
import { useIsMounted } from "@/lib/use-is-mounted";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";
import { SafeLogo } from "./safe-logo";
import { useVaults } from "../vault-context";
import type { Vault } from "../types";
import { getTokenLogo } from "@/lib/token-registry";
import { getCuratorLogo } from "@/lib/curator-registry";

export interface VaultDetailsDrawerProps {
  vault: Vault | null;
  isOpen: boolean;
  onClose: () => void;
  onDepositClick: (vault: Vault) => void;
  onWithdrawClick: (vault: Vault) => void;
}

export function VaultDetailsDrawer({
  vault,
  isOpen,
  onClose,
  onDepositClick,
  onWithdrawClick,
}: VaultDetailsDrawerProps) {
  const mounted = useIsMounted();
  const { positions } = useVaults();

  useLockBodyScroll(isOpen);

  if (!mounted || !vault) return null;

  const currentPos = positions.find((p) => p.vaultId === vault.id);
  const currentPosValue = currentPos ? currentPos.currentValueUsdc : 0;

  const formatVaultAmount = (num: number) => {
    if (num >= 1_000_000) return (num / 1_000_000).toFixed(2) + "M";
    if (num >= 1_000) return (num / 1_000).toFixed(2) + "k";
    if (num < 1) return num.toFixed(3);
    return num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  };

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-[110]">
      {/* Slide-up Bottom Sheet Drawer */}
      <motion.div
        layout
        role="dialog"
        aria-modal="true"
        aria-label={`${vault.name} Details`}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
          layout: { duration: 0.25, ease: [0.16, 1, 0.3, 1] },
        }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[90dvh] transform-gpu"
      >
            {/* Top native drag pill */}
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            {/* Header */}
            <div className="flex items-center justify-between px-6 pt-3 pb-3 border-b border-border/40 shrink-0">
              <div className="flex items-center gap-3">
                <div className="size-10 shrink-0">
                  <Image
                    src="/brand/usdc-token.svg"
                    alt="USDC"
                    width={40}
                    height={40}
                    className="size-full rounded-full"
                  />
                </div>

                <div>
                  <h2 className="text-[18px] font-bold tracking-tight text-foreground">
                    {vault.name}
                  </h2>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Image
                      src={vault.network === "Base" ? "/brand/base.svg" : "/brand/arc-network.svg"}
                      alt={vault.network}
                      width={12}
                      height={12}
                      className="size-3.5 rounded-full"
                    />
                    <span>{vault.network === "Base" ? "Base · Morpho" : "Arc Testnet · Morpho Blue"}</span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-5 thin-scrollbar">
              {/* APY & Key Metrics Card */}
              <div className="rounded-2xl bg-muted/40 border border-border/70 p-4">
                <div className="flex items-baseline justify-between pb-3 border-b border-border/40">
                  <div>
                    <span className="text-xs text-muted-foreground">Current Net APY</span>
                    <p className="text-[26px] font-bold text-success leading-tight mt-0.5">
                      {vault.apy.toFixed(2)}%
                    </p>
                  </div>
                  <div className="text-right text-xs">
                    <span className="text-muted-foreground">Base APY: {vault.baseApy.toFixed(2)}%</span>
                    {vault.rewardsApy ? (
                      <p className="text-success font-medium">
                        + {vault.rewardsApy.toFixed(2)}% Rewards
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-3 text-xs">
                  <div>
                    <span className="text-muted-foreground">Total Deposits (TVL)</span>
                    <p className="font-semibold text-foreground mt-0.5">
                      ${formatVaultAmount(vault.tvl)} USDC
                    </p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Available Liquidity</span>
                    <p className="font-semibold text-foreground mt-0.5">
                      ${formatVaultAmount(vault.liquidity)} USDC
                    </p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Management Fee</span>
                    <p className="font-semibold text-foreground mt-0.5">{vault.managementFee}%</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Performance Fee</span>
                    <p className="font-semibold text-foreground mt-0.5">{vault.performanceFee}%</p>
                  </div>
                </div>
              </div>

              {/* Your Position (if any) */}
              {currentPosValue > 0 ? (
                <div className="rounded-2xl bg-card border border-border/80 p-4 flex items-center justify-between text-xs">
                  <div>
                    <span className="text-muted-foreground">Your Position</span>
                    <p className="text-[17px] font-bold text-foreground mt-0.5">
                      ${currentPosValue.toFixed(2)} USDC
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onWithdrawClick(vault);
                    }}
                    className="px-4 py-2 rounded-full bg-muted/80 hover:bg-muted text-foreground text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Withdraw
                  </button>
                </div>
              ) : null}

              {/* Strategy & Description */}
              <div className="space-y-1.5 text-xs">
                <h4 className="font-bold text-foreground text-[13px]">Vault Strategy</h4>
                <p className="text-muted-foreground leading-relaxed">{vault.strategy}</p>
                <p className="text-muted-foreground/80 leading-relaxed pt-1">{vault.description}</p>
              </div>

              {/* Curator Info */}
              <div className="rounded-2xl bg-card border border-border/80 p-4 space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Curator</span>
                  <div className="flex items-center gap-1.5 font-semibold text-foreground">
                    <span>{vault.curator.name}</span>
                    <div className="size-4 rounded-full overflow-hidden shrink-0 ring-1 ring-border/40">
                      <SafeLogo
                        src={vault.curator.logoUrl || getCuratorLogo(vault.curator.name)}
                        symbol={vault.curator.name}
                        size={16}
                      />
                    </div>
                  </div>
                </div>
                {vault.curator.description ? (
                  <p className="text-muted-foreground pt-1">{vault.curator.description}</p>
                ) : null}
              </div>

              {/* Collateral Allocations */}
              <div className="space-y-2 text-xs">
                <h4 className="font-bold text-foreground text-[13px]">Collateral Allocation</h4>
                <div className="space-y-1.5">
                  {vault.exposure.map((item) => (
                    <div
                      key={item.symbol}
                      className="flex items-center justify-between p-2.5 rounded-xl bg-card border border-border/60"
                    >
                      <div className="flex items-center gap-2">
                        <div className="size-5 rounded-full overflow-hidden shrink-0 ring-1 ring-border/40">
                          <SafeLogo
                            src={item.logoUrl || getTokenLogo(item.symbol)}
                            symbol={item.symbol}
                            size={20}
                          />
                        </div>
                        <div className="flex flex-col">
                          <span className="font-bold text-foreground text-[12px]">{item.symbol}</span>
                          <span className="text-muted-foreground text-[10.5px]">{item.name}</span>
                        </div>
                      </div>
                      <span className="font-semibold text-foreground">{item.allocationPercent}%</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Historical APY Trend (7-Day Simulation): testnet demo vaults only - live Base
                  vaults never show simulated data or a demo disclaimer. */}
              {vault.network !== "Base" ? (
              <>
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-foreground text-[13px]">Historical APY Trend</h4>
                  <span className="text-muted-foreground text-[11px]">Last 30 Days</span>
                </div>
                <div className="flex items-end justify-between gap-1.5 h-20 pt-2 px-2 bg-muted/30 rounded-xl border border-border/40">
                  {vault.historicalApy.map((pt, i) => (
                    <div key={i} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                      <div
                        className="w-full max-w-[28px] rounded-t-sm bg-success/80 transition-all hover:bg-success-hover"
                        style={{ height: `${(pt.apy / 6.5) * 100}%` }}
                        title={`${pt.date}: ${pt.apy}%`}
                      />
                      <span className="text-[9px] text-muted-foreground truncate w-full text-center">
                        {pt.date.replace("Day -", "-")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Disclaimer */}
              <div className="flex items-start gap-2 p-3 rounded-xl bg-muted/30 border border-border/50 text-[11px] text-muted-foreground leading-relaxed">
                <AlertCircle className="size-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <span>
                  Demo simulation only.
                </span>
              </div>
              </>
              ) : null}
            </div>

            {/* Bottom Actions */}
            <div className="px-4 sm:px-5 pt-3.5 pb-[max(20px,env(safe-area-inset-bottom))] sm:pb-4 border-t fazer-hairline flex items-center justify-between gap-2 sm:gap-2.5 shrink-0 bg-card">
              {vault.morphoUrl ? (
                <a
                  href={vault.morphoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-11 px-3 sm:px-4 rounded-full bg-muted/70 hover:bg-muted text-foreground text-[12.5px] sm:text-[13.5px] font-semibold tracking-tight transition-all cursor-pointer inline-flex items-center justify-center gap-1 sm:gap-1.5 shrink-0 whitespace-nowrap group"
                  title="View on Morpho Blue"
                >
                  <span>More Info</span>
                  <ArrowUpRight className="size-3.5 sm:size-4 text-muted-foreground group-hover:text-foreground group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all" />
                </a>
              ) : null}

              <div className="flex items-center gap-2 sm:gap-2.5 flex-1 justify-end min-w-0">
                {currentPosValue > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onWithdrawClick(vault);
                    }}
                    className="h-11 px-3.5 sm:px-5 rounded-full bg-muted/80 hover:bg-muted text-foreground text-[12.5px] sm:text-[13.5px] font-semibold transition-all cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    Withdraw
                  </button>
                ) : null}

                {vault.maxDepositUsdc === 0 ? (
                  <div
                    className="h-11 flex-1 sm:flex-initial sm:min-w-[170px] px-3.5 sm:px-7 rounded-full bg-muted/60 text-muted-foreground text-[12.5px] sm:text-[13.5px] font-semibold tracking-tight flex items-center justify-center cursor-not-allowed opacity-80 whitespace-nowrap"
                    title="This vault's on-chain deposit cap is full right now"
                  >
                    At Capacity
                  </div>
                ) : (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onDepositClick(vault);
                  }}
                  className="h-11 flex-1 sm:flex-initial sm:min-w-[170px] px-3.5 sm:px-7 rounded-full bg-theme-btn text-white text-[12.5px] sm:text-[13.5px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center whitespace-nowrap"
                >
                  Deposit USDC
                </button>
                )}
              </div>
            </div>
          </motion.div>
    </DrawerPortal>
  );
}

