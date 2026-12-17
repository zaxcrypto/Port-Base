"use client";

import { Search, X } from "lucide-react";
import { motion } from "motion/react";
import Image from "next/image";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { TESTNET_CHAIN_META } from "@/components/token-chain-list";
import { Switch } from "@/components/ui/switch";
import {
  assetVisibilityKeyForAsset,
  assetVisibilityKeyForChain,
  isVisibilityLocked,
  useAssetVisibility,
} from "@/lib/asset-visibility";
import type { NetworkMode } from "@/lib/network-mode";
import { BASE_BADGE_ICON_DATA_URI, getInlineTokenIcon } from "@/lib/token-icons";
import {
  catalogDisplayName,
  searchCatalog,
  sortCatalogForManage,
} from "@/lib/tokenized-stock-catalog";
import {
  MANAGE_ASSETS_INITIAL_ROWS,
  nextVisibleCount,
  showColdSkeletons,
  tailSkeletonCount,
  visibleSlice,
} from "@/lib/manage-assets-window";
import { useTokenizedStockCatalog } from "@/lib/use-tokenized-stock-catalog";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * The portfolio's asset-visibility manager: a FAZER_WIZARD sheet listing every asset the wallet
 * home can show - mainnet assets or testnet chain rows - in the same overlapping card language as
 * the portfolio itself, each with a right-side toggle. Hidden assets stop rendering in the
 * portfolio, leave the hero total, and (for tokenized stocks) are never price/balance-fetched.
 * The search box filters this list today and is the entry point for future onchain token adds.
 */

interface ManageAssetRow {
  key: string;
  visibilityKey: string;
  name: string;
  qualifier: string;
  icon: string;
  badge: string;
  badgeAlt: string;
  tile: boolean;
  searchText: string;
  /** Catalog default enablement: the tri-state toggle flips relative to this, never to a fixed true. */
  defaultEnabled: boolean;
  /** Zero-supply rows cannot be enabled - they exist in the catalog for discovery, not trading. */
  unavailable: boolean;
  unavailableReason: string | null;
}

const CORE_MAINNET_ROWS: ManageAssetRow[] = [
  {
    key: "asset-usdc",
    visibilityKey: assetVisibilityKeyForAsset("USDC"),
    name: "USD Coin",
    qualifier: "USDC · Base",
    icon: getInlineTokenIcon("USDC", "/tokens/usdc.svg"),
    badge: BASE_BADGE_ICON_DATA_URI,
    badgeAlt: "Base",
    tile: false,
    searchText: "usdc usd coin base",
    defaultEnabled: true,
    unavailable: false,
    unavailableReason: null,
  },
  {
    key: "asset-eth",
    visibilityKey: assetVisibilityKeyForAsset("ETH"),
    name: "Ethereum",
    qualifier: "ETH · Base",
    icon: getInlineTokenIcon("ETH", "/tokens/eth.svg"),
    badge: BASE_BADGE_ICON_DATA_URI,
    badgeAlt: "Base",
    tile: false,
    searchText: "eth ethereum base",
    defaultEnabled: true,
    unavailable: false,
    unavailableReason: null,
  },
];

/**
 * The full validated B20 catalog as manage rows: Tier 1 blue chips default on, Tier 2 iShares
 * and the Tier 3 long tail default off but searchable by ticker, bare ticker, company or brand
 * alias. Zero-supply tokens stay discoverable yet cannot be enabled until supply exists.
 */
function stockRows(entries: ReturnType<typeof sortCatalogForManage>): ManageAssetRow[] {
  return entries.map((entry) => {
    const name = catalogDisplayName(entry);
    return {
      key: `asset-${entry.symbol}`,
      visibilityKey: assetVisibilityKeyForAsset(entry.symbol),
      name,
      qualifier: entry.zeroSupply
        ? `${entry.symbol} · No supply yet`
        : entry.transferPaused
          ? `${entry.symbol} · Paused by issuer`
          : `${entry.symbol} · Base`,
      // Local synced icon only: the stored catalog never sends the browser to a remote burst.
      icon: getInlineTokenIcon(entry.bareSymbol, entry.localIcon ?? ""),
      badge: BASE_BADGE_ICON_DATA_URI,
      badgeAlt: "Base",
      tile: true,
      searchText: [entry.symbol, entry.bareSymbol, name, entry.name, ...entry.aliases].join(" ").toLowerCase(),
      defaultEnabled: entry.defaultEnabled,
      unavailable: entry.zeroSupply,
      unavailableReason: entry.zeroSupply ? "No supply yet" : null,
    };
  });
}

