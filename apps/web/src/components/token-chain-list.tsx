"use client";

import Image from "next/image";
import { useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { NetworkMode } from "@/lib/network-mode";
import { STATIC_CHAIN_ICONS } from "@/lib/static-chain-icons";
import { BASE_BADGE_ICON_DATA_URI, getInlineTokenIcon } from "@/lib/token-icons";
import { formatStockAmount, TOKENIZED_STOCK_SEEDS } from "@/lib/tokenized-stocks";
import { useTokenizedStocks } from "@/lib/use-tokenized-stocks";
import { cn } from "@/lib/utils";

export interface ChainTokenBalance {
  id: string;
  symbol: string;
  networkName: string;
  balanceUsdc: number;
  usdValue: number;
  chainBadgeIcon: string;
  chainColor: string;
}

const DEFAULT_CHAINS: ChainTokenBalance[] = [
  {
    id: "arc",
    symbol: "USDC",
    networkName: "Arc Testnet",
    balanceUsdc: 0,
    usdValue: 0,
    chainBadgeIcon: STATIC_CHAIN_ICONS.arc,
    chainColor: "#1B3158",
  },
  {
    id: "base",
    symbol: "USDC",
    networkName: "Base Sepolia",
    balanceUsdc: 0,
    usdValue: 0,
    chainBadgeIcon: STATIC_CHAIN_ICONS.base,
    chainColor: "#0052FF",
  },
  {
    id: "arbitrum",
    symbol: "USDC",
    networkName: "Arbitrum Sepolia",
    balanceUsdc: 0,
    usdValue: 0,
    chainBadgeIcon: STATIC_CHAIN_ICONS.arbitrum,
    chainColor: "#28A0F0",
  },
  {
    id: "polygon",
    symbol: "USDC",
    networkName: "Polygon Amoy",
    balanceUsdc: 0,
    usdValue: 0,
    chainBadgeIcon: STATIC_CHAIN_ICONS.polygon,
    chainColor: "#8247E5",
  },
  {
    id: "avalanche",
    symbol: "USDC",
    networkName: "Avalanche Fuji",
    balanceUsdc: 0,
    usdValue: 0,
    chainBadgeIcon: STATIC_CHAIN_ICONS.avalanche,
    chainColor: "#E84142",
  },
  {
    id: "optimism",
    symbol: "USDC",
    networkName: "OP Sepolia",
    balanceUsdc: 0,
    usdValue: 0,
    chainBadgeIcon: STATIC_CHAIN_ICONS.optimism,
    chainColor: "#FF0420",
  },
  {
    id: "unichain",
    symbol: "USDC",
    networkName: "Unichain Sepolia",
    balanceUsdc: 0.00,
    usdValue: 0.00,
    chainBadgeIcon: STATIC_CHAIN_ICONS.unichain,
    chainColor: "#F50DB4",
  },
  {
    id: "monad",
    symbol: "USDC",
    networkName: "Monad Testnet",
    balanceUsdc: 0.00,
    usdValue: 0.00,
    chainBadgeIcon: STATIC_CHAIN_ICONS.monad,
    chainColor: "#836EF9",
  },
  {
    id: "solana",
    symbol: "USDC",
    networkName: "Solana Devnet",
    balanceUsdc: 0.00,
    usdValue: 0.00,
    chainBadgeIcon: STATIC_CHAIN_ICONS.solana,
    chainColor: "#14F195",
  },
];

/**
 * Local static token icon with a monogram fallback: `unoptimized` bypasses the /_next/image
 * optimizer pipeline so every PNG/SVG renders instantaneously, and a missing file degrades to
 * a crisp circular monogram instead of a broken image.
 */
function TokenIcon({ src, symbol }: { src: string; symbol: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="flex size-full items-center justify-center rounded-full bg-theme-btn/12 text-primary text-[14px] font-bold">
        {symbol.slice(0, 2).toUpperCase()}
      </span>
    );
  }
  return (
    <Image
      src={src}
      alt={symbol}
      width={48}
      height={48}
      unoptimized
      loading="eager"
      decoding="sync"
      onError={() => setFailed(true)}
      className="size-full rounded-full drop-shadow-xs object-cover"
    />
  );
}

