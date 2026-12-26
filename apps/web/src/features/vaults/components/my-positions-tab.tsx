"use client";

import Image from "next/image";
import { ArrowDownToLine, ArrowUpFromLine, Inbox } from "lucide-react";
import { MarqueeText } from "@/components/marquee-text";
import { useVaults } from "../vault-context";
import { formatStockAmount } from "@/lib/tokenized-stocks";
import { VaultPositionCardSkeleton } from "./vault-card-skeleton";
import { cn } from "@/lib/utils";
import type { UserBorrowPosition, Vault, UserVaultPosition } from "../types";

interface MyPositionsTabProps {
  onDepositMore: (vault: Vault) => void;
  onWithdraw: (vault: Vault, position: UserVaultPosition) => void;
  onExploreVaults: () => void;
  onRepay: (position: UserBorrowPosition) => void;
  /** Base Mainnet only: borrowing is unavailable on the testnet rail. */
  onBorrow?: () => void;
}

function healthFactor(pos: UserBorrowPosition, priceUsd: number): number {
  if (pos.borrowedUsdc <= 0) return Infinity;
  return (pos.collateralShares * priceUsd * pos.lltv) / pos.borrowedUsdc;
}

function hfClass(hf: number): string {
  if (hf >= 1.5) return "text-success";
  if (hf >= 1.2) return "text-amber-800 dark:text-amber-400";
  return "text-destructive";
}

export function formatCompactShares(shares: number): string {
  if (!Number.isFinite(shares)) return "0.00";
  const abs = Math.abs(shares);
  if (abs >= 1e12) return `${(shares / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(shares / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(shares / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(shares / 1e3).toFixed(2)}K`;
  return shares.toFixed(2);
}

/**
 * Formats accrued vault yield compactly on a single line: 2 decimals for normal amounts
 * (`+$0.08`), 4 decimals for tiny real yield (`+$0.0008`), and `+<$0.0001` below that.
 */
export function formatAccruedYield(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "+$0.00";
  if (amount < 0.0001) return "+<$0.0001";
  if (amount < 0.01) return `+$${amount.toFixed(4)}`;
  return `+$${amount.toFixed(2)}`;
}

function hfLabel(hf: number): string {
  if (hf >= 1.5) return "Safe";
  if (hf >= 1.2) return "Moderate";
  return "High Risk";
}

