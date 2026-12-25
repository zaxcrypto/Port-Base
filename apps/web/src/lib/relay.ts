import { and, asc, eq, gt, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import { formatUnits, type Address, type Hex } from "viem";
import type { Database } from "@/db/client";
import { payments, wallets } from "@/db/schema";
import { formatUsdc } from "./chain";
import { escrowOf, type Escrows } from "./escrows";
import { deterministicUuid } from "./ids";
import { notifySafe } from "./notifications";
import type { PaymentRow } from "./payments";
import { PLATFORM_INFO } from "./platforms";
import { CIRCLE_DONE, CIRCLE_FAILED, escrowEvents, same, type TrackingDeps } from "./tracking";
import { authEnv } from "./auth";
import { telegramBotToken } from "./telegram";
import { clearTelegramDmClaimButtons, notifySenderRefunded, notifyTelegramClaimParties } from "./telegram-claim";
import { invalidateXProfilePublicCacheSafe } from "./x-profile-cache";
import { log } from "./log";
import { parseNetworkMode, type NetworkMode } from "./network-mode";

/**
 * The relayer submits signed claims and due refunds from a Fazer-owned Circle wallet, so recipients never
 * pay gas. Each submission takes a short lease and uses an idempotency key derived from the payment (and
 * the claim's deadline, or the refund attempt), so nothing is submitted twice. A claim or refund is only
 * recorded as done when the escrow emitted the matching event on-chain. Each goes to the escrow its
 * deposit is in, which after a redeploy can be the previous one.
 */

export interface RelayRail {
  claim(p: { escrow: Address; depositId: bigint; recipient: Hex; to: Address; deadline: bigint; signature: Hex; idempotencyKey: string }): Promise<string>;
  refund(p: { escrow: Address; depositId: bigint; idempotencyKey: string }): Promise<string>;
}

const LEASE_MS = 3 * 60 * 1000;
/** Do not start submitting a claim with less than this left before its signature expires. */
const CLAIM_SUBMIT_BUFFER_MS = 60 * 1000;
/** Refund a minute after expiry, so the transaction never reaches the chain before refunds open. */
const REFUND_MARGIN_MS = 60 * 1000;
/** Pending relayer txs without an on-chain receipt after this window are cleared for retry. */
export const RELAY_STALE_TX_MS = 15 * 60 * 1000;

export function isStalePendingRelay(updatedAt: Date | null | undefined, now: Date): boolean {
  if (!updatedAt) return false;
  return now.getTime() - updatedAt.getTime() >= RELAY_STALE_TX_MS;
}

const leaseFree = (now: Date) => or(isNull(payments.processingUntil), lt(payments.processingUntil, now));

async function lease(db: Database, id: string, now: Date, ready: ReturnType<typeof and>): Promise<PaymentRow | null> {
  const [row] = await db
    .update(payments)
    .set({ processingUntil: new Date(now.getTime() + LEASE_MS) })
    .where(and(eq(payments.id, id), ready, leaseFree(now)))
    .returning();
  return row ?? null;
}

const claimReady = (now: Date) =>
  and(
    eq(payments.status, "held"),
    isNotNull(payments.claimSignature),
    isNull(payments.claimCircleTxId),
    gt(payments.claimDeadline, new Date(now.getTime() + CLAIM_SUBMIT_BUFFER_MS)),
  );

const clearClaim = {
  claimSignature: null,
  claimDeadline: null,
  claimedTo: null,
  claimCircleTxId: null,
  claimChain: null,
  claimExternalAddress: null,
};

export async function submitClaims(db: Database, rail: RelayRail, escrows: Escrows, now: Date = new Date(), inputMode?: NetworkMode): Promise<number> {
  const mode = inputMode ? parseNetworkMode(inputMode) : null;
  // A claim nobody submitted in time is dropped, so the owner can ask for a new one.
  await db
    .update(payments)
    .set(clearClaim)
    .where(and(eq(payments.status, "held"), isNull(payments.claimCircleTxId), lte(payments.claimDeadline, now)));

  const candidates = await db.select({ id: payments.id }).from(payments).where(and(claimReady(now), leaseFree(now), ...(mode ? [eq(payments.networkMode, mode)] : []))).limit(50);

  let submitted = 0;
  for (const { id } of candidates) if (await submitClaim(db, rail, id, escrows, now)) submitted++;
  return submitted;
}

/** Submit one payment's claim if it is ready and nobody else holds it. Returns whether it was sent. */
export async function submitClaim(db: Database, rail: RelayRail, id: string, escrows: Escrows, now: Date = new Date()): Promise<boolean> {
  const row = await lease(db, id, now, claimReady(now));
  if (!row) return false;
  const deadline = BigInt(Math.floor(row.claimDeadline!.getTime() / 1000));
  try {
    const claimCircleTxId = await rail.claim({
      escrow: escrowOf(row, escrows),
      depositId: row.escrowDepositId!,
      recipient: row.escrowRecipientKey as Hex,
      to: row.claimedTo as Address,
      deadline,
      signature: row.claimSignature as Hex,
      idempotencyKey: deterministicUuid(`dots-pay:claim:v1:${row.id}:${deadline}`),
    });
    await db.update(payments).set({ claimCircleTxId, processingUntil: null, updatedAt: now }).where(eq(payments.id, row.id));
    return true;
  } catch (error) {
    await db.update(payments).set({ processingUntil: null, failureReason: message(error) }).where(eq(payments.id, row.id));
    return false;
  }
}

export async function submitRefunds(
  db: Database,
  rail: RelayRail,
  escrows: Escrows,
  now: Date = new Date(),
  opts?: { paymentId?: string; networkMode?: NetworkMode },
): Promise<number> {
  const ready = and(
    eq(payments.status, "held"),
    isNull(payments.refundCircleTxId),
    isNull(payments.claimCircleTxId),
    lte(payments.expiresAt, new Date(now.getTime() - REFUND_MARGIN_MS)),
    ...(opts?.paymentId ? [eq(payments.id, opts.paymentId)] : []),
    ...(opts?.networkMode ? [eq(payments.networkMode, parseNetworkMode(opts.networkMode))] : []),
  );
  const candidates = await db.select({ id: payments.id }).from(payments).where(and(ready, leaseFree(now))).limit(50);

  let submitted = 0;
  for (const { id } of candidates) {
    const row = await lease(db, id, now, ready);
    if (!row) continue;
    try {
      const refundCircleTxId = await rail.refund({
        escrow: escrowOf(row, escrows),
        depositId: row.escrowDepositId!,
        idempotencyKey: deterministicUuid(`dots-pay:refund:v1:${row.id}:${row.refundAttempts}`),
      });
      await db
        .update(payments)
        .set({ refundCircleTxId, processingUntil: null, updatedAt: now })
        .where(eq(payments.id, row.id));
      submitted++;
    } catch (error) {
      await db.update(payments).set({ processingUntil: null, failureReason: message(error) }).where(eq(payments.id, row.id));
    }
  }
  return submitted;
}

const message = (error: unknown) => (error instanceof Error ? error.message.slice(0, 500) : "Unknown error");

/** Follow relayed claims and refunds to their on-chain result. */
export async function syncRelays(
  db: Database,
  deps: TrackingDeps,
  mode: NetworkMode,
  opts?: { paymentId?: string; limit?: number; now?: Date },
): Promise<number> {
  const now = opts?.now ?? new Date();
  const limit = Math.max(1, Math.min(opts?.limit ?? 25, 100));
  const rows = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.status, "held"),
        or(isNotNull(payments.claimCircleTxId), isNotNull(payments.refundCircleTxId)),
        eq(payments.networkMode, parseNetworkMode(mode)),
        ...(opts?.paymentId ? [eq(payments.id, opts.paymentId)] : []),
      ),
    )
    .orderBy(asc(payments.updatedAt))
    .limit(limit);

  for (const row of rows) {
    try {
      if (row.claimCircleTxId) await syncClaim(db, row, deps, now);
      else if (row.refundCircleTxId) await syncRefund(db, row, deps, now);
    } catch (error) {
      log.error("relay sync failed", { paymentId: row.id, error: message(error) });
    }
  }
  return rows.length;
}