function formatUsd(value: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * The Base Mainnet rail: USDC + gas ETH + every live B20 tokenized stock, sorted by USD value.
 * `useTokenizedStocks` mounts only here so testnet consumers never pay for the fetch.
 */
const LIVE_STOCK_SEEDS = TOKENIZED_STOCK_SEEDS.filter((seed) => seed.contractAddress !== null);

function BaseMainnetTokenList({
  currentWalletBalance,
  ethBalance,
  ethPrice,
  isLoading = false,
  isMultiChainLoading = false,
  selectedWalletFilter = "All Wallets",
  inDrawer = false,
}: {
  currentWalletBalance?: number;
  ethBalance?: number;
  ethPrice?: number;
  isLoading?: boolean;
  isMultiChainLoading?: boolean;
  selectedWalletFilter?: string;
  inDrawer?: boolean;
}) {
  const { stocks, loading: stocksLoading } = useTokenizedStocks(true);
  const liveBySymbol = new Map(stocks.map((stock) => [stock.symbol, stock]));
  const rows = [
    {
      key: "base-usdc",
      symbol: "USDC",
      name: "USD Coin on Base",
      icon: getInlineTokenIcon("USDC", "/tokens/usdc.svg"),
      badge: BASE_BADGE_ICON_DATA_URI,
      balance: currentWalletBalance ?? 0,
      usdValue: currentWalletBalance ?? 0,
      price: 1,
      loading: typeof currentWalletBalance !== "number" && (isLoading || isMultiChainLoading),
    },
    {
      key: "base-eth",
      symbol: "ETH",
      name: "Ethereum on Base",
      icon: getInlineTokenIcon("ETH", "/tokens/eth.svg"),
      badge: BASE_BADGE_ICON_DATA_URI,
      balance: ethBalance ?? 0,
      usdValue: (ethBalance ?? 0) * (ethPrice ?? 0),
      price: ethPrice ?? 0,
      loading: typeof ethBalance !== "number" && isLoading,
    },
    ...LIVE_STOCK_SEEDS.map((seed) => {
      const live = liveBySymbol.get(seed.symbol);
      return {
        key: seed.symbol,
        symbol: seed.symbol,
        name: `${live?.name ?? seed.name} on Base`,
        icon: getInlineTokenIcon(seed.symbol, seed.icon),
        badge: BASE_BADGE_ICON_DATA_URI,
        balance: live?.balance ?? 0,
        usdValue: live?.usdValue ?? 0,
        price: live?.price ?? seed.fallbackPrice,
        loading: !live && stocksLoading,
      };
    }),
  ]
    .filter(() => selectedWalletFilter !== "Rabby Wallet" && selectedWalletFilter !== "OKX Wallet")
    .sort((a, b) => {
      if (b.usdValue !== a.usdValue) return b.usdValue - a.usdValue;
      const rank = (symbol: string) => (symbol === "USDC" ? 0 : symbol === "ETH" ? 1 : 2);
      return rank(a.symbol) - rank(b.symbol);
    });

  return (
    <div className={cn("space-y-2", inDrawer ? "pb-4" : "pb-28 xl:pb-6")}>
      {rows.map((asset) => (
        <div
          key={asset.key}
          className="flex items-center justify-between p-3.5 sm:p-4 rounded-[22px] bg-card border border-border/80 shadow-[0_2px_8px_rgba(0,0,0,0.02)] hover:border-border hover:shadow-xs transition-all"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="relative size-11 sm:size-12 shrink-0">
              <TokenIcon src={asset.icon} symbol={asset.symbol} />
              <div className="absolute -bottom-1 -right-1 size-5 sm:size-5.5 rounded-full border-2 border-card bg-card shadow-xs overflow-hidden flex items-center justify-center">
                <Image src={asset.badge} alt="Base" width={20} height={20} unoptimized loading="eager" decoding="sync" className="size-full object-cover" />
              </div>
            </div>
            <div className="min-w-0 flex flex-col">
              <span className="text-[15px] sm:text-[16px] font-bold tracking-tight text-foreground leading-snug">
                {asset.symbol}
              </span>
              <span className="text-[12px] sm:text-[13px] text-muted-foreground truncate leading-tight mt-0.5">
                {asset.name} · ${formatUsd(asset.price)}
              </span>
            </div>
          </div>

          {asset.loading ? (
            <div className="flex flex-col items-end gap-1.5 shrink-0 pl-2">
              <Skeleton className="h-4 w-16 rounded-full bg-muted" />
              <Skeleton className="h-3.5 w-20 rounded-full bg-muted" />
            </div>
          ) : (
            <div className="text-right shrink-0 pl-2">
              <div className="text-[15px] sm:text-[16px] font-bold tracking-tight text-foreground leading-snug">
                ${formatUsd(asset.usdValue)}
              </div>
              <div className="text-[12px] sm:text-[13px] text-muted-foreground font-medium leading-tight mt-0.5">
                {formatStockAmount(asset.balance)} {asset.symbol}
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function TokenChainList({
  currentWalletBalance,
  multiChainBalances,
  isLoading = false,
  isMultiChainLoading = false,
  selectedWalletFilter = "All Wallets",
  inDrawer = false,
  networkMode = "testnet",
  ethBalance,
  ethPrice,
}: {
  currentWalletBalance?: number;
  multiChainBalances?: Record<string, { usdc: number; gas: number }>;
  isLoading?: boolean;
  isMultiChainLoading?: boolean;
  selectedWalletFilter?: string;
  inDrawer?: boolean;
  networkMode?: NetworkMode;
  ethBalance?: number;
  ethPrice?: number;
}) {
  if (networkMode === "mainnet") {
    return (
      <BaseMainnetTokenList
        currentWalletBalance={currentWalletBalance}
        ethBalance={ethBalance}
        ethPrice={ethPrice}
        isLoading={isLoading}
        isMultiChainLoading={isMultiChainLoading}
        selectedWalletFilter={selectedWalletFilter}
        inDrawer={inDrawer}
      />
    );
  }
  const liveChainBalances = multiChainBalances ?? {};
  const effectiveMultiChainLoading = isMultiChainLoading;

  // Reflect live multi-chain balances from Fazer wallet (preferring SSE currentWalletBalance for Arc)
  const chains = DEFAULT_CHAINS.map((c) => {
    if (c.id === "arc" && typeof currentWalletBalance === "number") {
      return {
        ...c,
        balanceUsdc: currentWalletBalance,
        usdValue: currentWalletBalance,
      };
    }
    const live = liveChainBalances[c.id];
    if (live && typeof live.usdc === "number") {
      return {
        ...c,
        balanceUsdc: live.usdc,
        usdValue: live.usdc,
      };
    }
    return c;
  });

  // Filter based on selected filter
  const filteredChains = chains.filter((chain) => {
    if (selectedWalletFilter === "Circle Wallet") {
      return chain.id === "arc";
    }
    if (selectedWalletFilter === "Rabby Wallet") {
      return chain.id !== "solana";
    }
    if (selectedWalletFilter === "OKX Wallet") {
      return true;
    }
    if (selectedWalletFilter === "EVM") {
      return chain.id !== "solana";
    }
    if (selectedWalletFilter === "Solana") {
      return chain.id === "solana";
    }
    return true;
  });

  // Sort descending by USD Value / balance
  const sortedChains = [...filteredChains].sort((a, b) => b.balanceUsdc - a.balanceUsdc);

  return (
    <div className={cn("space-y-2", inDrawer ? "pb-4" : "pb-28 xl:pb-6")}>
      {/* Chain Tokens Cards List */}
      {sortedChains.map((chain) => {
        const isChainBalanceLoading =
          chain.id === "arc"
            ? typeof currentWalletBalance !== "number" &&
              (isLoading || (effectiveMultiChainLoading && !liveChainBalances[chain.id]))
            : effectiveMultiChainLoading && !liveChainBalances[chain.id];

        return (
        <div
          key={chain.id}
          className="flex items-center justify-between p-3.5 sm:p-4 rounded-[22px] bg-card border border-border/80 shadow-[0_2px_8px_rgba(0,0,0,0.02)] hover:border-border hover:shadow-xs transition-all"
        >
          {/* Left: USDC Logo with Chain Badge */}
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="relative size-11 sm:size-12 shrink-0">
              {/* Main USDC Icon */}
              <img
                src={STATIC_CHAIN_ICONS.usdc}
                alt="USDC"
                width={48}
                height={48}
                loading="eager"
                decoding="sync"
                className="size-full rounded-full drop-shadow-xs"
              />
              {/* Overlaid Network Badge at bottom-right */}
              <div className="absolute -bottom-1 -right-1 size-5 sm:size-5.5 rounded-full border-2 border-card bg-card shadow-xs overflow-hidden flex items-center justify-center">
                <img
                  src={chain.chainBadgeIcon}
                  alt={chain.networkName}
                  width={20}
                  height={20}
                  loading="eager"
                  decoding="sync"
                  className="size-full object-cover"
                />
              </div>
            </div>

            {/* Title & Network Name */}
            <div className="min-w-0 flex flex-col">
              <span className="text-[15px] sm:text-[16px] font-bold tracking-tight text-foreground leading-snug">
                {chain.symbol}
              </span>
              <span className="text-[12px] sm:text-[13px] text-muted-foreground truncate leading-tight mt-0.5">
                USDC on {chain.networkName}
              </span>
            </div>
          </div>

          {/* Right: USD value and token balance (or skeleton while fetching) */}
          {isChainBalanceLoading ? (
            <div className="flex flex-col items-end gap-1.5 shrink-0 pl-2">
              <Skeleton className="h-4 w-16 rounded-full bg-muted" />
              <Skeleton className="h-3.5 w-20 rounded-full bg-muted" />
            </div>
          ) : (
            <div className="text-right shrink-0 pl-2">
              <div className="text-[15px] sm:text-[16px] font-bold tracking-tight text-foreground leading-snug">
                ${chain.usdValue.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
              <div className="text-[12px] sm:text-[13px] text-muted-foreground font-medium leading-tight mt-0.5">
                {chain.balanceUsdc.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })} {chain.symbol}
              </div>
            </div>
          )}
        </div>
        );
      })}
    </div>
  );
}

