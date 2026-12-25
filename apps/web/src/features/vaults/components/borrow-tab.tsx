"use client";

import Image from "next/image";
import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { MarqueeText } from "@/components/marquee-text";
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
            <div className="flex items-start justify-between gap-2.5 sm:gap-3">
              <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                <Image
                  src={market.icon}
                  alt={market.symbol}
                  width={40}
                  height={40}
                  unoptimized
                  className="size-10 rounded-full object-cover shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                    <span className="font-bold text-[14px] sm:text-[15px] text-foreground">{market.symbol}</span>
                    <span className="text-[11px] sm:text-[11.5px] font-semibold text-muted-foreground fazer-num">
                      {market.priceUsd !== null
                        ? `$${market.priceUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                        : "No issuer price"}
                    </span>
                  </div>
                  <MarqueeText text={market.name} className="text-[11px] sm:text-[11.5px] text-muted-foreground mt-0.5" />
                </div>
              </div>
              <div className="text-right shrink-0">
                <span className="block text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground whitespace-nowrap">Borrow APY</span>
                <p className="text-[15px] font-bold text-foreground fazer-num whitespace-nowrap">{market.borrowApy.toFixed(2)}%</p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 sm:gap-2.5 py-3 mt-3 border-t fazer-hairline text-xs">
              <div className="min-w-0">
                <span className="block text-muted-foreground text-[10.5px] sm:text-[11px] whitespace-nowrap">Max LTV</span>
                <p className="font-semibold text-[12px] sm:text-[13px] text-foreground mt-0.5 fazer-num whitespace-nowrap">{Math.round(market.lltv * 100)}%</p>
              </div>
              <div className="min-w-0 text-center">
                <span className="block text-muted-foreground text-[10.5px] sm:text-[11px] whitespace-nowrap">
                  <span className="sm:hidden">Liquidity</span>
                  <span className="hidden sm:inline">Available Liquidity</span>
                </span>
                <p className="font-semibold text-[12px] sm:text-[13px] text-foreground mt-0.5 fazer-num whitespace-nowrap">{compactUsd(market.liquidityUsd)}</p>
              </div>
              <div className="min-w-0 text-right">
                <span className="block text-muted-foreground text-[10.5px] sm:text-[11px] whitespace-nowrap">
                  <span className="sm:hidden">Balance</span>
                  <span className="hidden sm:inline">Your Balance</span>
                </span>
                <MarqueeText
                  text={`${formatStockAmount(balance)} ${market.symbol}`}
                  className="font-semibold text-[12px] sm:text-[13px] text-foreground mt-0.5 fazer-num"
                />
              </div>
            </div>

            {activeBorrow ? (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!hasBalance}
                  onClick={() => onBorrow(market)}
                  className={
                    hasBalance
                      ? "h-10 rounded-full bg-theme-btn text-white text-[13px] font-semibold tracking-tight hover:brightness-110 active:scale-95 transition-all cursor-pointer whitespace-nowrap px-3"
                      : "h-10 rounded-full bg-muted/60 text-muted-foreground text-[13px] font-semibold tracking-tight cursor-not-allowed whitespace-nowrap px-3"
                  }
                >
                  {hasBalance ? "Borrow More" : `No ${market.symbol}`}
                </button>
                <button
                  type="button"
                  onClick={() => onRepay(activeBorrow)}
                  className={
                    hasBalance
                      ? "h-10 rounded-full bg-muted/70 hover:bg-muted text-foreground text-[13px] font-semibold transition-all cursor-pointer active:scale-95 whitespace-nowrap px-3"
                      : "h-10 rounded-full bg-theme-btn text-white text-[13px] font-semibold transition-all cursor-pointer hover:brightness-110 active:scale-95 whitespace-nowrap px-3"
                  }
                >
                  Repay
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={!hasBalance}
                onClick={() => onBorrow(market)}
                className="h-10 w-full rounded-full bg-theme-btn text-white text-[13px] font-semibold tracking-tight shadow-none hover:brightness-110 active:scale-[0.98] transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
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
