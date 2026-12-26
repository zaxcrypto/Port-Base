import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { formatUnits, parseAbiItem, type Address, type Hex } from "viem";
import type { Database } from "@/db/client";
import { escrowEvents, identities, payments, profiles } from "@/db/schema";
import { chainForMode, commaDecimal, formatUsdcCommas, publicClientForMode } from "./chain";
import { getEscrowEnvironmentConfig } from "./env";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { claimLinkSecret } from "./env";
import { claimToken, escrowAbi } from "./escrow";
import { escrowOf, type Escrows } from "./escrows";
import { log } from "./log";
import { notifySafe } from "./notifications";
import { PLATFORM_INFO, type Platform } from "./platforms";
import { notifySenderRefunded } from "./telegram-claim";
import { invalidateXProfilePublicCacheSafe } from "./x-profile-cache";

// Must match contracts/src/FazerMultiEscrow.sol & DotsPayEscrow.sol (2-arg events; see escrow.ts).
export const CLAIMED_EVENT = parseAbiItem("event Claimed(uint256 indexed depositId, address indexed to)");
export const REFUNDED_EVENT = parseAbiItem("event Refunded(uint256 indexed depositId, address indexed sender)");
const SETTLEMENT_LOG_LOOKBACK_BLOCKS = 50_000n;

async function lookupSettlementTxHash(
  db: Database,
  client: ReturnType<typeof publicClientForMode>,
  mode: NetworkMode,
  escrowAddress: Address,
  depositId: bigint,
  kind: "claimed" | "refunded",
): Promise<Hex | null> {
  const eventName = kind === "refunded" ? "Refunded" : "Claimed";
  try {
    const [indexed] = await db
      .select({ txHash: escrowEvents.txHash })
      .from(escrowEvents)
      .where(
        and(
          eq(escrowEvents.networkMode, mode),
          eq(escrowEvents.depositId, depositId),
          eq(escrowEvents.event, eventName),
        ),
      )
      .orderBy(desc(escrowEvents.blockNumber))
      .limit(1);
    if (indexed?.txHash && /^0x[0-9a-fA-F]{64}$/.test(indexed.txHash)) {
      return indexed.txHash.toLowerCase() as Hex;
    }
  } catch {
    // Fall through to bounded RPC log lookup.
  }
  if (typeof client.getLogs !== "function") return null;
  try {
    const latest = typeof client.getBlockNumber === "function" ? await client.getBlockNumber().catch(() => null) : null;
    const fromBlock = latest != null && latest > SETTLEMENT_LOG_LOOKBACK_BLOCKS ? latest - SETTLEMENT_LOG_LOOKBACK_BLOCKS : 0n;
    const logs = await client.getLogs({
      address: escrowAddress,
      event: kind === "refunded" ? REFUNDED_EVENT : CLAIMED_EVENT,
      args: { depositId },
      fromBlock,
      toBlock: "latest",
    });
    const hash = logs.at(-1)?.transactionHash;
    return typeof hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(hash) ? (hash.toLowerCase() as Hex) : null;
  } catch {
    return null;
  }
}
const ONCHAIN_HELD = 1;
const ONCHAIN_CLAIMED = 2;
const ONCHAIN_REFUNDED = 3;

/** Same 60s grace the relayer and the existing reclaim route keep after `refundAt`. */
const REFUND_MARGIN_MS = 60_000;

/**
 * Refunded history window: rows live in the shared `payments` ledger (used by
 * /activity and on-chain reconciliation), so nothing is ever deleted - the UI
 * only ever exposes the newest 100 refunded rows per sender.
 */
export const REFUNDED_HISTORY_CAP = 100;

/** Safety bound on the per-user held-row scan (all of them are RPC-verified). */
const HELD_SCAN_LIMIT = 500;

export const REFUNDS_DEFAULT_LIMIT = 10;
export const REFUNDS_MAX_LIMIT = 20;