export function MyPositionsTab({
  onDepositMore,
  onWithdraw,
  onExploreVaults,
  onRepay,
  onBorrow,
}: MyPositionsTabProps) {
  const { positions, vaults, borrowPositions, borrowMarkets, stateReady } = useVaults();

  // Before the first live state read (and with no last-known-good snapshot) show structured
  // skeleton cards mirroring the real position card anatomy - never blank boxes that pop
  // into positions seconds later.
  if (!stateReady) {
    return (
      <div className="space-y-3.5 pt-1 pb-4">
        {[0, 1].map((i) => (
          <VaultPositionCardSkeleton key={i} />
        ))}
      </div>
    );
  }

  const activePositions = positions.filter((p) => p.currentValueUsdc > 0);
  const activeBorrows = borrowPositions.filter((p) => p.borrowedUsdc > 0);

  if (activePositions.length === 0 && activeBorrows.length === 0) {
    return (
      <div className="py-12 px-4 text-center select-none">
        <div className="size-14 rounded-full bg-muted/60 text-muted-foreground flex items-center justify-center mx-auto mb-3">
          <Inbox className="size-6" />
        </div>
        <h3 className="text-[16px] font-bold text-foreground">No Active Positions</h3>
        <p className="fazer-meta mt-1 max-w-sm mx-auto">
          {onBorrow
            ? "You haven't deposited USDC into any vaults or borrowed against your tokenized stocks yet."
            : "You haven't deposited USDC into any vaults yet."}
        </p>
        <div className="mt-4 flex items-center justify-center gap-2">
          <button
            type="button"
            onClick={onExploreVaults}
            className="px-5 h-10 rounded-full bg-theme-btn text-white text-xs font-semibold shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer whitespace-nowrap"
          >
            Explore Vaults
          </button>
          {onBorrow ? (
            <button
              type="button"
              onClick={onBorrow}
              className="px-5 h-10 rounded-full bg-muted/70 hover:bg-muted text-foreground text-xs font-semibold transition-all cursor-pointer whitespace-nowrap"
            >
              Borrow USDC
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3.5 pt-1 pb-4 select-none">
      {activePositions.length > 0 ? (
        <h3 className="text-[13px] font-bold text-muted-foreground px-1 pt-1">Earn Positions</h3>
      ) : null}

      {activePositions.map((pos) => {
        const vault = vaults.find((v) => v.id === pos.vaultId);
        if (!vault) return null;

        return (
          <div
            key={pos.vaultId}
            className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs hover:border-border transition-all"
          >
            {/* Header: Vault Name & Current Position */}
            <div className="flex items-start justify-between gap-2.5 pb-3 border-b border-border/40">
              <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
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
                    <MarqueeText text={pos.vaultName} className="font-bold text-[14px] sm:text-[15px] text-foreground" />
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] sm:text-[12px] text-muted-foreground mt-0.5 whitespace-nowrap min-w-0">
                    <span>
                      <span className="hidden sm:inline">Deposited </span>
                      {new Date(pos.depositDate).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                    </span>
                    <span className="shrink-0">·</span>
                    <Image
                      src={pos.network === "Base" ? "/brand/base.svg" : "/brand/arc-network.svg"}
                      alt={pos.network}
                      width={12}
                      height={12}
                      className="size-3 rounded-full shrink-0"
                    />
                    <span className="shrink-0">{pos.network}</span>
                  </div>
                </div>
              </div>

              <div className="text-right shrink-0">
                <span className="block text-[10.5px] sm:text-[12px] text-muted-foreground whitespace-nowrap">Current Value</span>
                <p className="text-[15px] sm:text-[17px] font-bold text-foreground fazer-num whitespace-nowrap leading-tight mt-0.5">
                  ${pos.currentValueUsdc.toFixed(2)}{" "}
                  <span className="text-[11px] sm:text-xs font-semibold text-muted-foreground">USDC</span>
                </p>
              </div>
            </div>

            {/* Position Details Grid */}
            <div className="grid grid-cols-3 gap-2 sm:gap-2.5 py-3 text-xs">
              <div className="min-w-0">
                <span className="block text-muted-foreground text-[10.5px] sm:text-[11px] whitespace-nowrap">Cost Basis</span>
                <p className="text-[12.5px] sm:text-[13px] font-semibold text-foreground mt-0.5 fazer-num whitespace-nowrap">${pos.depositedUsdc.toFixed(2)}</p>
              </div>

              <div className="min-w-0 text-center">
                <span className="block text-muted-foreground text-[10.5px] sm:text-[11px] whitespace-nowrap">Accrued Yield</span>
                <p className="text-[12.5px] sm:text-[13px] font-bold text-success mt-0.5 fazer-num whitespace-nowrap">
                  {formatAccruedYield(pos.unrealizedProfitUsdc)}
                </p>
              </div>

              <div className="min-w-0 text-right">
                <span className="block text-muted-foreground text-[10.5px] sm:text-[11px] whitespace-nowrap">Vault APY</span>
                <p className="text-[12.5px] sm:text-[13px] font-bold text-foreground mt-0.5 fazer-num whitespace-nowrap">{pos.apy.toFixed(2)}%</p>
              </div>
            </div>

            {/* Shares & Liquidity status */}
            <div className="flex items-center justify-between gap-2 text-[11px] sm:text-[11.5px] pt-2 pb-3.5 border-t fazer-hairline text-muted-foreground">
              <MarqueeText text={`Shares: ${formatCompactShares(pos.shares)}`} className="flex-1 fazer-num" />
              <span className="shrink-0 text-success font-medium whitespace-nowrap">
                <span className="sm:hidden">Instant Withdraw</span>
                <span className="hidden sm:inline">Instant Withdrawal Ready</span>
              </span>
            </div>

            {/* Actions */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => onWithdraw(vault, pos)}
                className="h-10 rounded-full bg-muted/70 hover:bg-muted text-foreground text-[13px] font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap px-3"
              >
                <ArrowUpFromLine className="size-3.5 shrink-0" />
                <span>Withdraw</span>
              </button>

              <button
                type="button"
                onClick={() => onDepositMore(vault)}
                className="h-10 rounded-full bg-theme-btn text-white text-[13px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap px-3"
              >
                <ArrowDownToLine className="size-3.5 shrink-0" />
                <span>Deposit More</span>
              </button>
            </div>
          </div>
        );
      })}

      {activeBorrows.length > 0 ? (
        <h3 className="text-[13px] font-bold text-muted-foreground px-1 pt-2">Active Borrow Positions</h3>
      ) : null}

      {activeBorrows.map((pos) => {
        const market = borrowMarkets.find((m) => m.id === pos.marketId);
        // Null-NAV honesty: when the issuer publishes no price, the collateral's USD value and
        // the health factor are simply unknown - never displayed as $0.00, never a fake red
        // High Risk reading. The debt itself is always exact regardless.
        const priceUsd = market?.priceUsd ?? null;
        const collateralUsd = priceUsd !== null ? pos.collateralShares * priceUsd : null;
        const hf = priceUsd !== null ? healthFactor(pos, priceUsd) : null;

        return (
          <div
            key={pos.id}
            className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs hover:border-border transition-all"
          >
            <div className="flex items-start justify-between gap-2.5 pb-3 border-b border-border/40">
              <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                <Image
                  src={pos.collateralIcon}
                  alt={pos.collateralSymbol}
                  width={40}
                  height={40}
                  unoptimized
                  className="size-10 rounded-full object-cover shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 sm:gap-2 whitespace-nowrap">
                    <span className="font-bold text-[14px] sm:text-[15px] text-foreground">{pos.collateralSymbol}</span>
                    {hf !== null ? (
                      <span className={cn("inline-flex items-center text-[10.5px] sm:text-[11px] font-semibold fazer-num", hfClass(hf))}>
                        {hfLabel(hf)} {hf === Infinity ? "" : hf.toFixed(2)}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] sm:text-[12px] text-muted-foreground mt-0.5 min-w-0">
                    <MarqueeText text={pos.collateralName} className="min-w-0" />
                    <span className="shrink-0">·</span>
                    <Image
                      src="/brand/base.svg"
                      alt="Base"
                      width={12}
                      height={12}
                      className="size-3 rounded-full shrink-0"
                    />
                    <span className="shrink-0">Base</span>
                  </div>
                </div>
              </div>

              <div className="text-right shrink-0">
                <span className="block text-[10.5px] sm:text-[12px] text-muted-foreground whitespace-nowrap">Borrowed Debt</span>
                <p className="text-[15px] sm:text-[17px] font-bold text-foreground fazer-num whitespace-nowrap leading-tight mt-0.5">
                  ${pos.borrowedUsdc.toFixed(2)}{" "}
                  <span className="text-[11px] sm:text-xs font-semibold text-muted-foreground">USDC</span>
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 sm:gap-2.5 py-3 text-xs">
              <div className="min-w-0">
                <span className="block text-muted-foreground text-[10.5px] sm:text-[11px] whitespace-nowrap">
                  <span className="sm:hidden">Collateral</span>
                  <span className="hidden sm:inline">Pledged Collateral</span>
                </span>
                <MarqueeText
                  text={`${formatStockAmount(pos.collateralShares)} ${pos.collateralSymbol}`}
                  className="font-semibold text-[12px] sm:text-[13px] text-foreground mt-0.5 fazer-num"
                />
              </div>
              <div className="min-w-0 text-center">
                <span className="block text-muted-foreground text-[10.5px] sm:text-[11px] whitespace-nowrap">
                  <span className="sm:hidden">Value</span>
                  <span className="hidden sm:inline">Collateral Value</span>
                </span>
                <p className="font-semibold text-[12px] sm:text-[13px] text-foreground mt-0.5 fazer-num whitespace-nowrap">{collateralUsd !== null ? `$${collateralUsd.toFixed(2)}` : "-"}</p>
              </div>
              <div className="min-w-0 text-right">
                <span className="block text-muted-foreground text-[10.5px] sm:text-[11px] whitespace-nowrap">Borrow APY</span>
                <p className="font-bold text-[12px] sm:text-[13px] text-foreground mt-0.5 fazer-num whitespace-nowrap">{pos.borrowApy.toFixed(2)}%</p>
              </div>
            </div>

            <div className="pt-1">
              <button
                type="button"
                onClick={() => onRepay(pos)}
                className="h-10 w-full rounded-full bg-theme-btn text-white text-[13px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <span>Repay</span>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