/** The receipt for a relayed transaction once Circle is done with it: "failed", "pending", or its logs. */
async function relayOutcome(txId: string, deps: TrackingDeps, escrow: Address) {
  const tx = await deps.circleTx(txId);
  if (CIRCLE_FAILED.has(tx.state)) return { kind: "failed" as const, reason: `Circle ${tx.state}${tx.errorReason ? `: ${tx.errorReason}` : ""}` };
  if (!CIRCLE_DONE.has(tx.state) || !tx.txHash || !/^0x[0-9a-fA-F]{64}$/.test(tx.txHash)) return { kind: "pending" as const };
  const txHash = tx.txHash.toLowerCase() as Hex;
  const receipt = await deps.receipt(txHash);
  if (!receipt) return { kind: "pending" as const };
  if (receipt.status === "reverted") return { kind: "failed" as const, reason: "Transaction reverted on-chain" };
  return { kind: "mined" as const, txHash, events: escrowEvents(receipt.logs, escrow) };
}

async function syncClaim(db: Database, row: PaymentRow, deps: TrackingDeps, now: Date) {
  const outcome = await relayOutcome(row.claimCircleTxId!, deps, escrowOf(row, deps));
  if (outcome.kind === "pending") {
    const expiredDeadline = Boolean(row.claimDeadline && now.getTime() > row.claimDeadline.getTime());
    if (expiredDeadline || isStalePendingRelay(row.updatedAt, now)) {
      await db
        .update(payments)
        .set({
          ...clearClaim,
          failureReason: "Relayer claim transaction timed out without on-chain receipt",
          updatedAt: now,
        })
        .where(and(eq(payments.id, row.id), eq(payments.status, "held")));
    }
    return;
  }
  if (outcome.kind === "failed") {
    await db.update(payments).set({ ...clearClaim, failureReason: outcome.reason }).where(and(eq(payments.id, row.id), eq(payments.status, "held")));
    return;
  }
  const ok = outcome.events.some((e) => e.eventName === "Claimed" && e.args.depositId === row.escrowDepositId && same(e.args.to, row.claimedTo ?? undefined));
  if (!ok) {
    await db.update(payments).set({ failureReason: "No matching on-chain Claimed event" }).where(eq(payments.id, row.id));
    return;
  }
  const [claimed] = await db
    .update(payments)
    .set({ status: "claimed", claimTxHash: outcome.txHash, failureReason: null })
    .where(and(eq(payments.id, row.id), eq(payments.status, "held")))
    .returning({ id: payments.id });
  if (claimed) {
    await notifySafe(db, {
      userId: row.senderUserId,
      networkMode: row.networkMode,
      type: "payment",
      title: "Payment Claimed",
      body: `@${row.recipientHandle} claimed ${formatUnits(row.amountUnits - row.feeUnits, row.tokenDecimals ?? 6)} ${(row.tokenSymbol ?? "USDC").toUpperCase()} on ${PLATFORM_INFO[row.recipientPlatform].name}.`,
      dedupeKey: `payment:claimed:${row.id}`,
      metadata: {
        category: "payment",
        actionUrl: "/activity",
        actionLabel: "View Activity",
        amountUsdc: formatUnits(row.amountUnits - row.feeUnits, row.tokenDecimals ?? 6),
        assetSymbol: (row.tokenSymbol ?? "USDC").toUpperCase(),
        status: "Completed",
      },
    });
    if (row.recipientPlatform === "x") {
      invalidateXProfilePublicCacheSafe({
        networkMode: row.networkMode,
        handle: row.recipientHandle,
        xUserId: row.recipientAccountId,
      });
    }
    // Receipt DMs to both Telegram parties; each is skipped silently when that party never started the bot.
    if (row.recipientPlatform === "telegram") {
      try {
        await notifyTelegramClaimParties(
          db,
          { ...row, status: "claimed" as const, claimTxHash: outcome.txHash, failureReason: null },
          { botToken: telegramBotToken(), site: authEnv().BETTER_AUTH_URL },
        );
        await clearTelegramDmClaimButtons(db, row, { botToken: telegramBotToken() });
      } catch (error) {
        log.warn("telegram claim receipt DMs failed", { paymentId: row.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
}

async function syncRefund(db: Database, row: PaymentRow, deps: TrackingDeps, now: Date) {
  const outcome = await relayOutcome(row.refundCircleTxId!, deps, escrowOf(row, deps));
  if (outcome.kind === "pending") {
    if (isStalePendingRelay(row.updatedAt, now)) {
      await db
        .update(payments)
        .set({
          refundCircleTxId: null,
          refundAttempts: row.refundAttempts + 1,
          failureReason: "Relayer refund transaction timed out without on-chain receipt",
          updatedAt: now,
        })
        .where(and(eq(payments.id, row.id), eq(payments.status, "held")));
    }
    return;
  }
  if (outcome.kind === "failed") {
    await db
      .update(payments)
      .set({ refundCircleTxId: null, refundAttempts: row.refundAttempts + 1, failureReason: outcome.reason })
      .where(and(eq(payments.id, row.id), eq(payments.status, "held")));
    return;
  }
  const [sender] = await db
    .select({ address: wallets.address })
    .from(wallets)
    .where(and(eq(wallets.userId, row.senderUserId), eq(wallets.networkMode, row.networkMode)));
  const ok = outcome.events.some((e) => e.eventName === "Refunded" && e.args.depositId === row.escrowDepositId && same(e.args.sender, sender?.address));
  if (!ok) {
    await db.update(payments).set({ failureReason: "No matching on-chain Refunded event" }).where(eq(payments.id, row.id));
    return;
  }
  const [refunded] = await db
    .update(payments)
    .set({ status: "refunded", refundTxHash: outcome.txHash, failureReason: null })
    .where(and(eq(payments.id, row.id), eq(payments.status, "held")))
    .returning({ id: payments.id });
  if (refunded) {
    await notifySenderRefunded(db, row);
    // The claim window is over: strip the recipient's DM buttons so nobody taps a dead Claim.
    if (row.recipientPlatform === "telegram") {
      try {
        await clearTelegramDmClaimButtons(db, row, { botToken: telegramBotToken() });
      } catch (error) {
        log.warn("telegram refund button strip failed", { paymentId: row.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
}

export interface RelayReport {
  claimsSubmitted: number;
  refundsSubmitted: number;
  synced: number;
}

/** One relayer pass, run by the payment cron: submit claims, submit due refunds, follow both. */
export async function runRelayWorker(db: Database, p: { rail: RelayRail; tracking: TrackingDeps; now?: Date; networkMode: NetworkMode }): Promise<RelayReport> {
  const now = p.now ?? new Date();
  const claimsSubmitted = await submitClaims(db, p.rail, p.tracking, now, p.networkMode);
  const refundsSubmitted = await submitRefunds(db, p.rail, p.tracking, now, { networkMode: p.networkMode });
  const synced = await syncRelays(db, p.tracking, p.networkMode, { now });
  return { claimsSubmitted, refundsSubmitted, synced };
}
