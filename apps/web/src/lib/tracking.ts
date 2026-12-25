import { and, eq, isNotNull, lt } from "drizzle-orm";
import { decodeEventLog, formatUnits, type Address, type Hex } from "viem";
import type { Database } from "@/db/client";
import { payments, wallets } from "@/db/schema";
import { usdcAddressForMode } from "./chain";
import { escrowAbi, refundDelaySeconds } from "./escrow";
import { escrowOf } from "./escrows";
import { notifySafe } from "./notifications";
import { emitWalletBalanceEvent } from "./wallet-events";
import { authEnv } from "./auth";
import { claimLinkSecret } from "./env";
import { processPayment, unsubmittedPayments, type PaymentRail, type PaymentRow } from "./payments";
import { PLATFORM_INFO } from "./platforms";
import { scheduleRefundTimer } from "./qstash";
import { findDotsRecipient } from "./recipients";
import { telegramBotToken } from "./telegram";
import { notifyTelegramRecipientOfEscrow } from "./telegram-claim";
import { log } from "./log";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { invalidateXProfilePublicCacheSafe } from "./x-profile-cache";

/**
 * Following submitted payments to their final state. Circle's word alone never settles a payment: on
 * success the transaction receipt is read from the chain and the payment is marked held or completed only
 * when our escrow contract emitted an event matching it exactly (sender, recipient, token, amount, fee).
 */

export interface ChainLog {
  address: string;
  topics: Hex[];
  data: Hex;
}

export interface TrackingDeps {
  /** DotsPayEscrow's address: events from any other contract are ignored. */
  escrow: Address;
  /** The escrow before it, for deposits recorded before payments kept their escrow (lib/escrows.ts). */
  previousEscrow?: Address;
  circleTx(id: string): Promise<{ state: string; txHash?: string; errorReason?: string }>;
  receipt(hash: Hex): Promise<{ status: "success" | "reverted"; logs: ChainLog[]; blockNumber: bigint } | null>;
  blockTime(blockNumber: bigint): Promise<Date>;
}

export const CIRCLE_FAILED = new Set(["FAILED", "DENIED", "CANCELLED"]);
export const CIRCLE_DONE = new Set(["CONFIRMED", "COMPLETE"]);
const MISMATCH = "No matching on-chain event for this payment";

export const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Events decoded from DotsPayEscrow only; logs from any other contract are dropped. */
export function escrowEvents(logs: ChainLog[], escrow: Address) {
  const events = [];
  for (const log of logs) {
    if (!same(log.address, escrow)) continue;
    try {
      events.push(decodeEventLog({ abi: escrowAbi, topics: log.topics as [Hex, ...Hex[]], data: log.data }));
    } catch {
      // Not one of our events.
    }
  }
  return events;
}

async function walletAddress(db: Database, userId: string | null, networkMode?: NetworkMode): Promise<string | undefined> {
  if (!userId) return undefined;
  const [w] = await db
    .select({ address: wallets.address })
    .from(wallets)
    .where(and(eq(wallets.userId, userId), ...(networkMode ? [eq(wallets.networkMode, networkMode)] : [])));
  return w?.address;
}

