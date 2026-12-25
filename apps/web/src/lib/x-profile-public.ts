import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { identities, payments, profiles, settings, wallets } from "@/db/schema";
import { registryEntryBySymbol } from "./tokenized-stock-registry";

/**
 * The public, unauthenticated X-profile payload behind the browser extension's profile widget.
 * Reads ONLY the database - never a live chain RPC. Waiting payments are public by default for
 * normal (non-private) sends, each carrying a public-safe sender card unless the sender's profile
 * is private. Per-payment Private Mode (`isPrivate = true`) rows are strictly excluded, a
 * recipient who switched off `showPublicPendingOnX` collapses to `isPrivate`. Linked wallet
 * addresses are public-by-design on X - sender verification is the point of the integration -
 * and disappear only when the profile itself is private (`isPrivate`). The `walletPublic`
 * opt-in keeps governing the surfaces where publishing is not inherent: send receipts and the
 * on-Fazer wallet view.
 * Pending escrows are matched by the numeric X account ID - never a recycled handle string -
 * and the payload never leaks sender identity beyond the card, memos, deposit IDs, internal
 * user IDs, or password-lock hints.
 */

/** Public widget never lists more than this many pending payments; one probe row proves hasMore. */
export const MAX_PUBLIC_PENDING_PAYMENTS = 10;

export interface XProfilePublicPendingItem {
  networkMode: "mainnet" | "testnet";
  symbol: string;
  name: string;
  /** Net recipient-receive amount as a human decimal string (never rounded), e.g. "250" or "1.172". */
  amount: string;
  createdAt: string | null;
  expiresAt: string | null;
  sender: {
    name: string;
    handle: string | null;
    avatar: string | null;
  };
}

export interface XProfilePublicResponse {
  networkMode: "mainnet" | "testnet";
  connected: boolean;
  addresses: { baseMainnet: string | null; arcTestnet: string | null };
  isPrivate: boolean;
  pendingCount: number;
  pendingItems: XProfilePublicPendingItem[];
  hasMore: boolean;
  /** Exact count under the cap, or "10+" once more than the cap is waiting. */
  pendingCountDisplay: string;
}

/** Lowercases, strips one leading @, and validates X's handle grammar; null when malformed. */
export function normalizeXHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().replace(/^@/, "").toLowerCase();
  return /^[a-z0-9_]{1,15}$/.test(clean) ? clean : null;
}

/** The numeric X user ID (same grammar as `ACCOUNT_ID` in platforms.ts); null when malformed. */
export function normalizeXUserId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim();
  return /^\d{1,19}$/.test(clean) ? clean : null;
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
  return registryEntryBySymbol(symbol)?.name ?? symbol.toUpperCase();
}

