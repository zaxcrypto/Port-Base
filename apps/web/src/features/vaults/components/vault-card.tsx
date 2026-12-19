"use client";

import { useState, useRef, useEffect } from "react";
import Image from "next/image";
import { AlertTriangle } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { MarqueeText } from "@/components/marquee-text";
import type { Vault } from "../types";
import { getTokenLogo } from "@/lib/token-registry";
import { SafeLogo } from "./safe-logo";
import { getCuratorLogo } from "@/lib/curator-registry";

interface VaultCardProps {
  vault: Vault;
  userPosition?: number;
  onDeposit: (vault: Vault) => void;
  onWithdraw?: (vault: Vault) => void;
  onViewDetails: (vault: Vault) => void;
}

function MiniAllocationPie({ percent }: { percent: number }) {
  const radius = 5.5;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (percent / 100) * circumference;
  return (
    <svg className="size-3.5 shrink-0 -rotate-90" viewBox="0 0 16 16">
      <circle
        cx="8"
        cy="8"
        r={radius}
        className="stroke-muted-foreground/20 fill-none"
        strokeWidth="2.5"
      />
      <circle
        cx="8"
        cy="8"
        r={radius}
        className="stroke-sky-500 fill-none transition-all duration-300"
        strokeWidth="2.5"
        strokeDasharray={circumference}
        strokeDashoffset={strokeDashoffset}
        strokeLinecap="round"
      />
    </svg>
  );
}

function formatVaultAmount(num: number): string {
  if (num >= 1_000_000) {
    return (num / 1_000_000).toFixed(2) + "M";
  }
  if (num >= 1_000) {
    return (num / 1_000).toFixed(2) + "k";
  }
  if (num < 1) {
    return num.toFixed(3);
  }
  return num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 });
}

function formatUsdAllocation(amount: number): string {
  if (amount >= 1_000_000) {
    return `$${(amount / 1_000_000).toFixed(2)}M`;
  }
  if (amount >= 1_000) {
    return `$${(amount / 1_000).toFixed(2)}k`;
  }
  return `$${amount.toFixed(2)}`;
}