export async function syncPayment(db: Database, paymentId: string, deps: TrackingDeps): Promise<void> {
  const [row] = await db.select().from(payments).where(eq(payments.id, paymentId));
  if (!row || row.status !== "pending" || !row.circleTxId) return;

  const tx = await deps.circleTx(row.circleTxId);
  if (CIRCLE_FAILED.has(tx.state)) {
    await db
      .update(payments)
      .set({ status: "failed", failureReason: `Circle ${tx.state}${tx.errorReason ? `: ${tx.errorReason}` : ""}`.slice(0, 500) })
      .where(and(eq(payments.id, row.id), eq(payments.status, "pending")));
    return;
  }
  if (!CIRCLE_DONE.has(tx.state) || !tx.txHash || !/^0x[0-9a-fA-F]{64}$/.test(tx.txHash)) return;

  const txHash = tx.txHash.toLowerCase() as Hex;
  const receipt = await deps.receipt(txHash);
  if (!receipt) return;
  if (receipt.status === "reverted") {
    await db
      .update(payments)
      .set({ status: "failed", txHash, failureReason: "Transaction reverted on-chain" })
      .where(and(eq(payments.id, row.id), eq(payments.status, "pending")));
    return;
  }

  // A deposit is tracked in the escrow it went to; a direct payment always goes through the current one.
  const escrow = row.route === "escrow" ? escrowOf(row, deps) : deps.escrow;
  const settled = await matchingSettlement(db, row, escrowEvents(receipt.logs, escrow), deps, receipt.blockNumber);
  if (!settled) {
    await db.update(payments).set({ failureReason: MISMATCH }).where(eq(payments.id, row.id));
    return;
  }
  const [updated] = await db
    .update(payments)
    .set({ ...settled, txHash, failureReason: null })
    .where(and(eq(payments.id, row.id), eq(payments.status, "pending")))
    .returning({ id: payments.id });
  if (!updated) return;

  if (row.route === "escrow" && row.recipientPlatform === "x") {
    invalidateXProfilePublicCacheSafe({
      networkMode: row.networkMode,
      handle: row.recipientHandle,
      xUserId: row.recipientAccountId,
    });
  }

  // The balance changed on-chain the moment the deposit landed: nudge live wallet streams the same
  // way direct asset sends do, so the sender's (and linked recipient's) balance refreshes at once.
  emitWalletBalanceEvent(row.senderUserId).catch(() => {});
  const platformName = PLATFORM_INFO[row.recipientPlatform].name;
  const assetDecimals = row.tokenDecimals ?? 6;
  const assetSymbol = (row.tokenSymbol ?? "USDC").toUpperCase();
  const netAsset = formatUnits(row.amountUnits - row.feeUnits, assetDecimals);
  if (row.route === "escrow") {
    await notifySafe(db, {
      userId: row.senderUserId,
      networkMode: row.networkMode,
      type: "payment",
      title: "Payment Sent",
      body: `${formatUnits(row.amountUnits, assetDecimals)} ${assetSymbol} is waiting to be claimed by @${row.recipientHandle} on ${platformName} to claim.`,
      dedupeKey: `payment:escrow-deposited:${row.id}`,
    });
    const linked = await findDotsRecipient(db, row.recipientPlatform, row.recipientAccountId).catch(() => null);
    if (linked && linked.userId !== row.senderUserId) {
      emitWalletBalanceEvent(linked.userId).catch(() => {});
      await notifySafe(db, {
        userId: linked.userId,
        networkMode: row.networkMode,
        type: "payment",
        title: "Payment Waiting",
        body: `${netAsset} ${assetSymbol} is waiting to claim on your ${platformName} account (@${row.recipientHandle}).`,
        dedupeKey: `payment:escrow-received:${row.id}`,
      });
    }
    if (settled.status === "held" && settled.expiresAt) {
      await scheduleRefundTimer({ site: authEnv().BETTER_AUTH_URL, paymentId: row.id, expiresAt: settled.expiresAt });
    }
    // The winner of the pending→held update is the only caller here, so the recipient DM goes out once.
    // It never throws: a recipient who never started the bot is just marked unreachable for the share fallback.
    if (row.recipientPlatform === "telegram") {
      try {
        await notifyTelegramRecipientOfEscrow(db, row, {
          botToken: telegramBotToken(),
          site: authEnv().BETTER_AUTH_URL,
          claimSecret: claimLinkSecret(),
        });
      } catch (error) {
        log.warn("telegram recipient DM failed", { paymentId: row.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  } else if (row.recipientUserId) {
    emitWalletBalanceEvent(row.recipientUserId).catch(() => {});
    await notifySafe(db, {
      userId: row.senderUserId,
      networkMode: row.networkMode,
      type: "payment",
      title: "Payment Sent",
      body: `Sent ${netAsset} ${assetSymbol} to @${row.recipientHandle} on ${platformName}.`,
      dedupeKey: `payment:direct-sent:${row.id}`,
      metadata: {
        category: "payment",
        actionUrl: "/activity",
        actionLabel: "View Activity",
        assetSymbol,
        status: "Completed",
      },
    });
    await notifySafe(db, {
      userId: row.recipientUserId,
      networkMode: row.networkMode,
      type: "payment",
      title: `${assetSymbol} Received`,
      body: `Received ${netAsset} ${assetSymbol} via ${platformName} (@${row.recipientHandle}).`,
      dedupeKey: `payment:direct-received:${row.id}`,
      metadata: {
        category: "payment",
        actionUrl: "/activity",
        actionLabel: "View Activity",
        assetSymbol,
        status: "Completed",
      },
    });
  }
}

async function matchingSettlement(
  db: Database,
  row: PaymentRow,
  events: ReturnType<typeof escrowEvents>,
  deps: TrackingDeps,
  blockNumber: bigint,
): Promise<Partial<PaymentRow> | null> {
  const sender = await walletAddress(db, row.senderUserId, row.networkMode);
  const net = row.amountUnits - row.feeUnits;

  if (row.route === "escrow") {
    const ev = events.find(
      (e) =>
        e.eventName === "Deposited" &&
        same(e.args.sender, sender) &&
        same(e.args.token, row.tokenAddress ?? usdcAddressForMode(row.networkMode)) &&
        e.args.amount === net &&
        e.args.fee === row.feeUnits &&
        same(e.args.recipient, row.escrowRecipientKey ?? undefined),
    );
    if (!ev || ev.eventName !== "Deposited") return null;
    // The deposit must carry the refund time this payment asked for, counted from the block it is in.
    const minedAt = await deps.blockTime(blockNumber);
    const minedAtSeconds = BigInt(Math.floor(minedAt.getTime() / 1000));
    if (row.refundDays === null || ev.args.refundAt !== minedAtSeconds + refundDelaySeconds(row.refundDays)) return null;
    return { status: "held", escrowDepositId: ev.args.depositId, expiresAt: new Date(Number(ev.args.refundAt) * 1000) };
  }

  const to = await walletAddress(db, row.recipientUserId, row.networkMode);
  const ev = events.find(
    (e) =>
      e.eventName === "Paid" &&
      same(e.args.sender, sender) &&
      same(e.args.to, to) &&
      same(e.args.token, row.tokenAddress ?? usdcAddressForMode(row.networkMode)) &&
      e.args.amount === net &&
      e.args.fee === row.feeUnits,
  );
  return ev ? { status: "completed" } : null;
}

/** Pending payments older than this are reported as stuck, so none stays pending unnoticed. */
export const STUCK_AFTER_MS = 10 * 60 * 1000;

export interface WorkerReport {
  submitted: number;
  synced: number;
  stuck: string[];
}

/**
 * One pass of the payment worker, run by the cron route and nudged by Circle webhooks: submit what was
 * recorded but never reached Circle, sync what Circle has, and report what has been pending too long.
 */
export async function runPaymentWorker(db: Database, p: { rail: PaymentRail; tracking: TrackingDeps; now?: Date; networkMode?: NetworkMode }): Promise<WorkerReport> {
  const now = p.now ?? new Date();
  const mode = p.networkMode ? parseNetworkMode(p.networkMode) : null;
  const toSubmit = await unsubmittedPayments(db, now, p.networkMode);
  for (const { id } of toSubmit) await processPayment(db, id, p.rail, now);

  const toSync = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.status, "pending"), isNotNull(payments.circleTxId), ...(mode ? [eq(payments.networkMode, mode)] : []))).limit(50);
  for (const { id } of toSync) {
    try {
      await syncPayment(db, id, p.tracking);
    } catch (error) {
      log.error("payment sync failed", { paymentId: id, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const stuck = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.status, "pending"), lt(payments.createdAt, new Date(now.getTime() - STUCK_AFTER_MS)), ...(mode ? [eq(payments.networkMode, mode)] : []))).limit(50);

  return { submitted: toSubmit.length, synced: toSync.length, stuck: stuck.map((s) => s.id) };
}
