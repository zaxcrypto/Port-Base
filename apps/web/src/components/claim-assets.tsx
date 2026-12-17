"use client";

import { tokenizedStockIcon } from "@/lib/tokenized-stock-icons";
import { cn } from "@/lib/utils";

export const LINKED_CLAIMS_CHANGED_EVENT = "fazer:linked-claims-changed";

const MAX_CLAIM_DECIMALS = 8;

/** Sums decimal strings exactly in 8-decimal integer units, then trims to at least 2 decimals. */
function sumDecimalStrings(values: string[]): string {
  const scale = 10n ** BigInt(MAX_CLAIM_DECIMALS);
  let total = 0n;
  for (const raw of values) {
    const m = /^(\d+)(?:\.(\d+))?$/.exec(raw.replace(/,/g, "").trim());
    if (!m) continue;
    const frac = (m[2] ?? "").slice(0, MAX_CLAIM_DECIMALS).padEnd(MAX_CLAIM_DECIMALS, "0");
    total += BigInt(m[1]) * scale + BigInt(frac);
  }
  const whole = (total / scale).toString();
  let frac = (total % scale).toString().padStart(MAX_CLAIM_DECIMALS, "0").replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  return `${whole}.${frac}`;
}

/** Groups claimable items by normalized token, preserving first-seen order, with summed totals. */
export function groupClaimsByToken<T extends { token?: string; receive: string }>(items: T[]) {
  const groups: { token: string; totalAmount: string; items: T[] }[] = [];
  for (const item of items) {
    const token = (item.token ?? "USDC").toUpperCase();
    let g = groups.find((x) => x.token === token);
    if (!g) {
      g = { token, totalAmount: "0.00", items: [] };
      groups.push(g);
    }
    g.items.push(item);
  }
  for (const g of groups) g.totalAmount = sumDecimalStrings(g.items.map((i) => i.receive));
  return groups;
}

/**
 * The circular logo for a claimable asset: USDC, ETH or a Coinbase Tokenized Stock.
 * Unknown symbols return null - callers render the neutral ticker circle, never
 * the USDC logo, so an unrecognised asset can never be mislabelled.
 */
export function claimAssetIcon(token?: string): string | null {
  const t = (token ?? "USDC").toUpperCase();
  if (t === "USDC") return "/brand/usdc-token.svg";
  if (t === "ETH") return "/tokens/eth.svg";
  // Full-catalog resolution: every positive-supply B20 stock has a locally stored icon, and
  // unknown symbols still fall through to null so callers render the neutral monogram.
  return tokenizedStockIcon(t);
}

/** Compact relative past time: `45m ago`, `2h ago`, `1d ago`. */
export function formatClaimRelativeTime(iso: string): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const mins = Math.max(0, Math.round((Date.now() - then) / 60_000));
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** Compact relative future time: `in 22h`, `in 2d`. */
export function formatClaimExpiry(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const mins = Math.max(0, Math.round((at - Date.now()) / 60_000));
  if (mins < 60) return `in ${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}

/**
 * Up to 3 overlapping circular asset logos, with a compact `+` count pill whenever
 * more than 3 tokens are waiting. Zero long ticker strings, zero clutter.
 */
export function AssetLogoStack({ tokens, size = 7 }: { tokens: string[]; size?: number }) {
  const dim = size === 6 ? "size-6" : size === 8 ? "size-8" : "size-7";
  if (tokens.length === 0) {
    return (
      <span className={cn(dim, "rounded-full bg-muted border border-border/80 text-xs font-bold text-muted-foreground flex items-center justify-center")}>
        0
      </span>
    );
  }
  const shown = tokens.slice(0, 3);
  const extra = tokens.length - shown.length;
  return (
    <span className="flex items-center -space-x-2">
      {shown.map((token, i) => {
        const icon = claimAssetIcon(token);
        return icon ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={`${token}-${i}`}
            src={icon}
            alt={token}
            width={28}
            height={28}
            className={cn(dim, "rounded-full ring-2 ring-background object-cover select-none shrink-0")}
          />
        ) : (
          <span
            key={`${token}-${i}`}
            className={cn(dim, "rounded-full bg-muted border border-border/60 text-[10px] font-bold text-foreground flex items-center justify-center ring-2 ring-background shrink-0")}
          >
            {token.slice(0, 4)}
          </span>
        );
      })}
      {extra > 0 && (
        <span className={cn(dim, "rounded-full bg-muted border border-border/60 text-[10px] font-bold text-foreground flex items-center justify-center ring-2 ring-background shrink-0")}>
          +{extra}
        </span>
      )}
    </span>
  );
}