export function VaultCard({
  vault,
  userPosition,
  onDeposit,
  onWithdraw,
  onViewDetails,
}: VaultCardProps) {
  const [isExposureOpen, setIsExposureOpen] = useState(false);
  const exposureRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (exposureRef.current && !exposureRef.current.contains(e.target as Node)) {
        setIsExposureOpen(false);
      }
    }
    if (isExposureOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [isExposureOpen]);

  const isHighRisk = vault.riskTier === "High Risk" || vault.name.toLowerCase().includes("high yield");
  const hasPosition = typeof userPosition === "number" && userPosition > 0;
  // maxDepositUsdc === 0 means the vault's on-chain supply caps are full right now: inviting
  // a deposit would burn the user's time on a guaranteed revert, so the action is disabled
  // and labeled instead. undefined means capacity was never measured - treat as open.
  const atCapacity = vault.maxDepositUsdc === 0;
  const networkLabel = vault.network === "Base" ? "Base" : "Arc";
  const networkIcon = vault.network === "Base" ? "/brand/base.svg" : "/brand/arc-network.svg";

  return (
    <div className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs hover:border-border transition-all select-none">
      {/* Header: Name + Status + APY */}
      <div className="flex items-start justify-between gap-2.5 sm:gap-3 pb-3 border-b border-border/40">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
          {/* Official USDC Token Logo */}
          <div className="size-10 shrink-0">
            <Image
              src="/brand/usdc-token.svg"
              alt="USDC"
              width={40}
              height={40}
              className="size-full rounded-full"
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => onViewDetails(vault)}
                className="text-[14.5px] sm:text-[16px] font-bold tracking-tight text-foreground cursor-pointer flex items-center gap-1 text-left max-w-full min-w-0"
              >
                <MarqueeText text={vault.name} className="min-w-0" />
                {isHighRisk ? (
                  <AlertTriangle className="size-3.5 text-muted-foreground shrink-0 inline-block ml-0.5" />
                ) : null}
              </button>
            </div>

            <div className="flex items-center gap-1.5 mt-0.5 whitespace-nowrap min-w-0">
              <p className="text-[11px] sm:text-[11.5px] text-muted-foreground truncate">
                Curated by <span className="font-medium text-foreground">{vault.curator.name}</span>
              </p>
              <div className="size-3.5 rounded-full overflow-hidden shrink-0 ring-1 ring-border/40">
                <SafeLogo
                  src={vault.curator.logoUrl || getCuratorLogo(vault.curator.name)}
                  symbol={vault.curator.name}
                  size={14}
                />
              </div>
            </div>
          </div>
        </div>

        {/* APY Display */}
        <div className="text-right shrink-0">
          <p className="text-[10.5px] sm:text-[11px] text-muted-foreground whitespace-nowrap">Net APY</p>
          <p className="text-[17px] sm:text-[20px] font-bold text-sky-600 dark:text-sky-400 leading-tight fazer-num whitespace-nowrap">
            {vault.apy.toFixed(2)}%
          </p>
        </div>
      </div>

      {/* Mobile Metrics List (Morpho style: clean row-by-row label on left, value on right) */}
      <div className="sm:hidden space-y-2.5 py-3 border-t fazer-hairline text-xs">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground text-[12px]">Network</span>
          <div className="flex items-center gap-1.5 font-medium text-foreground text-[12px]">
            <Image
              src={networkIcon}
              alt={networkLabel}
              width={16}
              height={16}
              className="size-3.5 rounded-full shrink-0"
            />
            <span>{networkLabel}</span>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-muted-foreground text-[12px]">Total Deposits</span>
          <div className="flex items-center gap-1.5">
            <Image
              src="/brand/usdc-token.svg"
              alt="USDC"
              width={14}
              height={14}
              className="size-3.5 rounded-full"
            />
            <span className="font-semibold text-foreground text-[12px]">
              {formatVaultAmount(vault.tvl)} USDC
            </span>
            <span className="text-[10px] text-muted-foreground bg-muted/60 px-1.5 py-0.5 rounded-md font-medium">
              ${formatVaultAmount(vault.tvl)}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-muted-foreground text-[12px]">Liquidity</span>
          <div className="flex items-center gap-1.5">
            <Image
              src="/brand/usdc-token.svg"
              alt="USDC"
              width={14}
              height={14}
              className="size-3.5 rounded-full"
            />
            <span className="font-semibold text-foreground text-[12px]">
              {formatVaultAmount(vault.liquidity)} USDC
            </span>
            <span className="text-[10px] text-muted-foreground bg-muted/60 px-1.5 py-0.5 rounded-md font-medium">
              ${formatVaultAmount(vault.liquidity)}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-muted-foreground text-[12px]">Curator</span>
          <div className="flex items-center gap-1.5 font-medium text-foreground text-[12px]">
            <span>{vault.curator.name}</span>
            <div className="size-3.5 rounded-full overflow-hidden shrink-0 ring-1 ring-border/40">
              <SafeLogo
                src={vault.curator.logoUrl || getCuratorLogo(vault.curator.name)}
                symbol={vault.curator.name}
                size={14}
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-muted-foreground text-[12px]">Exposure</span>
          <div className="flex items-center -space-x-1.5">
            {vault.exposure.map((col) => (
              <div
                key={col.symbol}
                className="size-5 rounded-full ring-1.5 ring-card overflow-hidden bg-muted flex items-center justify-center shrink-0 shadow-2xs"
              >
                <SafeLogo
                  src={col.logoUrl || getTokenLogo(col.symbol)}
                  symbol={col.symbol}
                  size={20}
                />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Desktop 4-Column Balanced Row: Network | Total Deposits | Liquidity | Exposure */}
      <div className="hidden sm:flex items-start justify-between py-3.5 text-xs">
        <div>
          <span className="text-muted-foreground text-[11px] block">Network</span>
          <div className="h-6 flex items-center gap-1.5 mt-0.5">
            <Image
              src={networkIcon}
              alt={networkLabel}
              width={16}
              height={16}
              className="size-3.5 rounded-full shrink-0"
            />
            <span className="font-semibold text-foreground text-[12px]">{networkLabel}</span>
          </div>
        </div>

        <div>
          <span className="text-muted-foreground text-[11px] block">Total Deposits</span>
          <div className="h-6 flex items-center gap-1 mt-0.5">
            <span className="font-semibold text-foreground text-[12px]">
              {formatVaultAmount(vault.tvl)}
            </span>
            <span className="text-[10px] text-muted-foreground font-normal">USDC</span>
          </div>
        </div>

        <div>
          <span className="text-muted-foreground text-[11px] block">Available Liquidity</span>
          <div className="h-6 flex items-center gap-1 mt-0.5">
            <span className="font-semibold text-foreground text-[12px]">
              {formatVaultAmount(vault.liquidity)}
            </span>
            <span className="text-[10px] text-muted-foreground font-normal">USDC</span>
          </div>
        </div>

        {/* Exposure with stacked official token logos and slide-up popup */}
        <div className="relative" ref={exposureRef}>
          <span className="text-muted-foreground text-[11px] block">Exposure</span>
          <div className="h-6 flex items-center mt-0.5">
            <button
              type="button"
              onClick={() => setIsExposureOpen((prev) => !prev)}
              className="inline-flex items-center group cursor-pointer focus:outline-none"
              title="Click to view collateral token details"
            >
              <div className="flex items-center -space-x-1.5">
                {vault.exposure.slice(0, 4).map((col) => (
                  <div
                    key={col.symbol}
                    className="size-5 rounded-full ring-2 ring-card overflow-hidden bg-muted flex items-center justify-center shrink-0 shadow-2xs group-hover:scale-105 transition-transform"
                  >
                    <SafeLogo
                      src={col.logoUrl || getTokenLogo(col.symbol)}
                      symbol={col.symbol}
                      size={20}
                    />
                  </div>
                ))}
              </div>
              {vault.exposure.length > 4 ? (
                <span className="ml-1 text-[11px] font-semibold text-muted-foreground group-hover:text-foreground">
                  +{vault.exposure.length - 4}
                </span>
              ) : null}
            </button>
          </div>

          {/* Slide-up Popover (Anchored above Exposure) */}
          <AnimatePresence>
            {isExposureOpen ? (
              <div className="absolute bottom-full mb-2 right-0 z-40">
                <motion.div
                  initial={{ opacity: 0, y: 8, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 8, scale: 0.96 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="w-64 rounded-2xl bg-card border border-border/80 p-2 shadow-xl select-none"
                >
                  <div className="flex items-center justify-between px-2 pt-1 pb-1.5 border-b border-border/40 text-[10.5px] font-semibold text-muted-foreground">
                    <span>Collateral Asset</span>
                    <span>Allocation</span>
                  </div>

                  <div className="space-y-0.5 pt-1 max-h-56 overflow-y-auto thin-scrollbar">
                    {vault.exposure.map((col) => {
                      const allocUsd = (vault.tvl * col.allocationPercent) / 100;
                      return (
                        <div
                          key={col.symbol}
                          className="flex items-center justify-between py-1.5 px-2 rounded-xl hover:bg-muted/50 transition-colors text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <div className="size-5 rounded-full overflow-hidden shrink-0 ring-1 ring-border/40">
                              <SafeLogo
                                src={col.logoUrl || getTokenLogo(col.symbol)}
                                symbol={col.symbol}
                                size={20}
                              />
                            </div>
                            <div className="flex items-center gap-1">
                              <span className="font-semibold text-foreground text-[12px]">
                                {col.symbol}
                              </span>
                              {col.symbol === "USDC" ? (
                                <span className="text-[9.5px] text-muted-foreground bg-muted px-1 rounded-sm">
                                  Idle
                                </span>
                              ) : null}
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground text-[11.5px] fazer-num">
                              {formatUsdAllocation(allocUsd)}
                            </span>
                            <MiniAllocationPie percent={col.allocationPercent} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </motion.div>
              </div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>

      {/* User Position Indicator (if any) */}
      {typeof userPosition === "number" && userPosition > 0 ? (
        <div className="mb-3 p-2.5 rounded-xl bg-muted/40 border border-border/40 flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Your Deposited Position</span>
          <span className="font-bold text-foreground">${userPosition.toFixed(2)} USDC</span>
        </div>
      ) : null}

      {/* Mobile Action Buttons - Withdraw appears wherever a real position exists */}
      <div className={hasPosition && onWithdraw ? "sm:hidden pt-1 grid grid-cols-3 gap-2" : "sm:hidden pt-1 grid grid-cols-2 gap-2"}>
        <button
          type="button"
          onClick={() => onViewDetails(vault)}
          className="h-11 rounded-full bg-muted/70 hover:bg-muted text-foreground text-[12.5px] font-semibold tracking-tight transition-all cursor-pointer flex items-center justify-center px-2 whitespace-nowrap"
        >
          Details
        </button>
        {hasPosition && onWithdraw ? (
          <button
            type="button"
            onClick={() => onWithdraw(vault)}
            className="h-11 rounded-full bg-muted/70 hover:bg-muted text-foreground text-[12.5px] font-semibold tracking-tight transition-all cursor-pointer flex items-center justify-center px-2 whitespace-nowrap"
          >
            Withdraw
          </button>
        ) : null}
        <button
          type="button"
          disabled={atCapacity}
          onClick={() => onDeposit(vault)}
          className={atCapacity
            ? "h-11 rounded-full bg-muted/60 text-muted-foreground text-[12.5px] font-semibold tracking-tight flex items-center justify-center px-2 whitespace-nowrap cursor-not-allowed opacity-70"
            : "h-11 w-full rounded-full bg-theme-btn text-white text-[12.5px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center px-2 whitespace-nowrap"}
        >
          {atCapacity ? "At Capacity" : "Deposit"}
        </button>
      </div>

      {/* Desktop Action Buttons (Details, Withdraw when positioned, Deposit) */}
      <div className={hasPosition && onWithdraw ? "hidden sm:grid sm:grid-cols-3 gap-2 pt-1 border-t fazer-hairline" : "hidden sm:grid sm:grid-cols-2 gap-2 pt-1 border-t fazer-hairline"}>
        <button
          type="button"
          onClick={() => onViewDetails(vault)}
          className="h-10 rounded-full bg-muted/70 hover:bg-muted text-foreground text-[13px] font-semibold tracking-tight transition-all cursor-pointer flex items-center justify-center whitespace-nowrap"
        >
          Details
        </button>

        {hasPosition && onWithdraw ? (
          <button
            type="button"
            onClick={() => onWithdraw(vault)}
            className="h-10 rounded-full bg-muted/70 hover:bg-muted text-foreground text-[13px] font-semibold tracking-tight transition-all cursor-pointer flex items-center justify-center whitespace-nowrap"
          >
            Withdraw
          </button>
        ) : null}

        <button
          type="button"
          disabled={atCapacity}
          onClick={() => onDeposit(vault)}
          className={atCapacity
            ? "h-10 rounded-full bg-muted/60 text-muted-foreground text-[13px] font-semibold tracking-tight flex items-center justify-center whitespace-nowrap cursor-not-allowed opacity-70"
            : "h-10 rounded-full bg-theme-btn text-white text-[13px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center whitespace-nowrap"}
        >
          {atCapacity ? "At Capacity" : "Deposit"}
        </button>
      </div>
    </div>
  );
}
