"use client";

import Image from "next/image";
import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { useVaults } from "../vault-context";
import type { BorrowMarket, UserBorrowPosition } from "../types";
import { formatStockAmount } from "@/lib/tokenized-stocks";
import { BorrowMarketCardSkeleton } from "./vault-card-skeleton";

interface BorrowTabProps {
  onBorrow: (market: BorrowMarket) => void;
  onRepay: (position: UserBorrowPosition) => void;
}

function compactUsd(value: number): string {
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  return `$${value.toFixed(2)}`;
}

export function BorrowTab({ onBorrow, onRepay }: BorrowTabProps) {
  const { borrowMarkets, stockBalances, borrowPositions } = useVaults();
  const [query, setQuery] = useState("");

  const markets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return borrowMarkets
      .filter((m) => {
        if (!q) return true;
        return m.symbol.toLowerCase().includes(q) || m.name.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        const balA = stockBalances[a.symbol] ?? 0;
        const balB = stockBalances[b.symbol] ?? 0;
        if (balA !== balB) return balB - balA;
        return b.liquidityUsd - a.liquidityUsd;
      });
  }, [borrowMarkets, stockBalances, query]);

  return (
    <div className="space-y-2.5 sm:space-y-3 pt-1 select-none">
      <div className="relative">
        <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter collateral markets..."
          className="w-full h-9 sm:h-10 pl-10 pr-4 rounded-full bg-card border border-border/80 text-foreground text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 shadow-2xs transition-all"
        />
      </div>

      {/* Structured skeleton cards while the underlying markets have not loaded yet -
          keyed off the unfiltered list so a filter with no matches never flashes
          loading placeholders, and never blank empty card shells. */}
      {borrowMarkets.length === 0 ? (
        <div className="space-y-2.5">
          {[0, 1, 2].map((i) => (
            <BorrowMarketCardSkeleton key={i} />
          ))}
        </div>
      ) : markets.length === 0 ? (
        <p className="py-8 text-center text-[13px] text-muted-foreground">No markets match your search.</p>
      ) : null}

      {markets.length > 0 ? (
        <p className="px-1 text-[11.5px] text-muted-foreground">
          Tokenized stocks are collateral-only here - you always borrow and repay USDC.
        </p>
      ) : null}

      {markets.map((market) => {
        const balance = stockBalances[market.symbol] ?? 0;
        const hasBalance = balance > 0;
        const activeBorrow = borrowPositions.find((p) => p.marketId === market.id || p.collateralSymbol === market.symbol);
        return (
          <div
            key={market.id}
            className="rounded-[22px] bg-card border border-border/80 p-4 sm:p-5 shadow-xs hover:border-border transition-all"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Image
                  src={market.icon}
                  alt={market.symbol}
                  width={40}
                  height={40}
                  unoptimized
                  className="size-10 rounded-full object-cover shrink-0"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-[15px] text-foreground">{market.symbol}</span>
                    <span className="text-[11.5px] font-semibold text-muted-foreground fazer-num">
                      {market.priceUsd !== null
                        ? `$${market.priceUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                        : "No issuer price"}
                    </span>
                  </div>
                  <p className="text-[11.5px] text-muted-foreground truncate mt-0.5">{market.name}</p>
                </div>
              </div>
              <div className="text-right shrink-0">
                <span className="text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">Borrow APY</span>
                <p className="text-[15px] font-bold text-foreground fazer-num">{market.borrowApy.toFixed(2)}%</p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5 py-3 mt-3 border-t fazer-hairline text-xs">
              <div>
                <span className="text-muted-foreground text-[11px]">Max LTV</span>
                <p className="font-semibold text-foreground mt-0.5 fazer-num">{Math.round(market.lltv * 100)}%</p>
              </div>
              <div>
                <span className="text-muted-foreground text-[11px]">Available Liquidity</span>
                <p className="font-semibold text-foreground mt-0.5 fazer-num">{compactUsd(market.liquidityUsd)}</p>
              </div>
              <div>
                <span className="text-muted-foreground text-[11px]">Your Balance</span>
                <p className="font-semibold text-foreground mt-0.5 fazer-num truncate">
                  {formatStockAmount(balance)} {market.symbol}
                </p>
              </div>
            </div>

            {activeBorrow ? (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!hasBalance}
                  onClick={() => onBorrow(market)}
                  className="h-10 rounded-full bg-theme-btn text-white text-[13px] font-semibold tracking-tight hover:brightness-110 active:scale-95 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Borrow
                </button>
                <button
                  type="button"
                  onClick={() => onRepay(activeBorrow)}
                  className="h-10 rounded-full bg-muted/70 hover:bg-muted text-foreground text-[13px] font-semibold transition-all cursor-pointer active:scale-95"
                >
                  Repay
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={!hasBalance}
                onClick={() => onBorrow(market)}
                className="h-10 w-full rounded-full bg-theme-btn text-white text-[13px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-[0.98] transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
              >
                {hasBalance ? "Borrow USDC" : `No ${market.symbol} to pledge`}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
