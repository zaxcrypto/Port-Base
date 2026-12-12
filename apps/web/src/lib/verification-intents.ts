import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { parseAssetUnits } from "@/lib/parse-asset-units";
import type { Database } from "@/db/client";
import { payments, paymentVerificationIntents } from "@/db/schema";
import { getAppLockMethods } from "./app-lock";
import { primaryChainIdForMode } from "./chain";
import { txUrl } from "./explorer";
import { deterministicUuid } from "./ids";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { sendAssetForSymbol } from "./send-asset-options";

export const verificationPaymentKey = (intentId: string) => deterministicUuid(`verification-intent:${intentId}`);
import {
  VERIFICATION_INTENT_TTL_MS,
  isIntentExpired,
  type SanitizedVerificationIntent,
  type VerificationChannel,
} from "./verification-intent-state";

type IntentRow = typeof paymentVerificationIntents.$inferSelect;

export function generateVerificationIntentId(): string {
  return `vi_${randomBytes(24).toString("base64url")}`;
}

export function sanitizeVerificationIntent(row: IntentRow): SanitizedVerificationIntent {
  return {
    id: row.id,
    channel: row.channel,
    networkMode: row.networkMode,
    recipientPlatform: row.recipientPlatform,
    recipientHandleOrAddress: row.recipientHandleOrAddress,
    recipientAccountId: row.recipientAccountId,
    quotedFeeUnits: row.quotedFeeUnits,
    quotedDebitUnits: row.quotedDebitUnits,
    quotedReceiveUnits: row.quotedReceiveUnits,
    quotedSponsored: row.quotedSponsored,
    refundDays: row.refundDays,
    replyClaim: row.replyClaim,
    isPrivate: row.isPrivate,
    amount: row.amount,
    asset: row.asset,
    chain: row.chain,
    status: row.status,
    txHash: row.txHash,
    explorerUrl: row.txHash ? txUrl(row.txHash, row.chain, row.networkMode) : null,
    errorMessage: row.errorMessage,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    executedAt: row.executedAt?.toISOString() ?? null,
  };
}

export async function createVerificationIntent(
  database: Database,
  input: {
    userId: string;
    channel: VerificationChannel;
    networkMode?: NetworkMode;
    recipientPlatform: string;
    recipientHandleOrAddress: string;
    recipientAccountId: string;
    quotedFeeUnits: string;
    quotedDebitUnits: string;
    quotedReceiveUnits: string;
    quotedSponsored: boolean;
    amount: string;
    asset?: string;
    chain?: string;
    refundDays?: number;
    replyClaim?: boolean;
    isPrivate?: boolean;
    idempotencyKey?: string;
  },
  now: Date = new Date(),
): Promise<{ intentId: string; expiresAt: string }> {
  const networkMode = parseNetworkMode(input.networkMode);
  // A non-USDC asset is resolvable only for Base mainnet (native ETH or a live B20 stock);
  // anything else fails closed, and the chain must be the mode's primary chain.
  const asset = sendAssetForSymbol(input.asset);
  const assetDecimals = asset?.decimals ?? 6;
  // viem's parseUnits silently ROUNDS digits past the asset's precision (a 19th ETH decimal vanishes);
  // parseAssetUnits rejects that outright instead (shared by send, swap and step-up).
  let amountUnits: bigint;
  try {
    amountUnits = parseAssetUnits(input.amount, assetDecimals);
  } catch (err) {
    // Excess precision keeps its own clear message; malformed amounts stay generic.
    if (err instanceof Error && /decimal places/.test(err.message)) throw err;
    throw new Error("Amount must be positive.");
  }
  if (amountUnits <= 0n) throw new Error("Amount must be positive.");
  if (!input.recipientHandleOrAddress.trim()) throw new Error("Recipient is required.");
  const amounts = [input.quotedFeeUnits, input.quotedDebitUnits, input.quotedReceiveUnits];
  if (amounts.some((value) => !/^(0|[1-9]\d*)$/.test(value))
    || BigInt(input.quotedReceiveUnits) <= 0n
    || BigInt(input.quotedDebitUnits) !== BigInt(input.quotedReceiveUnits) + BigInt(input.quotedFeeUnits)
    || (input.quotedSponsored && input.quotedFeeUnits !== "0")
    || (input.asset !== undefined && input.asset !== "USDC" && (!asset || networkMode !== "mainnet"))
    || (input.chain !== undefined && input.chain !== primaryChainIdForMode(networkMode))) {
    throw new Error("Invalid payment quote snapshot.");
  }
  const intentId = generateVerificationIntentId();
  const expiresAt = new Date(now.getTime() + VERIFICATION_INTENT_TTL_MS);
  await database.insert(paymentVerificationIntents).values({
    id: intentId,
    userId: input.userId,
    channel: input.channel,
    networkMode,
    recipientPlatform: input.recipientPlatform,
    recipientHandleOrAddress: input.recipientHandleOrAddress.trim(),
    recipientAccountId: input.recipientAccountId,
    quotedFeeUnits: input.quotedFeeUnits,
    quotedDebitUnits: input.quotedDebitUnits,
    quotedReceiveUnits: input.quotedReceiveUnits,
    quotedSponsored: input.quotedSponsored,
    amount: input.amount,
    asset: asset?.symbol ?? "USDC",
    chain: input.chain ?? "arc",
    refundDays: input.refundDays ?? 7,
    replyClaim: input.replyClaim ?? false,
    isPrivate: input.isPrivate ?? false,
    idempotencyKey: verificationPaymentKey(intentId),
    status: "pending",
    expiresAt,
  });
  return { intentId, expiresAt: expiresAt.toISOString() };
}

