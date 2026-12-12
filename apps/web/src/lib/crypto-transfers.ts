import { and, eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { cryptoTransfers, type SendFeeMode } from "@/db/schema";
import { log } from "./log";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import type { OutboundSpendResult } from "./outbound-spend";

/**
 * Records for sends to a plain wallet address (/api/send/crypto). The row is written before the chain
 * transfer is attempted, deduped on (user_id, idempotency_key), so a retried request can never reserve
 * spend or move money twice.
 */

export type CryptoTransferRow = typeof cryptoTransfers.$inferSelect;

export async function findCryptoTransfer(
  db: Database,
  userId: string,
  idempotencyKey: string,
  inputMode?: NetworkMode,
): Promise<CryptoTransferRow | null> {
  const mode = parseNetworkMode(inputMode);
  const [row] = await db
    .select()
    .from(cryptoTransfers)
    .where(and(eq(cryptoTransfers.userId, userId), eq(cryptoTransfers.networkMode, mode), eq(cryptoTransfers.idempotencyKey, idempotencyKey)))
    .limit(1);
  return row ?? null;
}

export interface InsertPendingCryptoTransferInput {
  userId: string;
  idempotencyKey: string;
  chain: string;
  fromAddress: string;
  toAddress: string;
  amountUnits: bigint;
  recipientUnits?: bigint;
  walletDebitUnits?: bigint;
  feeUnits?: bigint;
  gasFeeUnits?: bigint;
  platformFeeUnits?: bigint;
  feeMode?: SendFeeMode;
  /** Transferred asset; absent means USDC (6 decimals). */
  tokenSymbol?: string;
  tokenDecimals?: number;
  networkMode?: NetworkMode;
}

/** Inserts the pending record; "duplicate" when (user_id, idempotency_key) is already taken. */
export async function insertPendingCryptoTransfer(
  db: Database,
  p: InsertPendingCryptoTransferInput,
): Promise<CryptoTransferRow | "duplicate"> {
  const rows = await db
    .insert(cryptoTransfers)
    .values({
      userId: p.userId,
      networkMode: parseNetworkMode(p.networkMode),
      idempotencyKey: p.idempotencyKey,
      chain: p.chain,
      fromAddress: p.fromAddress,
      toAddress: p.toAddress,
      amountUnits: p.amountUnits,
      ...(p.recipientUnits !== undefined ? { recipientUnits: p.recipientUnits } : {}),
      ...(p.walletDebitUnits !== undefined ? { walletDebitUnits: p.walletDebitUnits } : {}),
      feeUnits: p.feeUnits ?? 0n,
      gasFeeUnits: p.gasFeeUnits ?? 0n,
      platformFeeUnits: p.platformFeeUnits ?? 0n,
      feeMode: p.feeMode ?? "sponsored",
      ...(p.tokenSymbol !== undefined ? { tokenSymbol: p.tokenSymbol } : {}),
      ...(p.tokenDecimals !== undefined ? { tokenDecimals: p.tokenDecimals } : {}),
    })
    .onConflictDoNothing({ target: [cryptoTransfers.userId, cryptoTransfers.networkMode, cryptoTransfers.idempotencyKey] })
    .returning();
  return rows[0] ?? "duplicate";
}

export async function markCryptoTransferCompleted(
  db: Database,
  id: string,
  txHash: string,
  sponsoredGasCents?: number,
): Promise<void> {
  await db
    .update(cryptoTransfers)
    .set({
      status: "completed",
      txHash,
      ...(sponsoredGasCents !== undefined ? { sponsoredGasCents } : {}),
    })
    .where(eq(cryptoTransfers.id, id));
}

/** Records the failure reason, trimmed so no stack or secret can grow the row unbounded. */
export async function markCryptoTransferFailed(db: Database, id: string, message: string): Promise<void> {
  await db
    .update(cryptoTransfers)
    .set({ status: "failed", errorMessage: message.slice(0, 200) })
    .where(eq(cryptoTransfers.id, id));
}

export type CryptoSendOutcome =
  /** Fresh send completed; txHash is the chain transaction. */
  | { kind: "sent"; txHash: string }
  /** A retry of an already-completed send: same txHash, nothing moved again. */
  | { kind: "replay"; txHash: string }
  /** A row for this key is mid-flight, the caller answers 409. */
  | { kind: "pending" }
  /** A row for this key already failed, the caller answers 409, user starts a new one. */
  | { kind: "failed" }
  /** The spend check/approval refused; the caller maps `spend` to its error response. */
  | { kind: "denied"; spend: OutboundSpendResult & { ok: false } };

/**
 * The safe order for a wallet send: dedupe on (user, key) first, then reserve spend, then write the
 * pending row, then move the money. The reservation is released when anything after it fails before
 * broadcast, and the row records the outcome either way.
 */
export async function runCryptoSend(
  db: Database,
  p: InsertPendingCryptoTransferInput,
  deps: {
    reserve(): Promise<OutboundSpendResult>;
    release(dayUtc: string): Promise<void>;
    send(): Promise<string | { txHash: string; sponsoredGasCents?: number }>;
  },
): Promise<CryptoSendOutcome> {
  const existing = await findCryptoTransfer(db, p.userId, p.idempotencyKey, p.networkMode);
  if (existing?.status === "completed" && existing.txHash) {
    return { kind: "replay", txHash: existing.txHash };
  }
  if (existing?.status === "pending") return { kind: "pending" };
  if (existing?.status === "failed") return { kind: "failed" };

  const spend = await deps.reserve();
  if (!spend.ok) return { kind: "denied", spend };

  // No money may move without a record: if the pending row can't be written, release and stop.
  let inserted: CryptoTransferRow;
  try {
    const row = await insertPendingCryptoTransfer(db, p);
    if (row === "duplicate") {
      if (spend.reserved) await deps.release(spend.dayUtc).catch(() => {});
      return { kind: "pending" };
    }
    inserted = row;
  } catch (err) {
    if (spend.reserved) await deps.release(spend.dayUtc).catch(() => {});
    throw err;
  }

  let txHash: string;
  let sponsoredGasCents: number | undefined;
  try {
    const sent = await deps.send();
    if (typeof sent === "string") {
      txHash = sent;
    } else {
      txHash = sent.txHash;
      sponsoredGasCents = sent.sponsoredGasCents;
    }
  } catch (err) {
    if (spend.reserved) await deps.release(spend.dayUtc).catch(() => {});
    await markCryptoTransferFailed(db, inserted.id, err instanceof Error ? err.message : String(err)).catch(
      () => {},
    );
    throw err;
  }

  // The money has moved: never release the reservation or report failure from here. If the row can't
  // be marked completed it stays pending (a retry with this key answers 409, never a second send).
  await markCryptoTransferCompleted(db, inserted.id, txHash, sponsoredGasCents).catch((err: unknown) => {
    log.error("crypto send recorded as pending after a successful transfer", {
      transferId: inserted.id,
      error: err instanceof Error ? err.message : String(err),
    });
  });
  return { kind: "sent", txHash };
}
