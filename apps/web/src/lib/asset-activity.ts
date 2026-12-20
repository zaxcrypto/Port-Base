import { and, desc, eq, like, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { notifications } from "@/db/schema";
import type { Payment } from "@/lib/api/contract";
import type { VaultHistoryFilter } from "@/mocks/vaults";
import { canonicalTokenizedMarketForSymbol, FALLBACK_BASE_VAULTS } from "@/lib/morpho-base";
import {
  getStoredAssetByAddress,
  getStoredAssetBySymbol,
  type TokenizedStockCatalogEntry,
} from "@/lib/tokenized-stock-catalog";
import type { VaultTransaction } from "@/features/vaults/types";

/**
 * Asset-scoped activity: the shared matching rules and DB-level scoping behind `?asset=` on
 * /api/payments and /api/vaults/history, plus the bundled activity read inside /api/asset-detail.
 * One AssetFilter resolves a user-typed symbol or contract into every identifier history rows
 * can carry (canonical symbol, bare ticker, contract, Morpho market id), so the same filter
 * works against payments, transfers, swaps and vault notifications.
 */
export interface AssetFilter {
  canonicalSymbol: string;
  symbolVariants: string[]; // uppercase variants e.g. ["NVDAC", "NVDA"] or ["USDC"]
  contractAddress: string | null; // lowercase 0x address when available, null for ETH
  bareTicker: string; // uppercase bare ticker e.g. "NVDA", "USDC", "ETH"
  morphoMarketId: string | null; // lowercase canonical Morpho marketId if one of the 8 verified markets, else null
}

export type ScopedActivityKind = "received" | "sent" | "refund" | "swap" | "vault";
export type ScopedActivityFilter = "all" | "received" | "sent" | "swap" | "vault";

export interface ScopedActivityItem {
  id: string;
  kind: ScopedActivityKind;
  label: string;
  subtitle: string | null;
  symbol: string;
  amount: string;
  sign: "+" | "-";
  date: string;
  failed: boolean;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function filterFromStored(symbol: string, bareTicker: string, contractAddress: string | null, fallbackContract: string | null): AssetFilter {
  return {
    canonicalSymbol: symbol,
    symbolVariants: Array.from(new Set([symbol.toUpperCase(), bareTicker.toUpperCase()])),
    contractAddress: contractAddress?.toLowerCase() ?? fallbackContract,
    bareTicker: bareTicker.toUpperCase(),
    morphoMarketId: canonicalTokenizedMarketForSymbol(symbol)?.marketId.toLowerCase() ?? null,
  };
}

export function resolveAssetFilter(entries: readonly TokenizedStockCatalogEntry[], rawAsset: string): AssetFilter {
  const trimmed = rawAsset.trim();
  if (ADDRESS_RE.test(trimmed)) {
    const asset = getStoredAssetByAddress(entries as TokenizedStockCatalogEntry[], trimmed);
    if (asset) {
      return filterFromStored(asset.symbol, asset.bareTicker.toUpperCase(), asset.contractAddress, trimmed.toLowerCase());
    }
    return {
      canonicalSymbol: trimmed.toLowerCase(),
      symbolVariants: [],
      contractAddress: trimmed.toLowerCase(),
      bareTicker: "",
      morphoMarketId: null,
    };
  }
  const asset = getStoredAssetBySymbol(entries as TokenizedStockCatalogEntry[], trimmed);
  if (asset) {
    return filterFromStored(asset.symbol, asset.bareTicker.toUpperCase(), asset.contractAddress, null);
  }
  const upper = trimmed.toUpperCase();
  return {
    canonicalSymbol: upper,
    symbolVariants: [upper],
    contractAddress: null,
    bareTicker: upper,
    morphoMarketId: null,
  };
}

/** A payment touches the asset when its sold token (or a swap's bought token) is a variant. */
export function matchesPaymentAsset(payment: Payment, filter: AssetFilter): boolean {
  const variants = new Set(filter.symbolVariants);
  const token = (payment.token ?? "USDC").toUpperCase();
  if (variants.has(token)) return true;
  if (payment.route === "swap" && variants.has(payment.buyToken.toUpperCase())) return true;
  return false;
}

/** Pill-filter scoping over already-scoped rows: received bundles incoming refunds with it. */
export function matchesActivityFilter(item: ScopedActivityItem, filter: ScopedActivityFilter): boolean {
  if (filter === "all") return true;
  if (filter === "received") return item.kind === "received" || item.kind === "refund";
  return item.kind === filter;
}

/** A vault row touches the asset by its USDC denomination, its canonical market id, or its name. */
export function matchesVaultTxAsset(tx: Pick<VaultTransaction, "vaultId" | "vaultName" | "asset">, filter: AssetFilter): boolean {
  if (filter.bareTicker === "USDC") return tx.asset.toUpperCase() === "USDC";
  if (filter.morphoMarketId) {
    if (tx.vaultId.toLowerCase() === filter.morphoMarketId) return true;
    const name = tx.vaultName.toUpperCase();
    return filter.symbolVariants.some((v) => name === v || name.startsWith(`${v} `));
  }
  // Unsupported primaries, secondaries and ETH have no vault surface at all.
  return false;
}

export function paymentToScopedItems(payment: Payment, filter: AssetFilter): ScopedActivityItem[] {
  const variants = new Set(filter.symbolVariants);
  const token = payment.token ?? "USDC";
  const failed = payment.status === "failed";
  const items: ScopedActivityItem[] = [];

  if (payment.route === "swap") {
    if (variants.has(token.toUpperCase())) {
      items.push({
        id: `${payment.id}:sell`,
        kind: "swap",
        label: `Swap to ${payment.buyToken}`,
        subtitle: null,
        symbol: token,
        amount: payment.amount,
        sign: "-",
        date: payment.createdAt,
        failed,
      });
    }
    if (variants.has(payment.buyToken.toUpperCase())) {
      items.push({
        id: `${payment.id}:buy`,
        kind: "swap",
        label: `Swap from ${token}`,
        subtitle: null,
        symbol: payment.buyToken,
        amount: payment.buyAmount,
        sign: "+",
        date: payment.createdAt,
        failed,
      });
    }
    return items;
  }

  if (!variants.has(token.toUpperCase())) return items;
  // A refunded escrow is money coming back to the viewer, so it renders like a receive (+),
  // never as another outgoing send.
  const isRefund = payment.route === "escrow" && payment.status === "refunded";
  const kind: ScopedActivityKind = isRefund ? "refund" : payment.direction === "received" ? "received" : "sent";
  const label = payment.direction === "received" ? "Received" : isRefund ? "Refund" : "Sent";
  const rawHandle = payment.peer?.username ?? payment.counterparty?.handle ?? null;
  const cleanHandle = rawHandle ? rawHandle.trim().replace(/^@+/, "") : "";
  const subtitle = cleanHandle
    ? `@${cleanHandle}`
    : payment.route === "wallet" && payment.to
      ? `${payment.to.slice(0, 6)}...${payment.to.slice(-4)}`
      : payment.status === "held"
        ? "Pending claim"
        : payment.status === "pending"
          ? "Pending"
          : null;
  items.push({
    id: payment.id,
    kind,
    label,
    subtitle,
    symbol: token,
    amount: payment.amount,
    sign: payment.direction === "received" || isRefund ? "+" : "-",
    date: payment.createdAt,
    failed,
  });
  return items;
}

export function vaultTxToScopedItem(tx: VaultTransaction): ScopedActivityItem {
  return {
    id: `vault:${tx.id}`,
    kind: "vault",
    label: tx.type === "borrow" ? "Borrow" : tx.type === "repay" ? "Repay" : tx.type === "deposit" ? "Supply" : tx.type === "withdraw" ? "Withdraw" : "Reward",
    subtitle: tx.vaultName || null,
    symbol: tx.asset,
    amount: String(tx.amount),
    // Money direction is always the viewer's own wallet: borrow/withdraw/claim pay USDC out
    // to them, supply/repay move USDC into the vault.
    sign: tx.type === "borrow" || tx.type === "withdraw" || tx.type === "claim" ? "+" : "-",
    date: tx.date,
    failed: tx.status === "failed",
  };
}

/* ---- Vault notification ledger (read side of emitVaultActionNotification) ---- */

const ACTIONS = ["deposit", "withdraw", "borrow", "repay", "claim"] as const;
export type VaultAction = (typeof ACTIONS)[number];

export const FILTER_ACTIONS: Record<VaultHistoryFilter, readonly VaultAction[]> = {
  all: ACTIONS,
  earn: ["deposit", "withdraw"],
  borrow: ["borrow", "repay"],
  rewards: ["claim"],
};

export function parseVaultDedupeKey(key: string): { action: VaultAction; txHash: string } | null {
  const parts = key.split(":");
  if (parts.length !== 3 || parts[0] !== "vault") return null;
  const action = parts[1] as VaultAction;
  if (!ACTIONS.includes(action)) return null;
  const txHash = parts[2] ?? "";
  if (!/^0x[0-9a-fA-F]{8,}$/.test(txHash)) return null;
  return { action, txHash };
}

export function vaultNameForAddress(address: string): string | null {
  const lower = address.trim().toLowerCase();
  const hit = FALLBACK_BASE_VAULTS.find((v) => v.id.toLowerCase() === lower);
  return hit?.name ?? null;
}

export function toVaultTransaction(row: typeof notifications.$inferSelect, action: VaultAction, txHash: string): VaultTransaction {
  const meta = (row.metadata ?? {}) as Record<string, unknown>;
  const metaVaultId = typeof meta.vaultId === "string" ? meta.vaultId : "";
  const metaVaultName = typeof meta.vaultName === "string" ? meta.vaultName : "";
  const metaAmount = typeof meta.amount === "number" && Number.isFinite(meta.amount) ? meta.amount : 0;
  return {
    id: row.id,
    type: action,
    vaultId: metaVaultId || metaVaultName || "vault",
    vaultName: metaVaultName || vaultNameForAddress(metaVaultId) || "Base USDC Vault",
    amount: metaAmount,
    asset: "USDC",
    date: row.createdAt.toISOString(),
    status: "completed",
    demoRef: txHash,
    txHash,
  };
}

export interface ScopedVaultHistoryPage {
  items: VaultTransaction[];
  page: number;
  limit: number;
  total: number;
  hasMore: boolean;
}

/**
 * The vault half of asset-scoped history. Vault actions live in the notifications ledger
 * (dedupeKey `vault:<action>:<txHash>`), so scoping means narrowing that scan by market id or
 * vault name in SQL, then applying the same in-memory matcher the mock path uses. An asset
 * with no vault surface (non-USDC and no canonical market) short-circuits before any query.
 */
export async function listScopedVaultHistory(
  database: Database,
  userId: string,
  opts: { page: number; limit: number; filter: VaultHistoryFilter; assetFilter?: AssetFilter },
): Promise<ScopedVaultHistoryPage> {
  const { page, limit, filter, assetFilter } = opts;
  if (assetFilter && assetFilter.bareTicker !== "USDC" && !assetFilter.morphoMarketId) {
    return { items: [], page, limit, total: 0, hasMore: false };
  }

  const conditions = [
    eq(notifications.userId, userId),
    eq(notifications.networkMode, "mainnet"),
    like(notifications.dedupeKey, "vault:%"),
  ];
  if (assetFilter?.morphoMarketId) {
    const variantClauses = assetFilter.symbolVariants.map(
      (v) => sql`(upper(coalesce(${notifications.metadata}->>'vaultName', '')) = ${v} or upper(coalesce(${notifications.metadata}->>'vaultName', '')) like ${v + " %"})`,
    );
    conditions.push(
      sql`(lower(${notifications.metadata}->>'vaultId') = ${assetFilter.morphoMarketId} or ${sql.join(variantClauses, sql` or `)})`,
    );
  }

  const rows = await database
    .select()
    .from(notifications)
    .where(and(...conditions))
    .orderBy(desc(notifications.createdAt))
    .limit(Math.min(500, page * limit + 1));

  const parsed = rows
    .map((row) => {
      const key = parseVaultDedupeKey(row.dedupeKey);
      return key ? { row, ...key } : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const wanted = new Set<VaultAction>(FILTER_ACTIONS[filter]);
  const matching = parsed
    .map((entry) => ({ ...entry, tx: toVaultTransaction(entry.row, entry.action, entry.txHash) }))
    .filter((entry) => wanted.has(entry.action))
    .filter((entry) => !assetFilter || matchesVaultTxAsset(entry.tx, assetFilter));

  const total = matching.length;
  const slice = matching.slice((page - 1) * limit, page * limit);
  return { items: slice.map((entry) => entry.tx), page, limit, total, hasMore: page * limit < total };
}
