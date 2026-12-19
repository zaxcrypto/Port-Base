"use client";

import { Plus } from "lucide-react";

import Image from "next/image";
import { useState } from "react";
import { SwipeableRow } from "@/components/swipeable-row";
import { Skeleton } from "@/components/ui/skeleton";
import type { NetworkMode } from "@/lib/network-mode";
import { STATIC_CHAIN_ICONS } from "@/lib/static-chain-icons";
import { BASE_BADGE_ICON_DATA_URI, getInlineTokenIcon } from "@/lib/token-icons";
import { assetVisibilityKeyForAsset, assetVisibilityKeyForChain, useAssetVisibility } from "@/lib/asset-visibility";
import type { AssetDetailTarget } from "@/components/asset-detail-sheet";
import { useTokenizedStocks } from "@/lib/use-tokenized-stocks";
import { useTokenizedStockCatalog } from "@/lib/use-tokenized-stock-catalog";
import { catalogDisplayName } from "@/lib/tokenized-stock-catalog";
import { cn } from "@/lib/utils";

/**
 * What a swipe on an asset row carries: mainnet rows identify an asset (`symbol`, chain stays
 * null because Base is the only rail), testnet rows identify a settlement chain (every row is
 * USDC, so the chain is the meaningful preselection). The icon feeds the receive QR emblem.
 */
export interface TokenRowSwipe {
  symbol: string;
  chain: string | null;
  icon: string;
  name: string;
}

export type TokenRowSwipeHandler = (row: TokenRowSwipe) => void;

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

/** Chain metadata the manage-assets drawer lists for testnet visibility toggles. */
export const TESTNET_CHAIN_META = DEFAULT_CHAINS.map((chain) => ({
  id: chain.id,
  networkName: chain.networkName,
  badgeIcon: chain.chainBadgeIcon,
  chainColor: chain.chainColor,
}));

/**
 * Local static token icon with a monogram fallback: `unoptimized` bypasses the /_next/image
 * optimizer pipeline so every PNG/SVG renders instantaneously, and a missing file degrades to
 * a crisp circular monogram instead of a broken image.
 */
