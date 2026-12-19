import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { decodeEventLog, formatUnits, type Address, type Hex } from "viem";
import type { Database } from "@/db/client";
import { escrowEvents, indexerCursors, payments, wallets } from "@/db/schema";
import { usdcAddressForMode } from "./chain";
import { escrowAbi } from "./escrow";
import { inCurrentEscrow, type Escrows } from "./escrows";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { notifySafe } from "./notifications";
import { PLATFORM_INFO } from "./platforms";
import { scheduleRefundTimer } from "./qstash";
import { findDotsRecipient } from "./recipients";
import { notifySenderRefunded } from "./telegram-claim";
import { same, type ChainLog } from "./tracking";
import { invalidateXProfilePublicCacheSafe } from "./x-profile-cache";

/**
 * The escrow indexer is the safety net under every other path. It stores each DotsPayEscrow event, then
 * repairs payments from them (the chain is the source of truth), and reconciliation alerts on money the
 * database does not account for.
 */

export type IndexedLog = ChainLog & { txHash: Hex; logIndex: number; blockNumber: bigint };

export interface EscrowChain {
  latestBlock(): Promise<bigint>;
  /** DotsPayEscrow's logs in [from, to]; callers keep ranges small for the rate-limited Arc RPC. */
  logs(from: bigint, to: bigint): Promise<IndexedLog[]>;
  /** The escrow's USDC balance, in base units. */
  escrowBalance(): Promise<bigint>;
  /** The escrow's balance of any asset (zero address = native ETH); defaults to escrowBalance for USDC. */
  escrowAssetBalance?(token: Address): Promise<bigint>;
  /** The multi-asset escrow's heldTotal(token); null/absent means the contract predates it. */
  heldTotal?(token: Address): Promise<bigint | null>;
}

/** Each escrow has its own cursor scoped by network mode, so identical CREATE2 addresses never collide. */
const cursorName = (escrow: Address, networkMode: NetworkMode) =>
  `escrow:${networkMode}:${escrow.toLowerCase()}`;

export interface IndexOptions extends Escrows {
  networkMode: NetworkMode;
  /** The escrow to index (the current one). */
  escrow: Address;
  /** The escrow's deployment block: where a fresh index starts. */
  startBlock: bigint;
  maxRange?: bigint;
  maxRangesPerPass?: number;
  /** Public site URL for the refund timer's QStash callback; unset means timers stay unarmed. */
  site?: string;
}

type Decoded = ReturnType<typeof decodeEventLog<typeof escrowAbi>> & { log: IndexedLog };

function decode(logs: IndexedLog[], escrow: Address): Decoded[] {
  const out: Decoded[] = [];
  for (const log of logs) {
    if (!same(log.address, escrow)) continue;
    try {
      out.push({ ...decodeEventLog({ abi: escrowAbi, topics: log.topics as [Hex, ...Hex[]], data: log.data }), log });
    } catch {
      // Not one of our events.
    }
  }
  return out;
}

const stringify = (args: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : String(v)]));

/** Read new escrow events up to the chain head (bounded per pass), store them and apply repairs. */
export async function indexEscrow(db: Database, chain: EscrowChain, opts: IndexOptions): Promise<{ indexed: number; toBlock: bigint | null }> {
  const mode = parseNetworkMode(opts.networkMode);
  const maxRange = opts.maxRange ?? 500n;
  const latest = await chain.latestBlock();
  const CURSOR = cursorName(opts.escrow, mode);
  const [cursor] = await db.select().from(indexerCursors).where(eq(indexerCursors.name, CURSOR));
  let from = cursor ? cursor.block + 1n : opts.startBlock;
  let indexed = 0;
  let toBlock: bigint | null = null;

  // Bounded per cron pass so a degraded provider never pins the worker: the cursor saves after every
  // range, so an error only costs the rest of this pass, which resumes next run.
  for (let i = 0; i < (opts.maxRangesPerPass ?? 8) && from <= latest; i++) {
    const to = from + maxRange - 1n < latest ? from + maxRange - 1n : latest;
    const events = decode(await chain.logs(from, to), opts.escrow);

    for (const e of events) {
      await db
        .insert(escrowEvents)
        .values({
          networkMode: parseNetworkMode(opts.networkMode),
          txHash: e.log.txHash.toLowerCase(),
          logIndex: e.log.logIndex,
          blockNumber: e.log.blockNumber,
          event: e.eventName,
          escrowAddress: opts.escrow.toLowerCase(),
          depositId: "depositId" in e.args ? e.args.depositId : null,
          args: stringify(e.args as Record<string, unknown>),
        })
        .onConflictDoNothing();
      await repair(db, e, opts);
    }
    indexed += events.length;

    await db
      .insert(indexerCursors)
      .values({ name: CURSOR, block: to })
      .onConflictDoUpdate({ target: indexerCursors.name, set: { block: to } });
    toBlock = to;
    from = to + 1n;
  }
  return { indexed, toBlock };
}

