import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { identities, payments, settings, wallets } from "@/db/schema";
import { tokenizedStockSeed } from "./tokenized-stocks";

/**
 * The public, unauthenticated X-profile payload behind the browser extension's profile widget.
 * Reads ONLY the database - never a live chain RPC - and never leaks sender identity, memos,
 * deposit IDs, internal user IDs, or password hints. Per-payment `isPrivate` rows are always
 * excluded, and a recipient who switched off `showPublicPendingOnX` collapses to `isPrivate`.
 */

export interface XProfilePublicPendingItem {
  symbol: string;
  name: string;
  /** Human decimal amount (never rounded, trailing zeros trimmed), e.g. "250" or "1.172". */
  amount: string;
  isPasswordLocked: boolean;
}

export interface XProfilePublicResponse {
  connected: boolean;
  addresses: { baseMainnet: string | null; arcTestnet: string | null };
  isPrivate: boolean;
  pendingCount: number;
  pendingItems: XProfilePublicPendingItem[];
}

/** Lowercases, strips one leading @, and validates X's handle grammar; null when malformed. */
export function normalizeXHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().replace(/^@/, "").toLowerCase();
  return /^[a-z0-9_]{1,15}$/.test(clean) ? clean : null;
}

/** Base units to a human decimal string with zero rounding: 117200000n, 8 -> "1.172". */
export function unitsToDecimalString(units: bigint, decimals: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(decimals + 1, "0");
  const intPart = digits.slice(0, digits.length - decimals) || "0";
  const fracPart = decimals > 0 ? digits.slice(digits.length - decimals).replace(/0+$/, "") : "";
  return `${negative ? "-" : ""}${intPart}${fracPart ? `.${fracPart}` : ""}`;
}

function tokenDisplayName(symbol: string): string {
  if (symbol.toUpperCase() === "USDC") return "USDC";
  return tokenizedStockSeed(symbol)?.name ?? symbol.toUpperCase();
}

function tokenDisplaySymbol(symbol: string): string {
  const seed = tokenizedStockSeed(symbol);
  return seed ? seed.apiSymbol : symbol.toUpperCase();
}

export async function getXProfilePublic(db: Database, handle: string): Promise<XProfilePublicResponse> {
  // Connected: an active linked X identity whose handle matches (handles are case-insensitive).
  const [identity] = await db
    .select({ userId: identities.userId })
    .from(identities)
    .where(
      and(
        eq(identities.platform, "x"),
        isNull(identities.unlinkedAt),
        sql`lower(${identities.username}) = ${handle}`,
      ),
    )
    .limit(1);

  const connected = Boolean(identity);

  const [walletRows, settingRows, pendingRows] = await Promise.all([
    connected
      ? db
          .select({ networkMode: wallets.networkMode, blockchain: wallets.blockchain, address: wallets.address })
          .from(wallets)
          .where(eq(wallets.userId, identity!.userId))
      : Promise.resolve([]),
    connected
      ? db
          .select({ showPublicPendingOnX: settings.showPublicPendingOnX })
          .from(settings)
          .where(eq(settings.userId, identity!.userId))
          .limit(1)
      : Promise.resolve([]),
    db
      .select({
        tokenSymbol: payments.tokenSymbol,
        tokenDecimals: payments.tokenDecimals,
        amountUnits: payments.amountUnits,
        claimPasswordHash: payments.claimPasswordHash,
      })
      .from(payments)
      .where(
        and(
          eq(payments.recipientPlatform, "x"),
          sql`lower(${payments.recipientHandle}) = ${handle}`,
          eq(payments.route, "escrow"),
          sql`${payments.status} in ('pending', 'held')`,
          eq(payments.isPrivate, false),
          // Expired escrows are the sender's to refund, never the recipient's to claim (claims.ts agrees).
          gt(payments.expiresAt, new Date()),
        ),
      )
      .limit(50),
  ]);

  const userHidesPending = connected ? settingRows[0]?.showPublicPendingOnX === false : false;

  const baseMainnet =
    walletRows.find((row) => row.networkMode === "mainnet" && row.blockchain === "BASE")?.address ??
    walletRows.find((row) => row.networkMode === "mainnet")?.address ??
    null;
  const arcTestnet = walletRows.find((row) => row.networkMode === "testnet")?.address ?? null;

  const pendingItems: XProfilePublicPendingItem[] = userHidesPending
    ? []
    : pendingRows.map((row) => ({
        symbol: tokenDisplaySymbol(row.tokenSymbol),
        name: tokenDisplayName(row.tokenSymbol),
        amount: unitsToDecimalString(row.amountUnits, row.tokenDecimals),
        isPasswordLocked: typeof row.claimPasswordHash === "string" && row.claimPasswordHash.length > 0,
      }));

  return {
    connected,
    addresses: connected ? { baseMainnet, arcTestnet } : { baseMainnet: null, arcTestnet: null },
    isPrivate: userHidesPending,
    pendingCount: userHidesPending ? 0 : pendingItems.length,
    pendingItems,
  };
}
