import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { identities, payments, profiles, settings, wallets } from "@/db/schema";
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
  createdAt: string | null;
  expiresAt: string | null;
  sender: {
    name: string;
    handle: string | null;
    avatar: string | null;
  };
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

/** Only Fazer preset orb avatars ever leave the API - the extension draws them as inline SVG, zero remote fetches. */
const SAFE_AVATAR_PATH = /^\/ai-avatars\/[a-z0-9-]+\.svg$/i;

interface SenderRow {
  senderDisplayName: string | null;
  senderUsername: string | null;
  senderAvatarUrl: string | null;
  senderIsPrivate: boolean | null;
}

/** Public-safe sender card: a private profile or missing display name collapses to "Fazer user". */
export function publicSenderFromRow(row: SenderRow): XProfilePublicPendingItem["sender"] {
  if (row.senderIsPrivate === true || !row.senderDisplayName) {
    return { name: "Fazer user", handle: null, avatar: null };
  }
  return {
    name: row.senderDisplayName.trim() || "Fazer user",
    handle: row.senderUsername ? row.senderUsername.trim().replace(/^@/, "") || null : null,
    avatar: row.senderAvatarUrl && SAFE_AVATAR_PATH.test(row.senderAvatarUrl) ? row.senderAvatarUrl : null,
  };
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
        createdAt: payments.createdAt,
        expiresAt: payments.expiresAt,
        senderDisplayName: profiles.displayName,
        senderUsername: profiles.username,
        senderAvatarUrl: profiles.avatarUrl,
        senderIsPrivate: profiles.isPrivate,
      })
      .from(payments)
      .leftJoin(profiles, eq(profiles.userId, payments.senderUserId))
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
      .orderBy(desc(payments.createdAt))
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
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
        expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : null,
        sender: publicSenderFromRow(row),
      }));

  return {
    connected,
    addresses: connected ? { baseMainnet, arcTestnet } : { baseMainnet: null, arcTestnet: null },
    isPrivate: userHidesPending,
    pendingCount: userHidesPending ? 0 : pendingItems.length,
    pendingItems,
  };
}