const rowSelection = {
  id: payments.id,
  senderUserId: payments.senderUserId,
  route: payments.route,
  status: payments.status,
  amountUnits: payments.amountUnits,
  tokenSymbol: payments.tokenSymbol,
  tokenDecimals: payments.tokenDecimals,
  feeUnits: payments.feeUnits,
  recipientPlatform: payments.recipientPlatform,
  recipientAccountId: payments.recipientAccountId,
  recipientHandle: payments.recipientHandle,
  escrowAddress: payments.escrowAddress,
  escrowDepositId: payments.escrowDepositId,
  claimCode: payments.claimCode,
  expiresAt: payments.expiresAt,
  txHash: payments.txHash,
  refundTxHash: payments.refundTxHash,
  refundCircleTxId: payments.refundCircleTxId,
  networkMode: payments.networkMode,
  createdAt: payments.createdAt,
  updatedAt: payments.updatedAt,
};

export type SenderRefundRow = Pick<typeof payments.$inferSelect, keyof typeof rowSelection>;

/** What one escrow row looks like to the refunds UI after on-chain verification. */
export interface RefundItem {
  id: string;
  /** Asset symbol; USDC unless a multi-asset payment. */
  token: string;
  /** Net amount the sender gets back, in display units ("6,090.5"). */
  amount: string;
  /** Same amount as integer base units (string), for client-side totals. */
  units: string;
  /** Base-unit decimals for `units` (USDC 6, B20 stocks 8, ETH 18). */
  decimals: number;
  recipientPlatform: Platform;
  recipientHandle: string;
  /** Fazer username when the recipient's account is linked to a Fazer profile. */
  fazerUsername: string | null;
  sentAt: string;
  expiresAt: string | null;
  /** On-chain unlock time for pending rows (UTC seconds → ISO). */
  chainId: number;
  escrowAddress: string | null;
  depositId: string | null;
  /** Wallet the refund lands on: the deposit's on-chain sender (Fazer wallet). */
  senderAddress: string | null;
  depositTxHash: string | null;
  refundTxHash: string | null;
  refundedAt: string | null;
  claimCode: string | null;
  claimUrl: string | null;
}

export type RefundBucket = "ready" | "waiting" | "refunded";
export interface RefundPageItem extends RefundItem {
  bucket: RefundBucket;
}

export type RefundsStatus = "auto" | "all" | RefundBucket;
export type AppliedRefundsStatus = Exclude<RefundsStatus, "auto">;

export interface RefundsSummary {
  /** Display-formatted USDC totals - always the true unfiltered wallet state. */
  readyTotalUsdc: string;
  readyCount: number;
  waitingTotalUsdc: string;
  waitingCount: number;
  /** Newest-100 windowed count (soft cap; ledger rows are never deleted). */
  refundedCount: number;
  allCount: number;
}

export interface RefundsPage {
  items: RefundPageItem[];
  /** Every ready item (unfiltered) - powers the Claim All confirmation flow. */
  readyItems: RefundItem[];
  summary: RefundsSummary;
  pagination: { hasMore: boolean; nextOffset: number };
  appliedStatus: AppliedRefundsStatus;
}

export interface LoadRefundsOpts {
  escrows?: Escrows;
  status?: RefundsStatus;
  /** Case-insensitive match on handle, account id, claim code, or deposit id. */
  q?: string;
  platforms?: Platform[];
  limit?: number;
  offset?: number;
  networkMode?: NetworkMode;
}

interface OnchainDeposit {
  status: number;
  refundAt: bigint;
  sender: string;
}

/**
 * Reads `getDeposit` for every held row in one multicall so the list never trusts a
 * stale `held` status. Rows the chain reports Claimed or Refunded are self-healed in
 * the DB immediately (tx hashes/backfill details still come from the indexer pass).
 * Verification always runs on the full held set - never filtered - so healing stays
 * correct no matter which page/filter the UI asked for.
 */