function tokenDisplaySymbol(symbol: string): string {
  const entry = registryEntryBySymbol(symbol);
  return entry ? entry.symbol : symbol.toUpperCase();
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

export async function getXProfilePublic(
  db: Database,
  handle: string,
  opts?: { xUserId?: string | null; networkMode?: "mainnet" | "testnet" },
): Promise<XProfilePublicResponse> {
  // Testnet and mainnet escrows live in the same table: pending reads must be strictly
  // mode-scoped so a testnet widget never surfaces mainnet payments (or vice versa).
  const mode = opts?.networkMode === "testnet" ? "testnet" : "mainnet";
  // Connected: an active linked X identity. When the caller proves a numeric X user ID we match on
  // it - immune to handle renames and recycled handles - and only fall back to the handle string
  // when no ID is known at all.
  const xUserId = opts?.xUserId ?? null;
  // One joined read answers everything a connected profile needs: the identity row itself plus the
  // owner's settings, profile privacy, and both wallets (mainnet + testnet - each wallet row fans
  // out into its own result row, so the limit headroom covers the two modes, never `.limit(1)`).
  const rawJoined = await db
    .select({
      userId: identities.userId,
      accountId: identities.accountId,
      showPublicPendingOnX: settings.showPublicPendingOnX,
      profileIsPrivate: profiles.isPrivate,
      walletMode: wallets.networkMode,
      walletChain: wallets.blockchain,
      walletAddress: wallets.address,
    })
    .from(identities)
    .leftJoin(settings, eq(settings.userId, identities.userId))
    .leftJoin(profiles, eq(profiles.userId, identities.userId))
    .leftJoin(wallets, eq(wallets.userId, identities.userId))
    .where(
      xUserId
        ? and(eq(identities.platform, "x"), isNull(identities.unlinkedAt), eq(identities.accountId, xUserId))
        : and(eq(identities.platform, "x"), isNull(identities.unlinkedAt), sql`lower(${identities.username}) = ${handle}`),
    )
    .orderBy(desc(identities.linkedAt))
    .limit(4);

  // Without a verified numeric xUserId, a recycled handle that matches multiple distinct X
  // accounts is ambiguous and must never expose an old owner's wallet as "connected" (#127).
  const distinctAccountIds = new Set(rawJoined.map((row) => row.accountId));
  const joined = !xUserId && distinctAccountIds.size > 1 ? [] : rawJoined;

  const connected = joined.length > 0;
  const targetAccountId = joined[0]?.accountId ?? xUserId;
  const walletRows = joined.filter((row) => row.walletAddress !== null);

  // Pending escrows match on the numeric recipient account ID only - a recycled handle string
  // can never expose the previous owner's payments.
  const pendingRows = await (targetAccountId
      ? db
          .select({
            tokenSymbol: payments.tokenSymbol,
            tokenDecimals: payments.tokenDecimals,
            amountUnits: payments.amountUnits,
            feeUnits: payments.feeUnits,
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
              eq(payments.recipientAccountId, targetAccountId),
              eq(payments.route, "escrow"),
              sql`${payments.status} in ('pending', 'held')`,
              eq(payments.networkMode, mode),
              eq(payments.isPrivate, false),
              // Expired escrows are the sender's to refund, never the recipient's to claim (claims.ts agrees).
              gt(payments.expiresAt, new Date()),
            ),
          )
          .orderBy(desc(payments.createdAt), desc(payments.id))
          .limit(MAX_PUBLIC_PENDING_PAYMENTS + 1)
      : Promise.resolve([]));

  const userHidesPending = connected ? joined[0]?.showPublicPendingOnX === false : false;

  const baseMainnet =
    walletRows.find((row) => row.walletMode === "mainnet" && row.walletChain === "BASE")?.walletAddress ??
    walletRows.find((row) => row.walletMode === "mainnet")?.walletAddress ??
    null;
  const arcTestnet = walletRows.find((row) => row.walletMode === "testnet")?.walletAddress ?? null;

  // Linked addresses show on X unless the profile is private: the public verification is the
  // product. `walletPublic` deliberately does not gate here - it governs receipts and Fazer-side
  // wallet views, surfaces where publishing the linkage is not inherent to using it.
  const addressesPublic = connected && joined[0]?.profileIsPrivate !== true;

  const hasMore = !userHidesPending && pendingRows.length > MAX_PUBLIC_PENDING_PAYMENTS;
  const cappedRows = userHidesPending ? [] : pendingRows.slice(0, MAX_PUBLIC_PENDING_PAYMENTS);

  const pendingItems: XProfilePublicPendingItem[] = cappedRows.map((row) => {
      const receiveUnits = row.amountUnits > row.feeUnits ? row.amountUnits - row.feeUnits : 0n;
      return {
        networkMode: mode,
        symbol: tokenDisplaySymbol(row.tokenSymbol),
        name: tokenDisplayName(row.tokenSymbol),
        amount: unitsToDecimalString(receiveUnits, row.tokenDecimals),
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
        expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : null,
        sender: publicSenderFromRow(row),
      };
    });

  return {
    networkMode: mode,
    connected,
    addresses: addressesPublic ? { baseMainnet, arcTestnet } : { baseMainnet: null, arcTestnet: null },
    isPrivate: userHidesPending,
    pendingCount: pendingItems.length,
    pendingItems,
    hasMore,
    pendingCountDisplay: hasMore ? `${MAX_PUBLIC_PENDING_PAYMENTS}+` : String(pendingItems.length),
  };
}
