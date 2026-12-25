"use client";

import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  MoreHorizontal,
  QrCode,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";
import { DrawerPortal } from "@/components/drawer-shell";
import { GlassTabs } from "@/components/glass-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { SafeLogo } from "@/features/vaults/components/safe-logo";
import { ASSET_ACTIVITY_CHANGED_EVENT } from "@/lib/asset-activity-refresh";
import { extensionFetch, isExtensionFrameContext } from "@/lib/extension-bridge";
import { networkModeHeaders, readNetworkMode } from "@/lib/network-mode-client";
import type { ScopedActivityFilter, ScopedActivityItem } from "@/lib/asset-activity";
import { STACKED_CARD_CLASS, STACKED_CARD_OVERLAP } from "@/lib/stacked-card";
import { getActiveUserId } from "@/lib/active-user";
import { getCuratorLogo } from "@/lib/curator-registry";
import { scopedUserKey } from "@/lib/user-scoped-key";
import { readFlowState, writeFlowState } from "@/lib/flow-persistence";
import { getTokenLogo } from "@/lib/token-registry";
import { registryEntryBySymbol } from "@/lib/tokenized-stock-registry";
import { BASE_BADGE_ICON_DATA_URI } from "@/lib/token-icons";
import { cn } from "@/lib/utils";
import type { StoredAssetType } from "@/lib/tokenized-stock-catalog";

/**
 * What a tapped portfolio row hands to the asset detail sheet: everything the row already
 * knows, so the hero renders instantly while the stored-catalog detail payload loads behind it.
 */
export interface AssetDetailTarget {
  /** Canonical symbol: `USDC`, `ETH`, or the B20 ticker (`NVDAc`). */
  symbol: string;
  /** Bare display ticker (`NVDA`) - same as symbol for core assets. */
  bareSymbol: string;
  /** Consumer-clean display name (`NVIDIA`). */
  name: string;
  /** Row icon (inline data uri or local path). */
  icon: string;
  /** Square stock tile crop vs circular coin. */
  tile: boolean;
  /** Cached portfolio balance in token units. */
  balance: number;
  /** Cached portfolio USD total (may use venue fallback pricing - the hero never shows it for null-NAV stocks). */
  usdValue: number;
  /** Row price per token when known (ETH live price, stock NAV). */
  price: number | null;
}

/** The `/api/asset-detail` payload consumed by the sheet. */
export interface AssetDetailPayload {
  asset: {
    symbol: string;
    bareTicker: string;
    name: string;
    description: string;
    assetType: StoredAssetType;
    contractAddress: string | null;
    decimals: number;
    multiplier: number;
    totalSupply: string;
    navPrice: number | null;
    navPriceUpdatedAt: string | null;
    isin: string | null;
    adgmIsin: string | null;
    firstMintDate: string | null;
    prospectusUrl: string | null;
    iconPath: string | null;
    iconUrl: string | null;
    pausedFeatures: number[];
  };
  primary: boolean;
  escrowAllowlisted: boolean | null;
  routing: "direct+escrow" | "direct" | null;
  morphoMarket: { id: string; lltv: number } | null;
  liveTransferPaused: boolean;
  activity: ScopedActivityItem[];
  activityTotal: number;
}

/**
 * Client cache for `/api/asset-detail`: reopening a tapped asset renders instantly from the last
 * payload instead of a skeleton flash. Entries live 45s, are strictly scoped per network mode so
 * a testnet answer can never paint under mainnet, and clear wholesale on activity/balance events
 * so a settled transaction never shows stale numbers.
 */
export const ASSET_DETAIL_CACHE_TTL_MS = 45_000;
const ASSET_DETAIL_CACHE_MAX_ENTRIES = 50;

export interface CachedAssetDetail {
  payload: AssetDetailPayload;
  staleNote: string | null;
}

const assetDetailCache = new Map<string, { at: number; value: CachedAssetDetail }>();

function assetDetailCacheKey(networkMode: string, symbol: string): string {
  return `${networkMode}:${symbol.toUpperCase()}`;
}

export function getCachedAssetDetail(
  networkMode: string,
  symbol: string,
  now: number = Date.now(),
): CachedAssetDetail | null {
  const key = assetDetailCacheKey(networkMode, symbol);
  const entry = assetDetailCache.get(key);
  if (!entry) return null;
  if (now - entry.at >= ASSET_DETAIL_CACHE_TTL_MS) {
    assetDetailCache.delete(key);
    return null;
  }
  // Refresh recency so hot entries survive the bound.
  assetDetailCache.delete(key);
  assetDetailCache.set(key, entry);
  return entry.value;
}

export function setCachedAssetDetail(
  networkMode: string,
  symbol: string,
  value: CachedAssetDetail,
  now: number = Date.now(),
): void {
  const key = assetDetailCacheKey(networkMode, symbol);
  assetDetailCache.delete(key);
  assetDetailCache.set(key, { at: now, value });
  while (assetDetailCache.size > ASSET_DETAIL_CACHE_MAX_ENTRIES) {
    const oldest = assetDetailCache.keys().next().value;
    if (oldest === undefined) break;
    assetDetailCache.delete(oldest);
  }
}

export function clearAssetDetailCache(): void {
  assetDetailCache.clear();
}

const usd = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const tokenAmount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });

function formatCompactSupply(raw: string): string {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return raw;
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/**
 * One middle ellipsis, guaranteed: the formatted contract renders in a `whitespace-nowrap`
 * span so CSS can never clip it into a second `...` (no `0x833589...bdA...`).
 */
export function shortContractAddress(address: string, head = 8, tail = 6): string {
  if (address.length <= head + tail + 3) return address;
  return `${address.slice(0, head)}...${address.slice(-tail)}`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** One key-value metadata row inside the details card. */
function DetailRow({
  label,
  value,
  mono = false,
  copyValue,
  href,
}: {
  label: string;
  value: string;
  mono?: boolean;
  copyValue?: string;
  href?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <span className="text-[13px] text-muted-foreground shrink-0">{label}</span>
      <span className="inline-flex min-w-0 items-center justify-end gap-1.5">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "min-w-0 truncate text-[13.5px] font-semibold text-foreground inline-flex items-center gap-1 hover:underline underline-offset-4",
              mono && "fazer-mono text-[12.5px]",
            )}
          >
            {value}
            <ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
          </a>
        ) : copyValue ? (
          <CopyPillButton label={label} value={copyValue}>
            <span className={cn("min-w-0 truncate text-[12px] font-semibold text-foreground", mono && "fazer-mono")}>
              {value}
            </span>
          </CopyPillButton>
        ) : (
          <span className={cn("min-w-0 truncate text-[13.5px] font-semibold text-foreground text-right", mono && "fazer-mono text-[12.5px]")}>
            {value}
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * The compact Token info card on the overview: header + chevron, one contract row (single-ellipsis
 * mono, copy-only - no external redirect), and a 3-line description preview. It's a `role="button"`
 * div, never a <button>, so the inner copy button stays valid HTML.
 */
export function TokenInfoSummaryCard({
  contractAddress,
  description,
  loading,
  failed,
  onOpenInfo,
}: {
  contractAddress: string | null;
  description: string;
  loading: boolean;
  failed: boolean;
  onOpenInfo: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpenInfo}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenInfo();
        }
      }}
      className="border-t border-b border-border/60 py-3 transition-colors hover:bg-muted/20 active:bg-muted/30 cursor-pointer"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[13px] font-semibold tracking-tight text-muted-foreground">Token info</h3>
        <span
          className="grid size-6 shrink-0 place-items-center rounded-full bg-muted/70 dark:bg-muted/45 text-muted-foreground"
          aria-hidden="true"
        >
          <ChevronRight className="size-3.5" />
        </span>
      </div>
      {loading ? (
        <div className="mt-2 space-y-1.5" aria-busy="true">
          <Skeleton className="h-3 w-2/3 rounded-full bg-muted" />
          <Skeleton className="h-3 w-full rounded-full bg-muted" />
          <Skeleton className="h-3 w-1/2 rounded-full bg-muted" />
        </div>
      ) : failed ? (
        <p className="mt-2 text-[12.5px] text-muted-foreground">Token info unavailable right now</p>
      ) : (
        <>
          <div className="mt-2 pt-2 border-t border-border/40 flex items-center justify-between gap-3">
            <span className="text-[12px] font-medium text-muted-foreground shrink-0">Contract address</span>
            {contractAddress ? (
              <button
                type="button"
                aria-label="Copy Contract address"
                onClick={async (e) => {
                  e.stopPropagation();
                  try {
                    await navigator.clipboard.writeText(contractAddress);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1400);
                  } catch {
                    // clipboard denial simply shows no feedback
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") e.stopPropagation();
                }}
                className="inline-flex items-center gap-1 shrink-0 rounded-full bg-muted/60 hover:bg-muted dark:bg-muted/40 dark:hover:bg-muted/65 border border-border/60 px-2 py-0.5 transition-colors cursor-pointer active:scale-95"
              >
                <span className="whitespace-nowrap shrink-0 fazer-mono text-[11px] font-semibold text-foreground">
                  {shortContractAddress(contractAddress)}
                </span>
                {copied ? <Check className="size-3 text-success shrink-0" /> : <Copy className="size-3 text-muted-foreground shrink-0" />}
              </button>
            ) : (
              <span className="inline-flex items-center rounded-full bg-muted/60 dark:bg-muted/40 border border-border/60 px-2 py-0.5 text-[11px] font-semibold text-foreground whitespace-nowrap">
                Native asset
              </span>
            )}
          </div>
          {description ? (
            <p className="mt-2 text-[12px] leading-[1.45] text-muted-foreground/90 line-clamp-3">{description}</p>
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * The nested Token info view inside the same sheet: the untruncated description, the grouped
 * metadata card, and the Regulation S footer for tokenized stocks/ETFs. The contract address is
 * copy-only here too - no external redirect links.
 */
export function TokenInfoDetailView({ detail }: { detail: AssetDetailPayload }) {
  const [expanded, setExpanded] = useState(false);
  const asset = detail.asset;
  const description = asset.description?.trim() ?? "";
  const isLongDescription = description.length > 220;
  const isStock = asset.assetType === "stock" || asset.assetType === "etf";
  const typeLabel =
    asset.assetType === "stock"
      ? "Stock"
      : asset.assetType === "etf"
        ? "ETF"
        : asset.assetType === "stablecoin"
          ? "Stablecoin"
          : asset.assetType === "native"
            ? "Native"
            : "Asset";
  const routingLabel = detail.routing === "direct+escrow" ? "Direct + Payment links" : detail.routing === "direct" ? "Direct only" : null;
  const totalSupply = Number(asset.totalSupply);
  return (
    <div className="space-y-5">
      {description ? (
        <div className="px-1">
          <p className={cn("text-[13.5px] leading-relaxed text-muted-foreground", !expanded && isLongDescription && "line-clamp-4")}>
            {description}
          </p>
          {isLongDescription ? (
            <div className="mt-2 flex justify-center">
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
                className="text-[13px] font-semibold text-foreground/80 hover:text-foreground transition-colors cursor-pointer select-none"
              >
                {expanded ? "Show less" : "Read more"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      <section className="rounded-[24px] bg-card border border-border/90 px-4 py-1.5 divide-y divide-border/50 shadow-[0_2px_14px_rgba(13,16,23,0.06),0_1px_3px_rgba(13,16,23,0.04)] dark:shadow-[0_2px_14px_rgba(0,0,0,0.38),0_1px_3px_rgba(0,0,0,0.28)]">
        {asset.contractAddress ? (
          <div className="flex items-center justify-between gap-3 py-2.5">
            <span className="text-[13px] text-muted-foreground shrink-0">Contract address</span>
            <span className="inline-flex items-center gap-1.5 shrink-0">
              <CopyPillButton label="Contract address" value={asset.contractAddress}>
                <span className="whitespace-nowrap shrink-0 fazer-mono text-[12px] font-semibold text-foreground">
                  {shortContractAddress(asset.contractAddress)}
                </span>
              </CopyPillButton>
            </span>
          </div>
        ) : (
          <DetailRow label="Contract address" value="Native asset" />
        )}
        <DetailRow label="Asset type" value={typeLabel} />
        {routingLabel ? <DetailRow label="Routing" value={routingLabel} /> : null}
        {detail.morphoMarket ? (
          <DetailRow label="Borrow market" value={`${(detail.morphoMarket.lltv * 100).toFixed(1)}% LLTV`} />
        ) : null}
        {asset.totalSupply !== "" && Number.isFinite(totalSupply) && totalSupply > 0 ? (
          <DetailRow label="Total supply" value={formatCompactSupply(asset.totalSupply)} />
        ) : null}
        {Math.abs(asset.multiplier - 1) > 1e-9 ? <DetailRow label="Multiplier" value={asset.multiplier.toFixed(4)} /> : null}
        {asset.isin ? <DetailRow label="ISIN" value={asset.isin} mono copyValue={asset.isin} /> : null}
        {asset.adgmIsin ? <DetailRow label="ADGM ISIN" value={asset.adgmIsin} mono copyValue={asset.adgmIsin} /> : null}
        {asset.firstMintDate ? <DetailRow label="First mint" value={formatDate(asset.firstMintDate)} /> : null}
        <DetailRow label="Decimals" value={String(asset.decimals)} />
        {asset.prospectusUrl ? <DetailRow label="Prospectus" value="View PDF" href={asset.prospectusUrl} /> : null}
      </section>
      {isStock ? (
        <p className="text-[11px] leading-relaxed text-muted-foreground/70 text-center px-4 pb-1">
          Regulation S offering - not available to US persons.
        </p>
      ) : null}
    </div>
  );
}

/** The tactile frosted copy pill shared by every copyable metadata value (CA, ISIN, ADGM ISIN). */
function CopyPillButton({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={`Copy ${label}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1400);
        } catch {
          // clipboard denial simply shows no feedback
        }
      }}
      className="inline-flex min-w-0 items-center gap-1.5 shrink-0 rounded-full bg-muted/75 hover:bg-muted dark:bg-muted/45 dark:hover:bg-muted/70 px-2.5 py-1 transition-colors cursor-pointer active:scale-95"
    >
      {children}
      {copied ? <Check className="size-3.5 shrink-0 text-success" /> : <Copy className="size-3.5 shrink-0 text-muted-foreground" />}
    </button>
  );
}

/* ---- Transaction history rows: shared by the summary card and the nested paginated view ---- */

interface ActivityLogo {
  symbol: string;
  src?: string;
}

function tokenLogoFor(symbol: string): ActivityLogo {
  const entry = registryEntryBySymbol(symbol);
  if (entry) return { symbol: entry.bareTicker, src: entry.icon ?? undefined };
  return { symbol, src: getTokenLogo(symbol) };
}

function vaultCuratorLogoFor(vaultName: string): ActivityLogo {
  const norm = vaultName.toLowerCase();
  const knownCurator =
    norm.includes("galaxy") ||
    norm.includes("keyrock") ||
    norm.includes("steakhouse") ||
    norm.includes("gauntlet") ||
    norm.includes("bitwise") ||
    norm.includes("dialectic") ||
    norm.includes("pangolins") ||
    norm.includes("flowmark");
  return {
    symbol: vaultName || "Morpho",
    src: knownCurator ? getCuratorLogo(vaultName) : "/brand/tokens/morpho.svg",
  };
}

/**
 * Official logo pair matching VaultActivityList 1-to-1:
 * - Borrow / Repay: collateral stock logo (back) + USDC logo (front)
 * - Earn Supply / Withdraw / Reward: USDC logo (back) + curator logo (front)
 * - Swap: sell/buy token logos overlapped
 * - Receive / Refund / Sent: official token logo with subtle directional corner badge
 */
function ActivityRowLogo({ item }: { item: ScopedActivityItem }) {
  if (item.kind === "vault") {
    const usdc: ActivityLogo = { symbol: "USDC", src: getTokenLogo("USDC") };
    const subtitle = item.subtitle ?? "";
    const collateralMatch = /^([A-Za-z0-9]+)\s+Collateral/i.exec(subtitle);
    const back = collateralMatch ? tokenLogoFor(collateralMatch[1]) : usdc;
    const front = collateralMatch ? usdc : vaultCuratorLogoFor(subtitle);
    return (
      <span className="relative flex items-center shrink-0" aria-hidden="true">
        <span className="size-8 rounded-full overflow-hidden ring-2 ring-card bg-card">
          <SafeLogo src={back.src} symbol={back.symbol} size={32} />
        </span>
        <span className="size-8 rounded-full overflow-hidden ring-2 ring-card bg-card -ml-3">
          <SafeLogo src={front.src} symbol={front.symbol} size={32} />
        </span>
      </span>
    );
  }

  if (item.kind === "swap") {
    const otherMatch = /^Swap (?:to|from) ([A-Za-z0-9]+)$/i.exec(item.label);
    const primary = tokenLogoFor(item.symbol);
    const other = otherMatch ? tokenLogoFor(otherMatch[1]) : { symbol: "USDC", src: getTokenLogo("USDC") };
    const back = item.sign === "-" ? primary : other;
    const front = item.sign === "-" ? other : primary;
    return (
      <span className="relative flex items-center shrink-0" aria-hidden="true">
        <span className="size-8 rounded-full overflow-hidden ring-2 ring-card bg-card">
          <SafeLogo src={back.src} symbol={back.symbol} size={32} />
        </span>
        <span className="size-8 rounded-full overflow-hidden ring-2 ring-card bg-card -ml-3">
          <SafeLogo src={front.src} symbol={front.symbol} size={32} />
        </span>
      </span>
    );
  }

  const logo = tokenLogoFor(item.symbol);
  const incoming = item.kind === "received" || item.kind === "refund";
  return (
    <span className="relative inline-flex size-8 shrink-0" aria-hidden="true">
      <span className="block size-8 rounded-full overflow-hidden ring-1 ring-border/50 bg-card">
        <SafeLogo src={logo.src} symbol={logo.symbol} size={32} />
      </span>
      <span
        className={cn(
          "absolute -bottom-0.5 -right-0.5 grid size-4 place-items-center rounded-full ring-2 ring-card",
          incoming ? "bg-success text-white" : "bg-muted text-foreground",
        )}
      >
        {incoming ? <ArrowDown className="size-2.5" strokeWidth={2.8} /> : <ArrowUp className="size-2.5" strokeWidth={2.8} />}
      </span>
    </span>
  );
}

/** `Dec 17` inside the current year, `Dec 17, 2025` across years - the day-group heading idiom. */
function activityDayLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const opts: Intl.DateTimeFormatOptions =
    date.getFullYear() === new Date().getFullYear()
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" };
  return date.toLocaleDateString("en-US", opts);
}

function activityTimeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** One signed activity row's content: logo, label + subtitle + time, amount + USD estimate. */
function ActivityRowContent({ item, unitPrice }: { item: ScopedActivityItem; unitPrice: number | null }) {
  const usdEstimate = unitPrice != null ? (Number(item.amount) || 0) * unitPrice : null;
  return (
    <>
      <div className="flex items-center gap-3 min-w-0">
        <ActivityRowLogo item={item} />
        <div className="min-w-0 flex flex-col">
          <span className="text-[13.5px] font-semibold text-foreground truncate">{item.label}</span>
          <span className="text-[11.5px] text-muted-foreground truncate">
            {item.subtitle ? `${item.subtitle} · ` : ""}
            {activityDayLabel(item.date)}
            {activityTimeLabel(item.date) ? ` · ${activityTimeLabel(item.date)}` : ""}
            {item.failed ? " · Failed" : ""}
          </span>
        </div>
      </div>
      <div className="flex flex-col items-end shrink-0">
        <span
          className={cn(
            "text-[13.5px] font-bold fazer-num",
            item.sign === "+" ? "text-success" : "text-foreground",
            item.failed && "text-muted-foreground line-through",
          )}
        >
          {item.sign}
          {tokenAmount.format(Number(item.amount) || 0)} {item.symbol}
        </span>
        {usdEstimate != null ? (
          <span className="text-[11px] text-muted-foreground fazer-num">
            {usdEstimate > 0 && usdEstimate < 0.01 ? "<$0.01" : `$${usd.format(usdEstimate)}`}
          </span>
        ) : null}
      </div>
    </>
  );
}

/**
 * The nested Transaction details view inside the same sheet: logo hero, the signed amount with
 * its USD estimate, and the grouped metadata card (status, type, asset, details, date).
 */
export function TransactionDetailNestedView({ item, unitPrice }: { item: ScopedActivityItem; unitPrice: number | null }) {
  const usdEstimate = unitPrice != null ? (Number(item.amount) || 0) * unitPrice : null;
  const typeLabel =
    item.kind === "received"
      ? "Received"
      : item.kind === "refund"
        ? "Refund"
        : item.kind === "sent"
          ? "Sent"
          : item.kind === "swap"
            ? "Swap"
            : "DeFi";
  return (
    <div className="space-y-5">
      <div className="flex flex-col items-center text-center pt-1">
        <span className="inline-flex items-center justify-center size-12 my-1">
          <span className="inline-flex scale-150 origin-center">
            <ActivityRowLogo item={item} />
          </span>
        </span>
        <span className="mt-2.5 text-[15px] font-bold tracking-tight text-foreground">{item.label}</span>
        <span
          className={cn(
            "mt-1 text-[26px] font-bold tracking-tight fazer-num",
            item.sign === "+" ? "text-success" : "text-foreground",
            item.failed && "text-muted-foreground line-through",
          )}
        >
          {item.sign}
          {tokenAmount.format(Number(item.amount) || 0)} {item.symbol}
        </span>
        {usdEstimate != null ? (
          <span className="mt-1 text-[12.5px] text-muted-foreground fazer-num">
            {usdEstimate > 0 && usdEstimate < 0.01 ? "<$0.01" : `~$${usd.format(usdEstimate)}`}
          </span>
        ) : null}
      </div>

      <dl className="rounded-[24px] bg-card border border-border/90 px-4 py-3 space-y-2.5 text-[12.5px] sm:text-[13px] shadow-[0_2px_14px_rgba(13,16,23,0.06),0_1px_3px_rgba(13,16,23,0.04)] dark:shadow-[0_2px_14px_rgba(0,0,0,0.38),0_1px_3px_rgba(0,0,0,0.28)]">
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Status</dt>
          <dd className={cn("font-semibold", item.failed ? "text-destructive" : "text-success")}>{item.failed ? "Failed" : "Completed"}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Type</dt>
          <dd className="font-semibold text-foreground">{typeLabel}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Asset</dt>
          <dd className="font-semibold text-foreground fazer-num">{item.symbol}</dd>
        </div>
        {item.subtitle ? (
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Details</dt>
            <dd className="font-semibold text-foreground truncate max-w-[60%]">{item.subtitle}</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Date</dt>
          <dd className="font-semibold text-foreground">
            {activityDayLabel(item.date)}
            {activityTimeLabel(item.date) ? `, ${activityTimeLabel(item.date)}` : ""}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/**
 * The compact Transaction history card on the overview: header + chevron opens the nested
 * paginated view; the body shows at most the 5 rows bundled into /api/asset-detail.
 */
export function TransactionHistorySummaryCard({
  items,
  loading,
  failed,
  unitPrice,
  onOpenHistory,
  onSelectItem,
}: {
  items: ScopedActivityItem[];
  loading: boolean;
  failed: boolean;
  unitPrice: number | null;
  onOpenHistory: () => void;
  onSelectItem?: (item: ScopedActivityItem) => void;
}) {
  return (
    <section>
      <button
        type="button"
        onClick={onOpenHistory}
        className="w-full flex items-center justify-between gap-3 pb-2 cursor-pointer group"
      >
        <h3 className="text-[13px] font-semibold tracking-tight text-muted-foreground">Transaction history</h3>
        <span
          className="grid size-6 shrink-0 place-items-center rounded-full bg-muted/70 dark:bg-muted/45 text-muted-foreground group-hover:bg-muted group-hover:text-foreground transition-colors"
          aria-hidden="true"
        >
          <ChevronRight className="size-3.5" />
        </span>
      </button>
      {loading ? (
        <div className={cn("p-4", STACKED_CARD_CLASS)} aria-busy="true">
          <div className="divide-y divide-border/50">
            {Array.from({ length: 3 }, (_, i) => (
              <div key={i} className="flex items-center justify-between gap-3 py-2.5">
                <div className="flex items-center gap-3">
                  <Skeleton className="size-9 rounded-full bg-muted" />
                  <div className="space-y-1.5">
                    <Skeleton className="h-3.5 w-20 rounded-full bg-muted" />
                    <Skeleton className="h-3 w-14 rounded-full bg-muted" />
                  </div>
                </div>
                <Skeleton className="h-3.5 w-14 rounded-full bg-muted" />
              </div>
            ))}
          </div>
        </div>
      ) : failed ? (
        <div className={cn("p-4", STACKED_CARD_CLASS)}>
          <p className="text-[13px] text-muted-foreground">Couldn&apos;t load transaction history</p>
        </div>
      ) : items.length === 0 ? (
        <div className={cn("p-4", STACKED_CARD_CLASS)}>
          <p className="text-[13px] text-muted-foreground">No transactions yet</p>
        </div>
      ) : (
        <div className="flex flex-col">
          {items.slice(0, 5).map((item, idx) => (
            <button
              key={item.id}
              type="button"
              onClick={() => (onSelectItem ? onSelectItem(item) : onOpenHistory())}
              className={cn(
                "w-full px-4 py-3.5 text-left cursor-pointer active:scale-[0.995] flex items-center justify-between gap-3",
                STACKED_CARD_CLASS,
                idx > 0 && STACKED_CARD_OVERLAP,
              )}
            >
              <ActivityRowContent item={item} unitPrice={unitPrice} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * The nested full Transaction history view: filter pills, day-grouped rows, and strictly
 * 20-at-a-time pagination against GET /api/asset-activity so huge histories never overload Postgres.
 */
export function TransactionHistoryDetailView({
  symbol,
  hasVaultSurface,
  unitPrice,
  refreshTick,
  onSelectItem,
}: {
  symbol: string;
  hasVaultSurface: boolean;
  unitPrice: number | null;
  refreshTick: number;
  onSelectItem: (item: ScopedActivityItem) => void;
}) {
  const [filter, setFilter] = useState<ScopedActivityFilter>("all");
  const [items, setItems] = useState<ScopedActivityItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);

  // A confirmed send/swap/vault action upstream restarts the list from page 1: adjusting
  // state during render is the sanctioned answer to a changed prop.
  const [seenTick, setSeenTick] = useState(refreshTick);
  if (seenTick !== refreshTick) {
    setSeenTick(refreshTick);
    setItems([]);
    setPage(1);
    setLoading(true);
    setLoadingMore(false);
  }

  const pick = (next: ScopedActivityFilter) => {
    if (next === filter) return;
    setFilter(next);
    setItems([]);
    setPage(1);
    setLoading(true);
    setLoadingMore(false);
  };

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const res = await extensionFetch(
          `/api/asset-activity?symbol=${encodeURIComponent(symbol)}&page=${page}&pageSize=20&filter=${filter}`,
          {
            signal: controller.signal,
            credentials: "same-origin",
            headers: networkModeHeaders(undefined, readNetworkMode()),
          },
        );
        if (!res.ok) throw new Error(String(res.status));
        const json = (await res.json()) as { items: ScopedActivityItem[]; hasMore: boolean };
        if (controller.signal.aborted) return;
        setItems((prev) => {
          const seen = new Set(prev.map((entry) => entry.id));
          return [...prev, ...json.items.filter((entry) => !seen.has(entry.id))];
        });
        setHasMore(json.hasMore);
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    })();
    return () => controller.abort();
  }, [symbol, page, filter, refreshTick]);

  const pills: Array<{ key: ScopedActivityFilter; label: string }> = [
    { key: "all", label: "All" },
    { key: "received", label: "Received" },
    { key: "sent", label: "Sent" },
    { key: "swap", label: "Swaps" },
    ...(hasVaultSurface ? [{ key: "vault" as const, label: "DeFi" }] : []),
  ];

  // Day-grouped sections, mirroring the records ledger: one card per calendar day.
  const groups: Array<{ day: string; rows: ScopedActivityItem[] }> = [];
  for (const item of items) {
    const day = activityDayLabel(item.date);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.rows.push(item);
    else groups.push({ day, rows: [item] });
  }

  return (
    <div className="space-y-5">
      <GlassTabs
        tabs={pills}
        active={filter}
        onChange={pick}
        ariaLabel="Filter transaction history"
        fluid
      />

      {loading ? (
        <div className="rounded-[20px] bg-muted/40 dark:bg-muted/20 border border-border/60 divide-y divide-border/50 px-4" aria-busy="true">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="flex items-center justify-between gap-3 py-3">
              <div className="flex items-center gap-3">
                <Skeleton className="size-9 rounded-full bg-muted" />
                <div className="space-y-1.5">
                  <Skeleton className="h-3.5 w-24 rounded-full bg-muted" />
                  <Skeleton className="h-3 w-16 rounded-full bg-muted" />
                </div>
              </div>
              <Skeleton className="h-3.5 w-16 rounded-full bg-muted" />
            </div>
          ))}
        </div>
      ) : failed && items.length === 0 ? (
        <p className="py-3 text-center text-[13px] text-muted-foreground">Couldn&apos;t load transaction history</p>
      ) : items.length === 0 ? (
        <p className="py-3 text-center text-[13px] text-muted-foreground">No transactions yet</p>
      ) : (
        <div className="space-y-4">
          {groups.map((group) => (
            <div key={group.day}>
              <h4 className="text-[13px] font-semibold text-muted-foreground px-1 mb-2">{group.day}</h4>
              <div className="flex flex-col">
                {group.rows.map((item, index) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectItem(item)}
                    className={cn(
                      "w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer active:scale-[0.995]",
                      STACKED_CARD_CLASS,
                      index > 0 && STACKED_CARD_OVERLAP,
                    )}
                  >
                    <ActivityRowContent item={item} unitPrice={unitPrice} />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {!loading && items.length > 0 ? (
        hasMore ? (
          <div className="flex justify-center pt-1">
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => {
                setPage((p) => p + 1);
                setLoadingMore(true);
              }}
              className="rounded-full bg-muted/70 hover:bg-muted border border-border/70 px-5 py-2 text-[13px] font-semibold text-foreground transition-colors cursor-pointer disabled:opacity-60"
            >
              {loadingMore ? "Loading..." : "Load more"}
            </button>
          </div>
        ) : (
          <p className="pt-1 text-center text-[12px] text-muted-foreground">
            Showing all {items.length} transactions
          </p>
        )
      ) : null}
    </div>
  );
}

/**
 * The classic wallet asset detail sheet: opened by tapping any portfolio row on Home. A canonical
 * Fazer_Wizard bottom sheet with the balance hero, quick actions wired into the existing flows,
 * the stored-catalog metadata card, and asset-scoped activity - zero extra upstream fan-out.
 */
export function AssetDetailSheet({
  target,
  onClose,
  onSend,
  onReceive,
  onSwap,
  onBorrow,
}: {
  target: AssetDetailTarget | null;
  onClose: () => void;
  /** Reuses the shell's swipe channels: the sheet closes, then the matching drawer opens preselected. */
  onSend: (target: AssetDetailTarget) => void;
  onReceive: (target: AssetDetailTarget) => void;
  /** When provided, Swap opens the shell's in-place wizard drawer instead of routing to /swap. */
  onSwap?: (target: AssetDetailTarget) => void;
  /** When provided, Borrow opens the shell's vault wizard drawer instead of routing to /vaults. */
  onBorrow?: (target: AssetDetailTarget) => void;
}) {
  // The exit slide-down must keep its final content mounted: cache the last target and keep
  // rendering it while the sheet animates out.
  const [lastTarget, setLastTarget] = useState<AssetDetailTarget | null>(target);
  if (target && target !== lastTarget) setLastTarget(target);
  const shown = target ?? lastTarget;
  if (!shown) return null;
  return (
    <DrawerPortal isOpen={target != null} onClose={onClose}>
      <AssetDetailSheetFrame
        key={shown.symbol}
        shown={shown}
        onClose={onClose}
        onSend={onSend}
        onReceive={onReceive}
        onSwap={onSwap}
        onBorrow={onBorrow}
      />
    </DrawerPortal>
  );
}

/**
 * The sheet frame keyed by symbol: every asset open is a fresh mount, so detail state never
 * needs effect-time resets - closing unmounts, reopening refetches.
 */
function AssetDetailSheetFrame({
  shown,
  onClose,
  onSend,
  onReceive,
  onSwap,
  onBorrow,
}: {
  shown: AssetDetailTarget;
  onClose: () => void;
  onSend: (target: AssetDetailTarget) => void;
  onReceive: (target: AssetDetailTarget) => void;
  onSwap?: (target: AssetDetailTarget) => void;
  onBorrow?: (target: AssetDetailTarget) => void;
}) {
  const router = useRouter();
  // Instant reopen: a fresh cached payload mounts with zero skeleton flash; the sheet always
  // renders immediately since `shown` already carries the hero summary.
  const [detailResult, setDetailResult] = useState<{ payload: AssetDetailPayload; staleNote: string | null } | null>(
    () => getCachedAssetDetail(readNetworkMode(), shown.symbol),
  );
  const [detailFailed, setDetailFailed] = useState(false);
  // Nested in-sheet navigation: token-info/history swap the body inside the same drawer.
  const [view, setView] = useState<"overview" | "token-info" | "history" | "tx-detail">("overview");
  const [hasNavigatedView, setHasNavigatedView] = useState(false);
  const [selectedItem, setSelectedItem] = useState<ScopedActivityItem | null>(null);
  // Transaction details nests under whichever surface opened it: the overview preview rows and
  // the paginated history list both route Back correctly.
  const [txDetailReturnView, setTxDetailReturnView] = useState<"overview" | "history">("history");
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const savedScrollTopRef = useRef(0);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreMenuOpen]);
  // Any confirmed send/swap/claim/refund/borrow/repay bumps this, so the single bundled
  // asset-detail read refetches and activity can never sit stale behind the receipt.
  const [refreshTick, setRefreshTick] = useState(0);
  useEffect(() => {
    const bump = () => {
      // A settled transaction makes every cached detail stale: post-transaction opens refetch.
      clearAssetDetailCache();
      setRefreshTick((tick) => tick + 1);
    };
    window.addEventListener(ASSET_ACTIVITY_CHANGED_EVENT, bump);
    window.addEventListener("fazer:wallet-balance-updated", bump);
    return () => {
      window.removeEventListener(ASSET_ACTIVITY_CHANGED_EVENT, bump);
      window.removeEventListener("fazer:wallet-balance-updated", bump);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 12_000);
    (async () => {
      try {
        const res = await extensionFetch(`/api/asset-detail?symbol=${encodeURIComponent(shown.symbol)}`, {
          signal: controller.signal,
          credentials: "same-origin",
          headers: networkModeHeaders(undefined, readNetworkMode()),
        });
        if (!res.ok) throw new Error(String(res.status));
        const payload = (await res.json()) as AssetDetailPayload;
        if (controller.signal.aborted) return;
        // Staleness is computed once when the payload lands - an honest snapshot age, not a
        // per-render moving target.
        let staleNote: string | null = null;
        const typedStock = payload.asset.assetType === "stock" || payload.asset.assetType === "etf";
        if (typedStock && payload.asset.navPriceUpdatedAt) {
          const ageMs = Date.now() - new Date(payload.asset.navPriceUpdatedAt).getTime();
          if (ageMs > 16 * 60 * 60 * 1000) {
            staleNote = `Price as of ${new Date(payload.asset.navPriceUpdatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })} - markets may be closed`;
          }
        }
        const result = { payload, staleNote };
        setCachedAssetDetail(readNetworkMode(), shown.symbol, result);
        setDetailFailed(false);
        setDetailResult(result);
      } catch {
        if (timedOut || !controller.signal.aborted) setDetailFailed(true);
      } finally {
        window.clearTimeout(timeoutId);
      }
    })();
    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetch per mount and per activity-changing event
  }, [refreshTick]);

  const detail = detailResult?.payload ?? null;
  const staleNote = detailResult?.staleNote ?? null;

  const symbol = shown.symbol;

  // USD hero value: USDC is the dollar unit; ETH and stocks prefer the live portfolio price
  // (Coinbase NAV or LI.FI market price) and fall back to stored catalog NAV before showing "-".
  const navPrice = detail?.asset.navPrice ?? null;
  const livePrice = shown.price != null && Number.isFinite(shown.price) && shown.price > 0 ? shown.price : null;
  const unitPrice = symbol === "USDC" ? 1 : (livePrice ?? navPrice);
  let heroUsd: number | null = null;
  if (symbol === "USDC") heroUsd = shown.balance;
  else if (symbol === "ETH") heroUsd = livePrice != null ? shown.balance * livePrice : null;
  else if (unitPrice != null) heroUsd = shown.balance * unitPrice;

  const transferPaused = detail?.liveTransferPaused === true;

  const openNested = (next: "token-info" | "history") => {
    savedScrollTopRef.current = scrollRef.current?.scrollTop ?? 0;
    setMoreMenuOpen(false);
    setHasNavigatedView(true);
    setView(next);
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const handleBack = () => {
    setHasNavigatedView(true);
    if (view === "tx-detail") {
      // Transaction details nests under whichever surface opened it.
      setView(txDetailReturnView);
      if (txDetailReturnView === "overview") {
        requestAnimationFrame(() => {
          scrollRef.current?.scrollTo({ top: savedScrollTopRef.current });
        });
      }
      return;
    }
    setView("overview");
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ top: savedScrollTopRef.current });
    });
  };

  const openSwap = () => {
    interface SwapDraft {
      sellSymbol?: string | null;
      buySymbol?: string | null;
      amount?: string;
      step?: string;
      inFlight?: unknown;
      result?: unknown;
    }
    // Merge into any existing draft so a crashed in-flight swap survives the prefill. The key
    // mirrors swap-view's own per-user `flow-swap` scoping exactly.
    const uid = getActiveUserId();
    const key = scopedUserKey(uid ?? "guest", "flow-swap");
    const prior = readFlowState<SwapDraft>(key) ?? {};
    const next: SwapDraft = { ...prior, step: "entry" };
    if (shown.balance > 0 && symbol !== "USDC") {
      next.sellSymbol = symbol;
      if (!prior.buySymbol || prior.buySymbol === symbol) next.buySymbol = "USDC";
    } else {
      next.buySymbol = symbol;
      if (!prior.sellSymbol || prior.sellSymbol === symbol) next.sellSymbol = symbol === "USDC" ? null : "USDC";
    }
    delete next.amount;
    delete next.result;
    delete next.inFlight;
    writeFlowState(key, next);
    onClose();
    if (onSwap) onSwap(shown);
    else if (isExtensionFrameContext()) {
      // A router.push inside the extension iframe navigates the frame, not the user's browser:
      // open the full page in a real tab instead.
      window.open(`${window.location.origin}/swap`, "_blank", "noopener,noreferrer");
    } else router.push("/swap");
  };

  const openBorrow = () => {
    onClose();
    if (onBorrow) onBorrow(shown);
    else if (isExtensionFrameContext()) {
      window.open(`${window.location.origin}/vaults?tab=borrow&market=${encodeURIComponent(symbol)}`, "_blank", "noopener,noreferrer");
    } else router.push(`/vaults?tab=borrow&market=${encodeURIComponent(symbol)}`);
  };

  const description = detail?.asset.description?.trim() ?? "";

  return (
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={`${shown.name} details`}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
        }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] sm:max-h-[90dvh] transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        {/* Canonical wizard header: centered title, close on the right; a Back affordance when nested. */}
        <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
          {view !== "overview" ? (
            <button
              type="button"
              onClick={handleBack}
              className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
              aria-label="Back"
            >
              <ArrowLeft className="size-4" />
            </button>
          ) : (
            <span className="size-8 shrink-0" aria-hidden="true" />
          )}
          <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center truncate px-2">
            {view === "token-info" ? "Token info" : view === "history" ? "Transaction history" : view === "tx-detail" ? "Transaction details" : shown.name}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>

        <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto thin-scrollbar">
          <motion.div
            key={view}
            initial={hasNavigatedView ? { opacity: 0, x: view === "overview" ? -18 : 18 } : false}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className={cn("px-5 sm:px-6 pt-3.5 space-y-3.5", view === "overview" ? "pb-24" : "pb-6")}
          >
          {view === "token-info" ? (
            detail ? (
              <TokenInfoDetailView detail={detail} />
            ) : detailFailed ? (
              <p className="py-3 text-center text-[13px] text-muted-foreground">Token info unavailable right now</p>
            ) : (
              <div className="space-y-2.5 py-2" aria-busy="true">
                {Array.from({ length: 6 }, (_, i) => (
                  <Skeleton key={i} className="h-3.5 rounded-full bg-muted" style={{ width: `${88 - i * 9}%` }} />
                ))}
              </div>
            )
          ) : view === "history" ? (
            <TransactionHistoryDetailView
              symbol={symbol}
              hasVaultSurface={detail?.morphoMarket != null || symbol === "USDC"}
              unitPrice={unitPrice}
              refreshTick={refreshTick}
              onSelectItem={(item) => {
                setTxDetailReturnView("history");
                setSelectedItem(item);
                setHasNavigatedView(true);
                setView("tx-detail");
                scrollRef.current?.scrollTo({ top: 0 });
              }}
            />
          ) : view === "tx-detail" ? (
            selectedItem ? (
              <TransactionDetailNestedView item={selectedItem} unitPrice={unitPrice} />
            ) : (
              <TransactionHistoryDetailView
                symbol={symbol}
                hasVaultSurface={detail?.morphoMarket != null || symbol === "USDC"}
                unitPrice={unitPrice}
                refreshTick={refreshTick}
                onSelectItem={(item) => {
                  setTxDetailReturnView("history");
                  setSelectedItem(item);
                  setView("tx-detail");
                  scrollRef.current?.scrollTo({ top: 0 });
                }}
              />
            )
          ) : (
          <>
          {/* 1. Compact editorial balance hero */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-3.5">
              <div className="relative size-11 shrink-0">
                {shown.tile ? (
                  <div className="size-full rounded-[12px] overflow-hidden bg-muted/40">
                    <Image src={shown.icon} alt={symbol} width={44} height={44} unoptimized loading="eager" decoding="async" className="size-full object-cover" />
                  </div>
                ) : (
                  <Image src={shown.icon} alt={symbol} width={44} height={44} unoptimized loading="eager" decoding="async" className="size-full rounded-full object-cover" />
                )}
                <div className="absolute -bottom-0.5 -right-0.5 size-4 rounded-full border-[1.5px] border-card bg-card overflow-hidden flex items-center justify-center">
                  <Image src={BASE_BADGE_ICON_DATA_URI} alt="Base" width={16} height={16} unoptimized loading="eager" decoding="async" className="size-full object-cover" />
                </div>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[26px] font-bold tracking-[-0.03em] text-foreground leading-none fazer-num truncate">
                    {tokenAmount.format(shown.balance)}
                  </span>
                  <span className="shrink-0 rounded-md border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[11px] font-semibold text-muted-foreground leading-none">
                    {symbol}
                  </span>
                </div>
                <span className="mt-1 block text-[13px] font-medium text-muted-foreground fazer-num leading-none">
                  {heroUsd != null ? `$${usd.format(heroUsd)}` : "-"}
                </span>
              </div>
            </div>
            {staleNote ? <span className="text-[11px] text-muted-foreground/85">{staleNote}</span> : null}
            {transferPaused ? (
              <span className="text-[12px] font-medium text-destructive">
                Transfers paused by issuer - Send is unavailable
              </span>
            ) : null}
          </div>

          {/* 2. Compact Token info card -> nested full view inside the same sheet. */}
          <TokenInfoSummaryCard
            contractAddress={detail?.asset.contractAddress ?? null}
            description={description}
            loading={detail === null && !detailFailed}
            failed={detailFailed}
            onOpenInfo={() => openNested("token-info")}
          />

          {/* 3. Compact Transaction history card -> nested paginated view inside the same sheet. */}
          <TransactionHistorySummaryCard
            items={detail?.activity ?? []}
            loading={detail === null && !detailFailed}
            failed={detailFailed}
            unitPrice={unitPrice}
            onOpenHistory={() => openNested("history")}
            onSelectItem={(item) => {
              savedScrollTopRef.current = scrollRef.current?.scrollTop ?? 0;
              setTxDetailReturnView("overview");
              setSelectedItem(item);
              setHasNavigatedView(true);
              setView("tx-detail");
              scrollRef.current?.scrollTo({ top: 0 });
            }}
          />
          </>
          )}
          </motion.div>
        </div>

        {/* Fixed bottom action dock (overview only) with home-style smoke fade vignette */}
        {view === "overview" ? (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 inset-x-0 h-28 z-10 bg-gradient-to-t from-card via-card/85 to-transparent"
            />
            <div className="pointer-events-none absolute bottom-0 inset-x-0 z-20 px-5 sm:px-6 pt-4 pb-[max(20px,env(safe-area-inset-bottom))]">
              <div className="pointer-events-auto flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={transferPaused}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onClose();
                    onSend(shown);
                  }}
                  className="flex-1 h-12 rounded-full bg-muted/90 dark:bg-muted/80 hover:bg-muted border border-border/70 text-foreground font-semibold text-[15px] inline-flex items-center justify-center gap-2 shadow-xs backdrop-blur-md active:scale-[0.98] transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed select-none"
                >
                  <Send className="size-4" strokeWidth={2.2} aria-hidden="true" />
                  Send
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    openSwap();
                  }}
                  className="flex-1 h-12 rounded-full bg-theme-btn text-white font-semibold text-[15px] inline-flex items-center justify-center gap-2 shadow-sm active:scale-[0.98] transition-all cursor-pointer select-none"
                >
                  <ArrowLeftRight className="size-4" strokeWidth={2.2} aria-hidden="true" />
                  Swap
                </button>
                <div ref={moreMenuRef} className="relative shrink-0">
                  <AnimatePresence>
                    {moreMenuOpen ? (
                      <motion.div
                        role="menu"
                        aria-label="More asset actions"
                        initial={{ opacity: 0, y: 8, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 6, scale: 0.96 }}
                        transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute bottom-14 right-0 min-w-[168px] rounded-[20px] fazer-android-solid bg-card/95 backdrop-blur-xl border border-border/80 shadow-xl p-1.5 z-30 origin-bottom-right"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            onClose();
                            onReceive(shown);
                          }}
                          className="w-full flex items-center gap-3 rounded-[14px] px-3.5 py-2.5 text-[14px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer"
                        >
                          <QrCode className="size-4.5 text-muted-foreground" strokeWidth={2} aria-hidden="true" />
                          Receive
                        </button>
                        {detail?.morphoMarket ? (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              openBorrow();
                            }}
                            className="w-full flex items-center gap-3 rounded-[14px] px-3.5 py-2.5 text-[14px] font-semibold text-foreground hover:bg-muted/70 active:scale-[0.98] transition-all cursor-pointer"
                          >
                            <ShieldCheck className="size-4.5 text-muted-foreground" strokeWidth={2} aria-hidden="true" />
                            Borrow
                          </button>
                        ) : null}
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                  <button
                    type="button"
                    aria-label="More actions"
                    aria-expanded={moreMenuOpen}
                    aria-haspopup="menu"
                    onClick={() => setMoreMenuOpen((open) => !open)}
                    className={cn(
                      "size-12 rounded-full bg-muted/90 dark:bg-muted/80 hover:bg-muted border border-border/70 text-foreground inline-flex items-center justify-center shadow-xs backdrop-blur-md active:scale-[0.96] transition-all cursor-pointer select-none",
                      moreMenuOpen && "bg-muted ring-2 ring-border",
                    )}
                  >
                    <MoreHorizontal className="size-5" strokeWidth={2.2} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          </>
        ) : null}
      </motion.div>
  );
}