function testnetRows(): ManageAssetRow[] {
  return TESTNET_CHAIN_META.map((chain) => ({
    key: `chain-${chain.id}`,
    visibilityKey: assetVisibilityKeyForChain(chain.id),
    name: "USD Coin",
    qualifier: `USDC · ${chain.networkName}`,
    icon: getInlineTokenIcon("USDC", "/tokens/usdc.svg"),
    badge: chain.badgeIcon,
    badgeAlt: chain.networkName,
    tile: false,
    searchText: `usdc ${chain.id} ${chain.networkName}`.toLowerCase(),
    defaultEnabled: true,
    unavailable: false,
    unavailableReason: null,
  }));
}

function RowIcon({ src, symbol, tile }: { src: string; symbol: string; tile: boolean }) {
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
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={cn("size-full object-cover", tile ? "" : "rounded-full")}
    />
  );
}

/**
 * Skeleton mirroring the exact row geometry: the rounded overlapping card, left squircle icon
 * box, two quiet text bars and the right toggle pill. Theme-token muted fills with the standard
 * gentle pulse - no flashing, no extra shadows, no layout shift when real rows replace them.
 */
function AssetRowSkeleton({ overlap }: { overlap: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex items-center justify-between px-[18px] py-4 rounded-[24px] bg-card border border-border",
        overlap && "-mt-3",
      )}
    >
      <div className="flex items-center gap-3.5 min-w-0">
        <Skeleton className="size-10 shrink-0 rounded-[13px]" />
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-3.5 w-28 rounded-full" />
          <Skeleton className="h-2.5 w-16 rounded-full" />
        </div>
      </div>
      <Skeleton className="h-6 w-10 shrink-0 rounded-full ml-3" />
    </div>
  );
}

/**
 * One catalog row, memoized: toggling a switch re-renders only that row, never the list. The
 * overlap card keeps Fazer's rounded language but with a single light shadow - the old dual
 * stacked shadow over 500 negative-margin rows was a compositing hotspot that hung scrolling.
 * content-visibility was tried and REMOVED: the overlap makes row stride (61.6px) differ from
 * row box height (73.6px), so any intrinsic-size estimate misestimates scroll geometry deep in
 * the catalog and the shifting scroll height reads as stuck, jumpy scrolling. The 30+30 window
 * already bounds the DOM, so plain rows are the fast correct answer.
 */
const AssetRow = memo(function AssetRow({
  row,
  visible,
  locked,
  overlap,
  onToggle,
}: {
  row: ManageAssetRow;
  visible: boolean;
  locked: boolean;
  overlap: boolean;
  onToggle: (visibilityKey: string, defaultEnabled: boolean) => void;
}) {
  const handleClick = useCallback(() => {
    if (!locked) onToggle(row.visibilityKey, row.defaultEnabled);
  }, [locked, onToggle, row.visibilityKey, row.defaultEnabled]);
  return (
    <div
      role="button"
      tabIndex={locked ? -1 : 0}
      onClick={handleClick}
      onKeyDown={(event) => {
        if (locked) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onToggle(row.visibilityKey, row.defaultEnabled);
        }
      }}
      aria-label={`${visible ? "Hide" : "Show"} ${row.name}`}
      className={cn(
        "flex items-center justify-between px-[18px] py-4 rounded-[24px] bg-card border border-border text-left",
        "shadow-[0_1px_4px_rgba(13,16,23,0.06)] dark:shadow-[0_1px_4px_rgba(0,0,0,0.3)]",
        "transition-colors cursor-pointer",
        locked && "cursor-default",
        row.unavailable && "opacity-60",
        overlap && "-mt-3",
      )}
    >
      <div className="flex items-center gap-3.5 min-w-0">
        <div className="relative size-10 shrink-0">
          {row.tile ? (
            <div className="size-full rounded-[13px] overflow-hidden">
              <RowIcon src={row.icon} symbol={row.name} tile />
            </div>
          ) : (
            <RowIcon src={row.icon} symbol={row.name} tile={false} />
          )}
          <div className="absolute -bottom-1 -right-1 size-[18px] rounded-full border-2 border-card bg-card shadow-xs overflow-hidden flex items-center justify-center">
            <Image
              src={row.badge}
              alt={row.badgeAlt}
              width={20}
              height={20}
              unoptimized
              loading="lazy"
              decoding="async"
              className="size-full object-cover"
            />
          </div>
        </div>
        <div className="min-w-0 flex flex-col">
          <span className="text-[15.5px] font-bold tracking-tight text-foreground leading-snug truncate">
            {row.name}
          </span>
          <span className="text-[12px] text-muted-foreground truncate leading-tight mt-0.5">
            {row.qualifier}
          </span>
        </div>
      </div>
      <span
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        className="shrink-0 pl-3"
      >
        <Switch
          checked={visible}
          disabled={locked}
          onCheckedChange={() => onToggle(row.visibilityKey, row.defaultEnabled)}
          aria-label={`${visible ? "Hide" : "Show"} ${row.name}`}
        />
      </span>
    </div>
  );
});