/**
 * Bring a payment in line with an on-chain event from the indexed escrow. Each repair only moves a payment
 * forward, and only touches payments whose deposit is in that escrow: deposit IDs restart in every escrow.
 */
async function repair(db: Database, e: Decoded, escrows: IndexOptions) {
  const here = inCurrentEscrow(escrows);
  const mode = parseNetworkMode(escrows.networkMode);
  const txHash = e.log.txHash.toLowerCase();
  if (e.eventName === "Deposited") {
    // The recipient key is unique per payment (fresh salt), so it identifies the payment exactly.
    const [row] = await db
      .select({ payment: payments, sender: wallets.address })
      .from(payments)
      .innerJoin(wallets, and(eq(wallets.userId, payments.senderUserId), eq(wallets.networkMode, parseNetworkMode(escrows.networkMode))))
      .where(and(eq(payments.networkMode, parseNetworkMode(escrows.networkMode)), eq(payments.route, "escrow"), here, eq(payments.escrowRecipientKey, e.args.recipient.toLowerCase())));
    if (!row || !["pending", "failed"].includes(row.payment.status)) return;
    const p = row.payment;
    if (!same(row.sender, e.args.sender) || e.args.amount !== p.amountUnits - p.feeUnits || e.args.fee !== p.feeUnits) return;
    const [held] = await db
      .update(payments)
      .set({
        status: "held",
        escrowDepositId: e.args.depositId,
        expiresAt: new Date(Number(e.args.refundAt) * 1000),
        txHash: p.txHash ?? txHash,
        failureReason: null,
      })
      .where(and(eq(payments.id, p.id), inArray(payments.status, ["pending", "failed"])))
      .returning({ id: payments.id });
    if (held) {
      const platformName = PLATFORM_INFO[p.recipientPlatform].name;
      await notifySafe(db, {
        userId: p.senderUserId,
        networkMode: p.networkMode,
        type: "payment",
        title: "Payment Sent",
        body: `${formatUnits(p.amountUnits, p.tokenDecimals ?? 6)} ${(p.tokenSymbol ?? "USDC").toUpperCase()} is waiting to be claimed by @${p.recipientHandle} on ${platformName} to claim.`,
        dedupeKey: `payment:escrow-deposited:${p.id}`,
      });
      const linked = await findDotsRecipient(db, p.recipientPlatform, p.recipientAccountId).catch(() => null);
      if (linked && linked.userId !== p.senderUserId) {
        await notifySafe(db, {
          userId: linked.userId,
          networkMode: p.networkMode,
          type: "payment",
          title: "Payment Waiting",
          body: `${formatUnits(p.amountUnits - p.feeUnits, p.tokenDecimals ?? 6)} ${(p.tokenSymbol ?? "USDC").toUpperCase()} is waiting to claim on your ${platformName} account (@${p.recipientHandle}).`,
          dedupeKey: `payment:escrow-received:${p.id}`,
        });
      }
      if (escrows.site) {
        await scheduleRefundTimer({ site: escrows.site, paymentId: p.id, expiresAt: new Date(Number(e.args.refundAt) * 1000) });
      }
    }
  } else if (e.eventName === "Claimed") {
    const [claimed] = await db
      .update(payments)
      .set({ status: "claimed", claimedTo: e.args.to.toLowerCase(), claimTxHash: txHash, claimSignature: null, claimDeadline: null })
      .where(and(here, eq(payments.networkMode, mode), eq(payments.escrowDepositId, e.args.depositId), eq(payments.status, "held")))
      .returning();
    if (claimed) {
      await notifySafe(db, {
        userId: claimed.senderUserId,
        networkMode: claimed.networkMode,
        type: "payment",
        title: "Payment Claimed",
        body: `@${claimed.recipientHandle} claimed ${formatUnits(claimed.amountUnits - claimed.feeUnits, claimed.tokenDecimals ?? 6)} ${(claimed.tokenSymbol ?? "USDC").toUpperCase()} on ${PLATFORM_INFO[claimed.recipientPlatform].name}.`,
        dedupeKey: `payment:claimed:${claimed.id}`,
      });
      if (claimed.recipientPlatform === "x") {
        invalidateXProfilePublicCacheSafe({
          networkMode: claimed.networkMode,
          handle: claimed.recipientHandle,
          xUserId: claimed.recipientAccountId,
        });
      }
    }
  } else if (e.eventName === "Refunded") {
    const [refunded] = await db
      .update(payments)
      .set({ status: "refunded", refundTxHash: txHash })
      .where(and(here, eq(payments.networkMode, mode), eq(payments.escrowDepositId, e.args.depositId), eq(payments.status, "held")))
      .returning();
    if (refunded) {
      await notifySenderRefunded(db, refunded);
    }
  }
}

/** How long a deposit may go unmatched (a payment still syncing) before it counts as an orphan. */
export const ORPHAN_GRACE_MS = 30 * 60 * 1000;