async function verifyHeldDeposits(
  db: Database,
  rows: SenderRefundRow[],
  escrows: Escrows,
  mode: NetworkMode,
): Promise<Map<string, OnchainDeposit | null>> {
  const held = rows.filter((r) => r.status === "held" && r.escrowDepositId != null);
  const result = new Map<string, OnchainDeposit | null>();
  if (held.length === 0) return result;

  try {
    const client = publicClientForMode(mode);
    const calls = held.map((r) => ({
      address: escrowOf(r, escrows),
      abi: escrowAbi,
      functionName: "getDeposit" as const,
      args: [r.escrowDepositId!],
    }));
    const outcomes = await client.multicall({ contracts: calls, allowFailure: true });
    const heal: Promise<unknown>[] = [];
    outcomes.forEach((outcome, i) => {
      const row = held[i];
      if (outcome.status !== "success" || outcome.result == null) {
        result.set(row.id, null);
        return;
      }
      const d = outcome.result as { sender: Address; status: number; refundAt: bigint };
      result.set(row.id, { status: Number(d.status), refundAt: d.refundAt, sender: d.sender });
      const next: "refunded" | "claimed" | null =
        d.status === ONCHAIN_REFUNDED ? "refunded" : d.status === ONCHAIN_CLAIMED ? "claimed" : null;
      if (next) {
        row.status = next as SenderRefundRow["status"];
        const targetStatus = next;
        heal.push(
          (async () => {
            const txHash =
              row.escrowDepositId != null
                ? await lookupSettlementTxHash(db, client, mode, escrowOf(row, escrows), row.escrowDepositId, targetStatus)
                : null;
            const updatePatch =
              txHash !== null
                ? targetStatus === "refunded"
                  ? { status: "refunded" as const, refundTxHash: txHash }
                  : { status: "claimed" as const, claimTxHash: txHash }
                : { status: targetStatus };
            await db
              .update(payments)
              .set(updatePatch)
              .where(and(eq(payments.id, row.id), eq(payments.status, "held")));
            if (row.recipientPlatform === "x") {
              invalidateXProfilePublicCacheSafe({
                networkMode: row.networkMode,
                handle: row.recipientHandle,
                xUserId: row.recipientAccountId,
              });
            }
            if (next === "refunded") {
              await notifySenderRefunded(db, row).catch(() => {});
            } else {
              const net = formatAssetCommas(row.amountUnits - row.feeUnits, row.tokenDecimals ?? 6);
              const symbol = (row.tokenSymbol ?? "USDC").toUpperCase();
              const handle = row.recipientHandle.replace(/^@/, "");
              await notifySafe(db, {
                userId: row.senderUserId,
                networkMode: row.networkMode,
                type: "payment",
                title: "Payment Claimed",
                body: `@${handle} claimed ${net} ${symbol} on ${PLATFORM_INFO[row.recipientPlatform].name}.`,
                dedupeKey: `payment:claimed:${row.id}`,
              });
            }
          })(),
        );
      }
    });
    if (heal.length) await Promise.all(heal);
  } catch (err) {
    // RPC trouble must never break the read: fall back to DB-only classification below.
    log.error("refunds on-chain verification failed", {
      userId: rows[0]?.senderUserId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return result;
}

/** Fazer usernames for recipients whose platform account is linked to a Fazer profile. */
async function fazerUsernames(db: Database, rows: SenderRefundRow[]): Promise<Map<string, string>> {
  const pairs = rows.map((r) => ({ platform: r.recipientPlatform, accountId: r.recipientAccountId }));
  if (!pairs.length) return new Map();
  const found = await db
    .select({
      platform: identities.platform,
      accountId: identities.accountId,
      username: profiles.username,
    })
    .from(identities)
    .innerJoin(profiles, eq(profiles.userId, identities.userId))
    .where(or(...pairs.map((p) => and(eq(identities.platform, p.platform), eq(identities.accountId, p.accountId)))));
  const map = new Map<string, string>();
  for (const f of found) map.set(`${f.platform}:${f.accountId}`, f.username);
  return map;
}

function claimLinkConfig(): { site: string; claimSecret: string } | null {
  try {
    const site = process.env.BETTER_AUTH_URL?.trim();
    if (!site) return null;
    return { site, claimSecret: claimLinkSecret() };
  } catch {
    return null;
  }
}

function toItem(
  row: SenderRefundRow,
  onchain: OnchainDeposit | null | undefined,
  usernames: Map<string, string>,
  linkCfg: { site: string; claimSecret: string } | null,
  mode: NetworkMode,
): RefundItem {
  const claimUrl =
    row.status === "held" && linkCfg
      ? new URL(`/claim/${claimToken(row.id, linkCfg.claimSecret)}`, linkCfg.site).toString()
      : null;
  return {
    id: row.id,
    token: (row.tokenSymbol ?? "USDC").toUpperCase(),
    amount: formatAssetCommas(row.amountUnits - row.feeUnits, row.tokenDecimals ?? 6),
    units: (row.amountUnits - row.feeUnits).toString(),
    decimals: row.tokenDecimals ?? 6,
    recipientPlatform: row.recipientPlatform,
    recipientHandle: row.recipientHandle.replace(/^@/, ""),
    fazerUsername: usernames.get(`${row.recipientPlatform}:${row.recipientAccountId}`) ?? null,
    sentAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    chainId: chainForMode(mode).id,
    escrowAddress: row.escrowAddress,
    depositId: row.escrowDepositId?.toString() ?? null,
    senderAddress: onchain?.sender ?? null,
    depositTxHash: row.txHash,
    refundTxHash: row.refundTxHash,
    refundedAt: row.status === "refunded" ? row.updatedAt.toISOString() : null,
    claimCode: row.claimCode ?? null,
    claimUrl,
  };
}

/** In-memory q/platform matcher for held rows (few per user, verified en-masse). */
function rowMatches(row: SenderRefundRow, q: string | null, platforms: Set<Platform> | null): boolean {
  if (platforms && !platforms.has(row.recipientPlatform)) return false;
  if (!q) return true;
  return [
    row.recipientHandle,
    row.recipientAccountId,
    row.claimCode ?? "",
    row.escrowDepositId?.toString() ?? "",
  ].some((v) => v.toLowerCase().includes(q));
}

/** Net amount with the row's own decimals, comma-formatted (USDC stays byte-identical). */
const formatAssetCommas = (units: bigint, decimals: number) =>
  decimals === 6 ? formatUsdcCommas(units) : commaDecimal(formatUnits(units, decimals));

// The summary totals are USDC-only by definition: mixing 8/18-decimal base units into a "USDC"
// total would misreport money, so non-USDC refunds count toward the item lists, not the totals.
const sumUsdcUnits = (items: RefundItem[]) =>
  items.reduce((acc, i) => ((i.token ?? "USDC") === "USDC" ? acc + BigInt(i.units) : acc), 0n);

/**
 * Loads the sender's escrow refunds, verifies every `held` row against the chain in one
 * multicall, self-heals settled rows, then serves a filtered 10-by-10 page:
 * - ready:    held on-chain and `now >= refundAt + 60s`
 * - waiting:  still held on-chain (or deposit not indexed yet) and inside the claim window
 * - refunded: settled back to the sender, capped at the newest REFUNDED_HISTORY_CAP rows
 *
 * The summary always reports the true unfiltered state (money totals + counts), while
 * `items` carries just the requested page - `q`/`platforms`/`offset` scope the page only.
 */
export async function loadRefunds(
  db: Database,
  userId: string,
  opts: LoadRefundsOpts = {},
): Promise<RefundsPage> {
  const mode = parseNetworkMode(opts.networkMode);
  const env = opts.escrows ? null : getEscrowEnvironmentConfig(mode);
  const escrows = opts.escrows ?? {
    escrow: env!.address as Address,
    previousEscrow: env!.previousAddress as Address | undefined,
  };
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? REFUNDS_DEFAULT_LIMIT) || REFUNDS_DEFAULT_LIMIT), REFUNDS_MAX_LIMIT);
  const offset = Math.max(0, Math.floor(opts.offset ?? 0) || 0);
  const q = opts.q?.trim().toLowerCase() || null;
  const platformSet = opts.platforms?.length ? new Set(opts.platforms) : null;

  // 1. Every held row - unfiltered, so the on-chain self-heal always sees the truth.
  const heldRows = await db
    .select(rowSelection)
    .from(payments)
    .where(and(eq(payments.senderUserId, userId), eq(payments.networkMode, mode), eq(payments.route, "escrow"), eq(payments.status, "held")))
    .orderBy(desc(payments.createdAt))
    .limit(HELD_SCAN_LIMIT);

  // 2. One multicall verifies them all; stale rows are healed before we read refunded.
  const onchain = await verifyHeldDeposits(db, heldRows, escrows, mode);

  // 3. Refunded history: filtered, windowed to the newest 100 (soft cap - the shared
  //    payments ledger is never mutated by this read path). The count is unconditional.
  const refundedConds = [
    eq(payments.senderUserId, userId),
    eq(payments.networkMode, mode),
    eq(payments.route, "escrow"),
    eq(payments.status, "refunded"),
  ];
  if (platformSet) refundedConds.push(inArray(payments.recipientPlatform, [...platformSet]));
  if (q) {
    const like = `%${q}%`;
    refundedConds.push(
      or(
        ilike(payments.recipientHandle, like),
        ilike(payments.recipientAccountId, like),
        ilike(payments.claimCode, like),
        sql`${payments.escrowDepositId}::text ilike ${like}`,
      )!,
    );
  }
  const [refundedRows, [{ count: refundedDbCount }]] = await Promise.all([
    db
      .select(rowSelection)
      .from(payments)
      .where(and(...refundedConds))
      .orderBy(desc(payments.updatedAt))
      .limit(REFUNDED_HISTORY_CAP),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(payments)
      .where(and(eq(payments.senderUserId, userId), eq(payments.networkMode, mode), eq(payments.route, "escrow"), eq(payments.status, "refunded"))),
  ]);

  const usernames = await fazerUsernames(db, [...heldRows, ...refundedRows]);
  const linkCfg = claimLinkConfig();
  const now = Date.now();

  // 4. Bucket held rows: only a chain-verified Held deposit whose refund window
  //    opened counts as ready - everything else waits (RPC trouble never shows a
  //    stale row as claimable). Healed-to-claimed rows drop out entirely.
  const readyPairs: Array<{ row: SenderRefundRow; item: RefundItem }> = [];
  const waitingPairs: Array<{ row: SenderRefundRow; item: RefundItem }> = [];
  for (const row of heldRows) {
    if (row.status !== "held") continue; // healed to claimed/refunded above
    const d = onchain.get(row.id);
    const item = toItem(row, d, usernames, linkCfg, mode);
    const open = d != null && d.status === ONCHAIN_HELD && Number(d.refundAt) * 1000 + REFUND_MARGIN_MS <= now;
    (open ? readyPairs : waitingPairs).push({ row, item });
  }

  const ready = readyPairs.map((p) => p.item);
  const waiting = waitingPairs.map((p) => p.item);
  const refunded = refundedRows.map((row) => toItem(row, null, usernames, linkCfg, mode));
  const refundedCount = Math.min(refundedDbCount, REFUNDED_HISTORY_CAP);

  const summary: RefundsSummary = {
    readyTotalUsdc: formatUsdcCommas(sumUsdcUnits(ready)),
    readyCount: ready.length,
    waitingTotalUsdc: formatUsdcCommas(sumUsdcUnits(waiting)),
    waitingCount: waiting.length,
    refundedCount,
    allCount: ready.length + waiting.length + refundedCount,
  };

  const appliedStatus: AppliedRefundsStatus =
    opts.status && opts.status !== "auto" ? opts.status : ready.length > 0 ? "ready" : "all";

  // 5. Merge in display order - ready → waiting → refunded (matches the UI sections).
  const merged: RefundPageItem[] = [];
  if (appliedStatus === "all" || appliedStatus === "ready") {
    for (const { row, item } of readyPairs) {
      if (rowMatches(row, q, platformSet)) merged.push({ ...item, bucket: "ready" });
    }
  }
  if (appliedStatus === "all" || appliedStatus === "waiting") {
    for (const { row, item } of waitingPairs) {
      if (rowMatches(row, q, platformSet)) merged.push({ ...item, bucket: "waiting" });
    }
  }
  if (appliedStatus === "all" || appliedStatus === "refunded") {
    // refundedRows already carry the SQL-level q/platforms filters.
    for (const item of refunded) merged.push({ ...item, bucket: "refunded" });
  }

  const items = merged.slice(offset, offset + limit);
  return {
    items,
    readyItems: ready,
    summary,
    pagination: { hasMore: offset + items.length < merged.length, nextOffset: offset + items.length },
    appliedStatus,
  };
}