export async function getVerificationIntentForOwner(
  database: Database,
  p: { intentId: string; userId: string; now?: Date },
): Promise<{ intent: SanitizedVerificationIntent; methods: { hasPasskey: boolean; hasPin: boolean } } | null> {
  const now = p.now ?? new Date();
  const [row] = await database
    .select()
    .from(paymentVerificationIntents)
    .where(and(eq(paymentVerificationIntents.id, p.intentId), eq(paymentVerificationIntents.userId, p.userId)))
    .limit(1);
  if (!row) return null;
  let status = row.status;
  if (status === "pending" && isIntentExpired(row.expiresAt.getTime(), now.getTime())) {
    status = "expired";
    const [expired] = await database
      .update(paymentVerificationIntents)
      .set({ status: "expired" })
      .where(and(eq(paymentVerificationIntents.id, row.id), eq(paymentVerificationIntents.status, "pending")))
      .returning();
    if (!expired) return getVerificationIntentForOwner(database, p);
    row.status = "expired";
  }
  const m = await getAppLockMethods(database, p.userId);
  return { intent: sanitizeVerificationIntent(row), methods: { hasPasskey: m.passkey, hasPin: m.pin } };
}

export type IntentTransition =
  | { ok: true }
  | { ok: false; reason: "not_found" | "cancelled" | "expired" | "already_used"; status?: string };

export function evaluateIntentTransition(
  row: Pick<IntentRow, "status" | "expiresAt"> | null,
  now: Date,
): IntentTransition {
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status === "cancelled") return { ok: false, reason: "cancelled" };
  if (row.status === "expired" || isIntentExpired(row.expiresAt.getTime(), now.getTime())) {
    return { ok: false, reason: "expired" };
  }
  if (row.status !== "pending") return { ok: false, reason: "already_used", status: row.status };
  return { ok: true };
}

/**
 * The one WHERE that decides whether an intent may be claimed, evaluated inside the UPDATE itself so
 * expiry and single use are decided in the same statement that consumes the intent (no read-then-write
 * window). Expiry is judged on the clock that stamped `expiresAt` (the app clock, same as the read path
 * and every other expiry check in the codebase): comparing it to the database clock instead made the
 * effective TTL drift by the app/DB clock skew, so an intent that had already expired could still be
 * claimed. Without an injected clock the database clock must agree too, so a request is rejected when
 * EITHER clock says the intent is over.
 */
export function claimableIntentWhere(p: { intentId: string; userId: string; now?: Date }, now: Date) {
  return and(
    eq(paymentVerificationIntents.id, p.intentId),
    eq(paymentVerificationIntents.userId, p.userId),
    eq(paymentVerificationIntents.status, "pending"),
    gt(paymentVerificationIntents.expiresAt, now),
    ...(p.now ? [] : [gt(paymentVerificationIntents.expiresAt, sql`now()`)]),
  );
}

export async function claimPendingIntentAtomically(
  database: Database,
  p: { intentId: string; userId: string; now?: Date },
): Promise<
  | { ok: true; intent: IntentRow }
  | { ok: false; reason: "not_found" | "cancelled" | "expired" | "already_used"; status?: string }
> {
  const now = p.now ?? new Date();
  const [claimed] = await database
    .update(paymentVerificationIntents)
    .set({ status: "verifying" })
    .where(claimableIntentWhere(p, now))
    .returning();
  if (claimed) return { ok: true, intent: claimed };

  const [row] = await database
    .select()
    .from(paymentVerificationIntents)
    .where(and(eq(paymentVerificationIntents.id, p.intentId), eq(paymentVerificationIntents.userId, p.userId)))
    .limit(1);
  const transition = evaluateIntentTransition(row ?? null, now);
  if (transition.ok) return { ok: false, reason: "already_used", status: row?.status };
  if (transition.reason === "expired" && row?.status === "pending") {
    await database
      .update(paymentVerificationIntents)
      .set({ status: "expired" })
      .where(and(eq(paymentVerificationIntents.id, p.intentId), eq(paymentVerificationIntents.status, "pending")));
  }
  return transition;
}