export interface Reconciliation {
  /** Deposits on-chain that no payment accounts for. */
  orphanDeposits: bigint[];
  /** The USDC check, kept exactly as before: the escrow must hold at least what held USDC payments total, and at most that plus pending ones. */
  balance: { ok: boolean; onChain: bigint; held: bigint; pending: bigint };
  /** One check per asset the escrow holds (USDC included). `heldTotal` is the contract's own accounting on the multi-asset escrow, null on the legacy one. `error` is set when the token could not be read on-chain at all. */
  assets: Array<{ token: Address; ok: boolean; onChain: bigint; heldTotal: bigint | null; held: bigint; pending: bigint; error?: string }>;
}

/** Checks the current escrow against the payments whose deposits are in it, asset by asset. */
export async function reconcileEscrow(db: Database, chain: EscrowChain, escrows: Escrows & { networkMode: NetworkMode }, now: Date = new Date()): Promise<Reconciliation> {
  const mode = parseNetworkMode(escrows.networkMode);
  const here = inCurrentEscrow(escrows);
  const current = escrows.escrow.toLowerCase();
  const legacyIsCurrent = !escrows.previousEscrow || escrows.previousEscrow.toLowerCase() === current;
  const fromHere = legacyIsCurrent
    ? or(eq(escrowEvents.escrowAddress, current), isNull(escrowEvents.escrowAddress))
    : eq(escrowEvents.escrowAddress, current);
  const orphans = await db
    .select({ depositId: escrowEvents.depositId })
    .from(escrowEvents)
    .leftJoin(payments, and(eq(payments.networkMode, mode), eq(payments.escrowDepositId, escrowEvents.depositId), here))
    .where(
      and(eq(escrowEvents.networkMode, mode), eq(escrowEvents.event, "Deposited"), fromHere, isNull(payments.id), lt(escrowEvents.indexedAt, new Date(now.getTime() - ORPHAN_GRACE_MS))),
    );

  // Held/pending totals grouped by the token each payment escrows, so every asset's
  // on-chain balance (and the V2 contract's own heldTotal) is checked on its own.
  const sums = await db
    .select({
      token: payments.tokenAddress,
      symbol: payments.tokenSymbol,
      held: sql<string>`coalesce(sum(${payments.amountUnits}) filter (where ${payments.status} = 'held'), 0)::text`,
      pending: sql<string>`coalesce(sum(${payments.amountUnits}) filter (where ${payments.status} = 'pending'), 0)::text`,
    })
    .from(payments)
    .where(and(eq(payments.networkMode, mode), eq(payments.route, "escrow"), here))
    .groupBy(payments.tokenAddress, payments.tokenSymbol);

  const usdc = usdcAddressForMode(mode).toLowerCase() as Address;
  const tokens = new Map<Address, { held: bigint; pending: bigint }>();
  for (const s of sums) {
    // USDC is identified by symbol so the bucket holds whichever USDC address the mode uses;
    // every other asset groups by its contract (zero address = native ETH).
    const token = ((s.symbol ?? "USDC").toUpperCase() === "USDC" ? usdc : (s.token ?? usdc)).toLowerCase() as Address;
    const cur = tokens.get(token) ?? { held: 0n, pending: 0n };
    tokens.set(token, { held: cur.held + BigInt(s.held), pending: cur.pending + BigInt(s.pending) });
  }
  if (!tokens.has(usdc)) tokens.set(usdc, { held: 0n, pending: 0n });

  const assets: Reconciliation["assets"] = [];
  for (const [token, t] of tokens) {
    let onChain: bigint;
    let heldTotal: bigint | null;
    try {
      onChain = chain.escrowAssetBalance
        ? await chain.escrowAssetBalance(token)
        : token === usdc
          ? await chain.escrowBalance()
          : 0n;
      heldTotal = chain.heldTotal ? await chain.heldTotal(token) : null;
    } catch (error) {
      // A token contract that does not exist on this chain reverts its balanceOf. One unreadable
      // asset must not blind the whole sweep: the asset reports broken here while every other
      // asset, USDC included, still reconciles and alerts. Zero-stake rows stay quiet in alerts
      // but the failure stays visible in the pass report.
      assets.push({
        token,
        ok: false,
        onChain: 0n,
        heldTotal: null,
        held: t.held,
        pending: t.pending,
        error: error instanceof Error ? error.message.slice(0, 300) : String(error),
      });
      continue;
    }
    const withinBounds = onChain >= t.held && onChain <= t.held + t.pending;
    // Where the contract keeps per-asset accounting it must agree with the held rows exactly.
    const ok = withinBounds && (heldTotal === null || heldTotal === t.held);
    assets.push({ token, ok, onChain, heldTotal, held: t.held, pending: t.pending });
  }
  const usdcAsset = assets.find((a) => a.token === usdc)!;
  const balance = { ok: usdcAsset.ok, onChain: usdcAsset.onChain, held: usdcAsset.held, pending: usdcAsset.pending };

  return { orphanDeposits: orphans.map((o) => o.depositId!), balance, assets };
}