export function ManageAssetsDrawer({
  isOpen,
  onClose,
  networkMode,
  zIndex = "z-[100]",
}: {
  isOpen: boolean;
  onClose: () => void;
  networkMode: NetworkMode;
  zIndex?: string;
}) {
  const { isVisible, toggle } = useAssetVisibility();
  const { entries: catalogEntries, loading: catalogLoading } = useTokenizedStockCatalog(networkMode === "mainnet" && isOpen);
  const [query, setQuery] = useState("");
  // Deferred query: typing never blocks on the 529-row filter pass, and the catalog entries
  // carry a precomputed lowercase haystack so each keystroke is one cheap substring scan.
  const deferredQuery = useDeferredValue(query);

  const rows = useMemo(() => {
    if (networkMode !== "mainnet") {
      const all = testnetRows();
      const q = deferredQuery.trim().toLowerCase();
      return q ? all.filter((row) => row.searchText.includes(q)) : all;
    }
    // Alias-aware ordering: the catalog search matches brand names ("spacex") and bare tickers
    // ("spcx") identically, then the manage ordering keeps enabled rows first within each tier.
    const filteredEntries = sortCatalogForManage(searchCatalog(catalogEntries, deferredQuery));
    const stocks = stockRows(filteredEntries);
    const q = deferredQuery.trim().toLowerCase();
    if (!q) return [...CORE_MAINNET_ROWS, ...stocks];
    const core = CORE_MAINNET_ROWS.filter((row) => row.searchText.includes(q));
    return [...core, ...stocks];
  }, [networkMode, deferredQuery, catalogEntries]);

  // Chunked mounting: only a small window of rows ever exists in the DOM at once. The first
  // chunk always covers every enabled row (they sort first), and scrolling the sentinel into
  // view appends the next chunk. Searching filters the full catalog instantly but still mounts
  // matches in chunks, so even a one-letter query can never flood the DOM.
  const [visibleCount, setVisibleCount] = useState(MANAGE_ASSETS_INITIAL_ROWS);
  // Window reset on search/mode changes uses the render-phase adjustment pattern: no effect,
  // no cascade - the count snaps back to the initial window synchronously with the input change.
  const windowKey = `${deferredQuery}|${networkMode}|${isOpen}`;
  const [prevWindowKey, setPrevWindowKey] = useState(windowKey);
  if (windowKey !== prevWindowKey) {
    setPrevWindowKey(windowKey);
    setVisibleCount(MANAGE_ASSETS_INITIAL_ROWS);
  }
  // Progressive 30 + 30 mounting: an IntersectionObserver sentinel sits at the end of the
  // scroll content, rooted INSIDE the sheet's own scroll container with 300px of preload
  // margin, so the next chunk is already mounted before the user reaches the bottom. Appending
  // is a pure memory slice - zero network, zero RPC, zero artificial delay. The observer reads
  // the row count through a ref so it is created once per open, never cascading with re-renders.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const rowsLengthRef = useRef(rows.length);
  useEffect(() => {
    rowsLengthRef.current = rows.length;
  }, [rows.length]);
  // Cascade safeguard: the sentinel may append ONLY after a genuine user scroll since the last
  // window reset. Without this guard a pathological layout (or a bootstrap transient) could
  // chain-append the whole catalog without any interaction - the exact flood this design exists
  // to prevent. Real usage always scrolls before the sentinel can intersect, so the guard is
  // behaviorally invisible.
  const hasScrolledRef = useRef(false);
  const flagScrolled = useCallback(() => {
    hasScrolledRef.current = true;
  }, []);
  useEffect(() => {
    if (!isOpen) return;
    const box = scrollRef.current;
    const sentinel = sentinelRef.current;
    if (!box || !sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!hasScrolledRef.current) return;
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((count) => (count < rowsLengthRef.current ? nextVisibleCount(count, rowsLengthRef.current) : count));
        }
      },
      { root: box, rootMargin: "300px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [isOpen, networkMode]);
  // Window resets (close/reopen, search edits) also snap the scroll position back to the top,
  // so the sentinel never re-inflates the window through scroll clamping after a reset.
  useEffect(() => {
    if (!isOpen) return;
    hasScrolledRef.current = false;
    const box = scrollRef.current;
    if (box) box.scrollTop = 0;
  }, [isOpen, windowKey]);
  const renderedRows = useMemo(() => visibleSlice(rows, visibleCount), [rows, visibleCount]);

  const queryActive = deferredQuery.trim().length > 0;
  const coldSkeletonsVisible = showColdSkeletons({
    catalogLoading,
    catalogEntryCount: catalogEntries.length,
    isMainnet: networkMode === "mainnet",
    queryActive,
  });
  const tailSkeletons = tailSkeletonCount(visibleCount, rows.length, coldSkeletonsVisible);

  // Stable toggle binding: rows are memoized, so the callback identity must never change
  // per-row - one flip re-renders exactly one card instead of all 529.
  const handleToggle = useCallback(
    (visibilityKey: string, defaultEnabled: boolean) => {
      toggle(visibilityKey, defaultEnabled);
    },
    [toggle],
  );

  function handleClose() {
    setQuery("");
    onClose();
  }

  return (
    <DrawerPortal isOpen={isOpen} onClose={handleClose} zIndex={zIndex}>
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Manage assets"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[92dvh] transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />
        <div className="flex items-center justify-between px-5 sm:px-6 pt-2.5 pb-2 shrink-0">
          <span className="text-[17px] font-semibold tracking-[-0.01em]">Manage Assets</span>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close"
            className="p-1.5 -mr-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/80 transition-colors cursor-pointer"
          >
            <X className="size-5" />
          </button>
        </div>

        <div className="px-5 sm:px-6 pb-3 shrink-0">
          <div className="flex items-center gap-2.5 rounded-full border border-border bg-muted/70 px-4 py-2.5 focus-within:border-primary/50 focus-within:bg-muted/40 transition-colors">
            <Search className="size-4.5 text-muted-foreground shrink-0" aria-hidden="true" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search assets"
              aria-label="Search assets"
              className="w-full bg-transparent text-[15px] outline-none placeholder:text-muted-foreground/70"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search"
                className="p-0.5 rounded-full text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        </div>

        <div
          ref={scrollRef}
          onScroll={flagScrolled}
          className="flex-1 min-h-0 px-5 sm:px-6 pb-8 pt-1 overflow-y-auto overscroll-contain thin-scrollbar"
        >
          {rows.length === 0 && !coldSkeletonsVisible ? (
            // Zero-match search: a clean empty state, never skeletons.
            <p className="text-center text-[13px] text-muted-foreground py-10">
              No assets match your search.
            </p>
          ) : (
            <div className="flex flex-col">
              {renderedRows.map((row, index) => {
                const locked = isVisibilityLocked(row.visibilityKey) || row.unavailable;
                const visible = row.unavailable ? false : isVisible(row.visibilityKey, row.defaultEnabled);
                return (
                  <AssetRow
                    key={row.key}
                    row={row}
                    visible={visible}
                    locked={locked}
                    overlap={index !== 0}
                    onToggle={handleToggle}
                  />
                );
              })}
              {coldSkeletonsVisible
                ? // Cold first load only: six exact-geometry placeholders while the catalog is
                  // genuinely uncached. Warm opens skip this entirely - zero skeleton flash.
                  Array.from({ length: 6 }, (_, i) => (
                    <AssetRowSkeleton key={`cold-${i}`} overlap={renderedRows.length + i !== 0} />
                  ))
                : null}
              {Array.from({ length: tailSkeletons }, (_, i) => (
                // Tail state: two compact placeholders beneath the list while unmounted rows
                // remain. They vanish in the same synchronous pass that appends the next chunk.
                <AssetRowSkeleton key={`tail-${i}`} overlap />
              ))}
              <div ref={sentinelRef} aria-hidden="true" className="h-px shrink-0" />
            </div>
          )}
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
