"use client";

import Image from "next/image";
import { ArrowDownToLine, ArrowUpFromLine, Inbox } from "lucide-react";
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
            className="px-5 h-10 rounded-full bg-theme-btn text-white text-xs font-semibold shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer"
          >
            Explore Vaults
          </button>
          {onBorrow ? (
            <button
              type="button"
              onClick={onBorrow}
              className="px-5 h-10 rounded-full bg-muted/70 hover:bg-muted text-foreground text-xs font-semibold transition-all cursor-pointer"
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
            <div className="flex items-start justify-between pb-3 border-b border-border/40">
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
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-[15px] text-foreground">{pos.vaultName}</span>
                  </div>
                  <div className="flex items-center gap-1.5 fazer-meta mt-0.5">
                    <span>Deposited {new Date(pos.depositDate).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</span>
                    <span>·</span>
                    <Image
                      src={pos.network === "Base" ? "/brand/base.svg" : "/brand/arc-network.svg"}
                      alt={pos.network}
                      width={12}
                      height={12}
                      className="size-3 rounded-full"
                    />
                    <span>{pos.network}</span>
                  </div>
                </div>
              </div>

              <div className="text-right">
                <span className="fazer-meta">Current Value</span>
                <p className="text-[17px] font-bold text-foreground">
                  ${pos.currentValueUsdc.toFixed(2)}{" "}
                  <span className="text-xs font-semibold text-muted-foreground">USDC</span>
                </p>
              </div>
            </div>

            {/* Position Details Grid */}
            <div className="grid grid-cols-3 gap-2.5 py-3 text-xs">
              <div>
                <span className="text-muted-foreground text-[11px]">Cost Basis</span>
                <p className="font-semibold text-foreground mt-0.5">${pos.depositedUsdc.toFixed(2)}</p>
              </div>

              <div>
                <span className="text-muted-foreground text-[11px]">Accrued Yield</span>
                <p className="font-bold text-success mt-0.5">
                  +${pos.unrealizedProfitUsdc.toFixed(2)}
                </p>
              </div>

              <div>
                <span className="text-muted-foreground text-[11px]">Vault APY</span>
                <p className="font-bold text-foreground mt-0.5">{pos.apy.toFixed(2)}%</p>
              </div>
            </div>

            {/* Shares & Liquidity status */}
            <div className="flex items-center justify-between text-[11.5px] pt-1 pb-3.5 border-t fazer-hairline text-muted-foreground">
              <span>Vault Shares: {pos.shares.toFixed(2)}</span>
              <span className="text-success font-medium">Instant Withdrawal Ready</span>
            </div>

            {/* Actions */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => onWithdraw(vault, pos)}
                className="h-10 rounded-full bg-muted/70 hover:bg-muted text-foreground text-[13px] font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5"
              >
                <ArrowUpFromLine className="size-3.5" />
                <span>Withdraw</span>
              </button>

              <button
                type="button"
                onClick={() => onDepositMore(vault)}
                className="h-10 rounded-full bg-theme-btn text-white text-[13px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-1.5"
              >
                <ArrowDownToLine className="size-3.5" />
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
            <div className="flex items-start justify-between pb-3 border-b border-border/40">
              <div className="flex items-center gap-3 min-w-0">
                <Image
                  src={pos.collateralIcon}
                  alt={pos.collateralSymbol}
                  width={40}
                  height={40}
                  unoptimized
                  className="size-10 rounded-full object-cover shrink-0"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-[15px] text-foreground">{pos.collateralSymbol}</span>
                    {hf !== null ? (
                      <span className={cn("inline-flex items-center text-[11px] font-semibold fazer-num", hfClass(hf))}>
                        {hfLabel(hf)} {hf === Infinity ? "" : hf.toFixed(2)}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5 fazer-meta mt-0.5">
                    <span className="truncate">{pos.collateralName}</span>
                    <span>·</span>
                    <Image
                      src="/brand/base.svg"
                      alt="Base"
                      width={12}
                      height={12}
                      className="size-3 rounded-full"
                    />
                    <span>Base</span>
                  </div>
                </div>
              </div>

              <div className="text-right shrink-0">
                <span className="fazer-meta">Borrowed Debt</span>
                <p className="text-[17px] font-bold text-foreground">
                  ${pos.borrowedUsdc.toFixed(2)}{" "}
                  <span className="text-xs font-semibold text-muted-foreground">USDC</span>
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5 py-3 text-xs">
              <div>
                <span className="text-muted-foreground text-[11px]">Pledged Collateral</span>
                <p className="font-semibold text-foreground mt-0.5 truncate">
                  {formatStockAmount(pos.collateralShares)} {pos.collateralSymbol}
                </p>
              </div>
              <div>
                <span className="text-muted-foreground text-[11px]">Collateral Value</span>
                <p className="font-semibold text-foreground mt-0.5 fazer-num">{collateralUsd !== null ? `$${collateralUsd.toFixed(2)}` : "-"}</p>
              </div>
              <div>
                <span className="text-muted-foreground text-[11px]">Borrow APY</span>
                <p className="font-bold text-foreground mt-0.5 fazer-num">{pos.borrowApy.toFixed(2)}%</p>
              </div>
            </div>

            <div className="pt-1">
              <button
                type="button"
                onClick={() => onRepay(pos)}
                className="h-10 w-full rounded-full bg-theme-btn text-white text-[13px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-1.5"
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