function TokenIcon({ src, symbol, square = false }: { src: string; symbol: string; square?: boolean }) {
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
      decoding="async"
      onError={() => setFailed(true)}
      className={cn("size-full object-cover", square ? "" : "rounded-full drop-shadow-xs")}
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
const ASSET_DISPLAY_NAMES: Record<string, string> = {
  USDC: "USD Coin",
  ETH: "Ethereum",
};

/** Row display name: brand-clean catalog mapping first, then the legal entity name. */
function stockDisplayName(entry: { symbol: string; name: string }): string {
  return catalogDisplayName(entry);
}

/**
 * One canonical portfolio row, shared by the mainnet and testnet lists so both modes read
 * identically: brand asset icon (coins stay circular because the artwork is a full-bleed
 * coin; square stock tiles take the organic squircle crop), the clean asset name in bold,
 * a muted qualifier line, and a single bold right-aligned USD total.
 */
function AssetRow({
  icon,
  symbol,
  displayName,
  qualifier,
  usdValue,
  badge,
  badgeAlt,
  tile = false,
  loading = false,
  className,
}: {
  icon: string;
  symbol: string;
  displayName: string;
  qualifier: string;
  usdValue: number;
  badge: string;
  badgeAlt: string;
  tile?: boolean;
  loading?: boolean;
  className?: string;
}) {
  return (
    <div className={cn(
      "flex items-center justify-between px-[18px] py-5 sm:px-5 sm:py-[22px] rounded-[24px] bg-card border border-border fazer-android-card shadow-[0_-5px_16px_rgba(13,16,23,0.07),0_1px_4px_rgba(13,16,23,0.05)] dark:shadow-[0_-5px_16px_rgba(0,0,0,0.4),0_1px_4px_rgba(0,0,0,0.3)] transition-colors",
      className,
    )}>
      <div className="flex items-center gap-3.5 min-w-0">
        <div className="relative size-10 sm:size-11 shrink-0">
          {tile ? (
            <div className="size-full rounded-[13px] overflow-hidden drop-shadow-xs">
              <TokenIcon src={icon} symbol={symbol} square />
            </div>
          ) : (
            <TokenIcon src={icon} symbol={symbol} />
          )}
          <div className="absolute -bottom-1 -right-1 size-[18px] sm:size-5 rounded-full border-2 border-card bg-card shadow-xs overflow-hidden flex items-center justify-center">
            <Image src={badge} alt={badgeAlt} width={20} height={20} unoptimized loading="eager" decoding="async" className="size-full object-cover" />
          </div>
        </div>
        <div className="min-w-0 flex flex-col">
          <span className="text-[16px] sm:text-[17px] font-bold tracking-tight text-foreground leading-snug truncate">
            {displayName}
          </span>
          <span className="text-[12px] sm:text-[13px] text-muted-foreground truncate leading-tight mt-1">
            {qualifier}
          </span>
        </div>
      </div>

      {loading ? (
        <div className="flex flex-col items-end gap-1.5 shrink-0 pl-2">
          <Skeleton className="h-4 w-16 rounded-full bg-muted" />
        </div>
      ) : (
        <div className="text-right shrink-0 pl-2">
          <div className="text-[18px] sm:text-[19px] font-semibold tracking-tight text-foreground leading-snug fazer-num">
            ${formatUsd(usdValue)}
          </div>
        </div>
      )}
    </div>
  );
}

function ManageTokensFooter({ onManageAssets }: { onManageAssets?: () => void }) {
  if (!onManageAssets) return null;
  return (
    <div className="mt-4 flex justify-center">
      <button
        type="button"
        onClick={onManageAssets}
        className="inline-flex items-center gap-1.5 rounded-full bg-card/95 dark:bg-card/85 border border-border/80 px-4 py-2 text-[13px] font-semibold text-foreground shadow-xs hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer select-none"
      >
        <Plus className="size-3.5 text-muted-foreground" strokeWidth={2.4} aria-hidden="true" />
        Manage Tokens
      </button>
    </div>
  );
}

function BaseMainnetTokenList({
  currentWalletBalance,
  ethBalance,
  ethPrice,
  isLoading = false,
  isMultiChainLoading = false,
  selectedWalletFilter = "All Wallets",
  inDrawer = false,
  onSwipeSend,
  onSwipeReceive,
  onRowTap,
  onManageAssets,
}: {
  currentWalletBalance?: number;
  ethBalance?: number;
  ethPrice?: number;
  isLoading?: boolean;
  isMultiChainLoading?: boolean;
  selectedWalletFilter?: string;
  inDrawer?: boolean;
  onSwipeSend?: TokenRowSwipeHandler;
  onSwipeReceive?: TokenRowSwipeHandler;
  onRowTap?: (target: AssetDetailTarget) => void;
  onManageAssets?: () => void;
}) {
  const { stocks, loading: stocksLoading } = useTokenizedStocks(true, true);
  const { entries: catalogEntries } = useTokenizedStockCatalog();
  const { isVisible } = useAssetVisibility();
  const liveBySymbol = new Map(stocks.map((stock) => [stock.symbol, stock]));
  const visibleStocks = catalogEntries.filter((entry) =>
    entry.contractAddress && isVisible(assetVisibilityKeyForAsset(entry.symbol), entry.defaultEnabled),
  );
  const rows = [
    {
      key: "base-usdc",
      symbol: "USDC",
      icon: getInlineTokenIcon("USDC", "/tokens/usdc.svg"),
      badge: BASE_BADGE_ICON_DATA_URI,
      tile: false,
      balance: currentWalletBalance ?? 0,
      usdValue: currentWalletBalance ?? 0,
      price: 1,
      loading: typeof currentWalletBalance !== "number" && (isLoading || isMultiChainLoading),
    },
    {
      key: "base-eth",
      symbol: "ETH",
      icon: getInlineTokenIcon("ETH", "/tokens/eth.svg"),
      badge: BASE_BADGE_ICON_DATA_URI,
      tile: false,
      balance: ethBalance ?? 0,
      usdValue: (ethBalance ?? 0) * (ethPrice ?? 0),
      price: ethPrice ?? null,
      loading: typeof ethBalance !== "number" && isLoading,
    },
    ...visibleStocks.map((entry) => {
      const live = liveBySymbol.get(entry.symbol);
      return {
        key: entry.symbol,
        symbol: entry.symbol,
        bareSymbol: entry.bareSymbol,
        displayName: stockDisplayName(entry),
        icon: getInlineTokenIcon(entry.bareSymbol, entry.localIcon ?? ""),
        badge: BASE_BADGE_ICON_DATA_URI,
        tile: true,
        balance: live?.balance ?? 0,
        usdValue: live?.usdValue ?? 0,
        price: live ? (live.price > 0 ? live.price : null) : entry.navPrice,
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
    <div className={cn("flex flex-col", inDrawer ? "pb-4" : "pb-32 xl:pb-6")}>
      {rows.map((asset, index) => {
        const displayName = "displayName" in asset && asset.displayName
          ? asset.displayName
          : ASSET_DISPLAY_NAMES[asset.symbol] ?? asset.symbol;
        const ticker = asset.symbol;
        const swipe: TokenRowSwipe = {
          symbol: asset.symbol,
          chain: null,
          icon: asset.icon,
          name: displayName,
        };
        const tapTarget: AssetDetailTarget = {
          symbol: asset.symbol,
          bareSymbol: "bareSymbol" in asset && asset.bareSymbol ? asset.bareSymbol : asset.symbol,
          name: displayName,
          icon: asset.icon,
          tile: asset.tile === true,
          balance: asset.balance,
          usdValue: asset.usdValue,
          price: asset.price,
        };
        return (
          <SwipeableRow
            key={asset.key}
            className={index === 0 ? undefined : "-mt-3"}
            onSend={onSwipeSend ? () => onSwipeSend(swipe) : undefined}
            onReceive={onSwipeReceive ? () => onSwipeReceive(swipe) : undefined}
            onTap={onRowTap ? () => onRowTap(tapTarget) : undefined}
          >
            <AssetRow
              icon={asset.icon}
              symbol={ticker}
              displayName={displayName}
              qualifier={asset.price != null ? `${ticker} · $${formatUsd(asset.price)}` : ticker}
              usdValue={asset.usdValue}
              badge={asset.badge}
              badgeAlt="Base"
              tile={asset.tile === true}
              loading={asset.loading}
            />
          </SwipeableRow>
        );
      })}
      <ManageTokensFooter onManageAssets={onManageAssets} />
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
  onSwipeSend,
  onSwipeReceive,
  onRowTap,
  onManageAssets,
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
  onSwipeSend?: TokenRowSwipeHandler;
  onSwipeReceive?: TokenRowSwipeHandler;
  onRowTap?: (target: AssetDetailTarget) => void;
  onManageAssets?: () => void;
}) {
  // Hooks run before the mode branch so the order never depends on the active network.
  const { isHidden } = useAssetVisibility();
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
        onSwipeSend={onSwipeSend}
        onSwipeReceive={onSwipeReceive}
        onRowTap={onRowTap}
        onManageAssets={onManageAssets}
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

  // Filter based on selected filter, then drop chains the user hid in Manage Assets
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
  }).filter((chain) => !isHidden(assetVisibilityKeyForChain(chain.id)));

  // Sort descending by USD Value / balance
  const sortedChains = [...filteredChains].sort((a, b) => b.balanceUsdc - a.balanceUsdc);

  return (
    <div className={cn("flex flex-col", inDrawer ? "pb-4" : "pb-32 xl:pb-6")}>
      {/* Chain Tokens Cards List */}
      {sortedChains.map((chain, chainIndex) => {
        const isChainBalanceLoading =
          chain.id === "arc"
            ? typeof currentWalletBalance !== "number" &&
              (isLoading || (effectiveMultiChainLoading && !liveChainBalances[chain.id]))
            : effectiveMultiChainLoading && !liveChainBalances[chain.id];

        const swipe: TokenRowSwipe = {
          symbol: chain.symbol,
          chain: chain.id,
          icon: STATIC_CHAIN_ICONS.usdc,
          name: chain.networkName,
        };
        return (
        <SwipeableRow
          key={chain.id}
          className={chainIndex === 0 ? undefined : "-mt-3"}
          onSend={onSwipeSend ? () => onSwipeSend(swipe) : undefined}
          onReceive={onSwipeReceive ? () => onSwipeReceive(swipe) : undefined}
        >
          <AssetRow
            icon={STATIC_CHAIN_ICONS.usdc}
            symbol={chain.symbol}
            displayName="USD Coin"
            qualifier={`${chain.symbol} · ${chain.networkName}`}
            usdValue={chain.usdValue}
            badge={chain.chainBadgeIcon}
            badgeAlt={chain.networkName}
            loading={isChainBalanceLoading}
          />
        </SwipeableRow>
        );
      })}
      <ManageTokensFooter onManageAssets={onManageAssets} />
    </div>
  );
}