export async function cancelVerificationIntent(
  database: Database,
  p: { intentId: string; userId: string; now?: Date },
): Promise<{ ok: true; status: "cancelled" } | { ok: false; reason: "not_found" | "already_final"; status?: string }> {
  void p.now;
  const [updated] = await database
    .update(paymentVerificationIntents)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(paymentVerificationIntents.id, p.intentId),
        eq(paymentVerificationIntents.userId, p.userId),
        eq(paymentVerificationIntents.status, "pending"),
      ),
    )
    .returning();
  if (updated) return { ok: true, status: "cancelled" };
  const [row] = await database
    .select({ status: paymentVerificationIntents.status })
    .from(paymentVerificationIntents)
    .where(and(eq(paymentVerificationIntents.id, p.intentId), eq(paymentVerificationIntents.userId, p.userId)))
    .limit(1);
  if (!row) return { ok: false, reason: "not_found" };
  return { ok: false, reason: "already_final", status: row.status };
}

export function verificationIntentActionScope(intent: SanitizedVerificationIntent): string {
  const snapshot = [
    intent.id, intent.channel, intent.networkMode, intent.recipientPlatform, intent.recipientHandleOrAddress,
    intent.recipientAccountId, intent.amount, intent.asset, intent.chain,
    intent.refundDays, intent.replyClaim, intent.isPrivate, intent.expiresAt,
    intent.quotedFeeUnits, intent.quotedDebitUnits, intent.quotedReceiveUnits, intent.quotedSponsored,
  ];
  return `verify-intent:${intent.id}:${createHash("sha256").update(JSON.stringify(snapshot)).digest("hex")}`;
}

export function matchesIntentQuote(
  intent: Pick<IntentRow, "quotedFeeUnits" | "quotedDebitUnits" | "quotedReceiveUnits">,
  quote: { totalFeeUnits: string; walletDebitUnits: string; recipientReceiveUnits: string; canExecute: boolean },
): boolean {
  return quote.canExecute && BigInt(quote.totalFeeUnits) <= BigInt(intent.quotedFeeUnits)
    && quote.walletDebitUnits === intent.quotedDebitUnits
    && quote.recipientReceiveUnits === intent.quotedReceiveUnits;
}

export async function refreshVerificationIntentSettlement(
  database: Database,
  p: { intentId: string; userId: string },
): Promise<void> {
  const [intent] = await database.select().from(paymentVerificationIntents)
    .where(and(eq(paymentVerificationIntents.id, p.intentId), eq(paymentVerificationIntents.userId, p.userId)));
  if (!intent || intent.status !== "verifying") return;
  const [payment] = await database.select().from(payments)
    .where(and(eq(payments.senderUserId, p.userId), eq(payments.networkMode, intent.networkMode), eq(payments.idempotencyKey, intent.idempotencyKey)));
  if (!payment) return;
  const where = and(eq(paymentVerificationIntents.id, intent.id), eq(paymentVerificationIntents.userId, p.userId), eq(paymentVerificationIntents.status, "verifying"));
  if (payment.status === "failed") {
    await database.update(paymentVerificationIntents)
      .set({ status: "failed", paymentId: payment.id, errorMessage: "Payment settlement failed." }).where(where);
    return;
  }
  const settled = ["held", "completed", "claimed", "refunded"].includes(payment.status)
    && /^0x[0-9a-fA-F]{64}$/.test(payment.txHash ?? "")
    && payment.amountUnits === BigInt(intent.quotedDebitUnits)
    && payment.feeUnits <= BigInt(intent.quotedFeeUnits)
    && payment.amountUnits - payment.feeUnits === BigInt(intent.quotedReceiveUnits)
    && payment.recipientAccountId === intent.recipientAccountId;
  await database.update(paymentVerificationIntents).set(settled
    ? { status: "executed", paymentId: payment.id, txHash: payment.txHash, executedAt: new Date() }
    : { paymentId: payment.id }).where(where);
}

export async function markIntentFailed(
  database: Database,
  p: { intentId: string; userId: string; errorMessage: string },
): Promise<void> {
  await database
    .update(paymentVerificationIntents)
    .set({ status: "failed", errorMessage: p.errorMessage })
    .where(and(eq(paymentVerificationIntents.id, p.intentId), eq(paymentVerificationIntents.userId, p.userId), eq(paymentVerificationIntents.status, "verifying")));
}
