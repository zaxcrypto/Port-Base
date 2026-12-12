import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { dailySpend, payments } from "@/db/schema";
import { approvalErrorResponse } from "./approval-errors";
import { formatCooldownRemaining, getActiveOutboundCooldown } from "./approval-password";
import { verifyApproval, type Approval, type ApprovalFailure } from "./approvals";
import { formatUsdc } from "./chain";
import { apiError } from "./http";
import { sendLockKey } from "./payments";
import { checkSpend } from "./policy";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { getSettings } from "./settings";
import { isUsdcPaymentSql } from "./usdc-envelope";
import type { StepUpRp } from "./step-up";

export type OutboundTransferKind =
  | "crypto_send"
  | "bridge"
  | "gateway_deposit"
  | "gateway_mint"
  | "fazer_send"
  | "vault"
  | "swap";

/**
 * The exact step-up action an outbound spend verifies against. `amountUnits` is the spend-limit
 * envelope (a USDC-denominated debit); where the user reviewed a different unit - a swap's sell
 * amount in the sell asset's own precision - `actionAmountUnits` carries it so the approval binds
 * what was on screen, while the envelope still governs the daily limit.
 */
export function transferStepUpAction(
  p: {
    kind: OutboundTransferKind;
    chain: string;
    recipient: string;
    amountUnits: bigint;
    actionAmountUnits?: bigint;
    /** The asset the approval binds when it is not USDC (ETH or a live B20 stock). */
    actionToken?: string;
    idempotencyKey: string;
  },
  mode: NetworkMode,
): Extract<import("./step-up").StepUpAction, { type: "transfer" }> {
  return {
    type: "transfer",
    kind: p.kind,
    chain: p.chain,
    recipient: p.recipient,
    amountUnits: p.actionAmountUnits ?? p.amountUnits,
    idempotencyKey: p.idempotencyKey,
    ...(p.actionToken ? { token: p.actionToken } : {}),
    networkMode: mode,
  };
}

export type OutboundSpendResult =
  | { ok: true; reserved: boolean; dayUtc: string }
  | { ok: false; reason: "outbound_cooldown"; cooldownUntil: Date }
  | {
      ok: false;
      reason: "non_positive_amount" | "over_daily_limit";
      dailyLimit: bigint;
      spentToday: bigint;
    }
  | ({ ok: false } & ApprovalFailure);

export function utcDayString(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

async function getSocialSpentLast24h(
  db: Database,
  userId: string,
  now: Date,
  inputMode?: NetworkMode,
): Promise<bigint> {
  const mode = parseNetworkMode(inputMode);
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [row] = await db
    .select({
      spent: sql<string>`coalesce(sum(${payments.amountUnits}) filter (where ${payments.createdAt} > ${dayAgo} and ${payments.status} <> 'failed' and ${isUsdcPaymentSql(mode)}), 0)::text`,
    })
    .from(payments)
    // Swap receipt rows are excluded (`buyToken` set): an internal-scope swap already reserves
    // its USDC envelope in daily_spend when limits apply, so counting its row here as well
    // double-charged every USDC sell against the unified daily limit.
    .where(and(eq(payments.senderUserId, userId), eq(payments.networkMode, mode), isNull(payments.buyToken)));
  return BigInt(row?.spent ?? "0");
}

/** Reads the user's unified daily spend (outbound crypto/bridge/gateway + social payments). */
export async function getTodaySpentUnits(
  db: Database,
  userId: string,
  now: Date = new Date(),
  inputMode?: NetworkMode,
): Promise<bigint> {
  const mode = parseNetworkMode(inputMode);
  const dayUtc = utcDayString(now);
  const [[row], socialSpent] = await Promise.all([
    db
      .select({ spentUnits: dailySpend.spentUnits })
      .from(dailySpend)
      .where(and(eq(dailySpend.userId, userId), eq(dailySpend.networkMode, mode), eq(dailySpend.dayUtc, dayUtc))),
    getSocialSpentLast24h(db, userId, now, mode),
  ]);
  return (row?.spentUnits ?? 0n) + socialSpent;
}

/**
 * Atomically checks the daily spending limit and the approval every transfer needs - a passkey
 * assertion bound to exactly this transfer, the Payment PIN/password, or a 2FA step-up this request
 * already completed - and reserves `amountUnits` under a row-level `FOR UPDATE` lock on
 * `(userId, dayUtc)`.
 *
 * Like Google Pay, there is no "below $X" bypass: every transfer a person initiates authenticates,
 * even 0.01 USDC. The only approval-free window left is a verified agent send inside its own
 * server-side cap (`approvalThresholdOverride`), and inside another site's frame only a passkey
 * assertion approves (`alwaysPasskey`).
 *
 * - `scope: "external"` (out-of-Fazer transfers) ALWAYS enforces the daily limit too.
 * - `scope: "internal"` (self-transfers inside Fazer: Bridge/Gateway/Vaults to own wallet) enforces
 *   the daily limit ONLY when the user enabled `applyLimitsInternal` in Settings; the approval is
 *   required either way.
 */
export async function authorizeAndReserveSpend(
  db: Database,
  p: {
    userId: string;
    scope: "external" | "internal";
    kind: OutboundTransferKind;
    chain: string;
    recipient: string;
    amountUnits: bigint;
    /** What the approval binds when it differs from the spend envelope (a swap's sell units). */
    actionAmountUnits?: bigint;
    /** The asset symbol the approval binds when the spend is not USDC-denominated. */
    actionToken?: string;
    idempotencyKey: string;
    approval: Approval;
    alwaysPasskey?: boolean;
    /** Force an approval even on an internal-scope self-move (e.g. vault actions). */
    requireApproval?: boolean;
    /** Internal server-side override for verified bot transfers within their configured web-approval cap. */
    approvalThresholdOverride?: bigint;
    rp: StepUpRp;
    now?: Date;
    networkMode?: NetworkMode;
  },
): Promise<OutboundSpendResult> {
  const now = p.now ?? new Date();
  const mode = parseNetworkMode(p.networkMode);
  const dayUtc = utcDayString(now);
  const userSettings = await getSettings(db, p.userId);
  const enforceLimits =
    p.scope === "external" || Boolean(userSettings.applyLimitsInternal);

  return db.transaction(async (tx): Promise<OutboundSpendResult> => {
    // Share the same per-user advisory lock as createPayment so social + outbound spends cannot race.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${sendLockKey(p.userId)}))`);

    // 24-hour outbound cooldown after a Payment PIN reset: blocks Tier 2 external transfers/bridges
    // while keeping Tier 1 self-moves (own-wallet bridge, vault deposit/self-withdraw) unblocked.
    if (p.scope === "external") {
      const cooldownUntil = await getActiveOutboundCooldown(tx as unknown as Database, p.userId, now);
      if (cooldownUntil) {
        return { ok: false, reason: "outbound_cooldown", cooldownUntil };
      }
    }

    let ledgerSpent = 0n;
    let currentSpent = 0n;
    if (enforceLimits) {
      await tx
        .insert(dailySpend)
        .values({ userId: p.userId, networkMode: mode, dayUtc, spentUnits: 0n })
        .onConflictDoNothing();

      const [row] = await tx
        .select({ spentUnits: dailySpend.spentUnits })
        .from(dailySpend)
        .where(and(eq(dailySpend.userId, p.userId), eq(dailySpend.networkMode, mode), eq(dailySpend.dayUtc, dayUtc)))
        .for("update");

      ledgerSpent = row?.spentUnits ?? 0n;
      const socialSpent = await getSocialSpentLast24h(tx as unknown as Database, p.userId, now, mode);
      currentSpent = ledgerSpent + socialSpent;
    }

    const decision = checkSpend(
      {
        // Internal scope counts the daily cap only when the user opted in; the approval always applies.
        dailyLimit: enforceLimits ? userSettings.dailyLimit : p.amountUnits,
        passkeyThreshold: p.approvalThresholdOverride ?? 0n,
      },
      p.amountUnits,
      currentSpent,
    );

    if (!decision.ok) {
      return {
        ok: false,
        reason: decision.reason,
        dailyLimit: userSettings.dailyLimit,
        spentToday: currentSpent,
      };
    }

    // 3-Tier Verification Policy:
    // - Tier 1 (scope === "internal": own-wallet bridge, vault deposit/self-withdraw): zero auth
    //   friction unless framed cross-site (`alwaysPasskey`).
    // - Tier 2 (scope === "external": send to user/address, external bridge/withdraw): always
    //   requires Passkey or 6-Digit Payment PIN (Google Authenticator is rejected in verifyApproval).
    const requiresApproval =
      p.requireApproval === true ||
      (p.scope === "external" ? decision.needsPasskey || p.alwaysPasskey : Boolean(p.alwaysPasskey));
    if (requiresApproval) {
      const approved = await verifyApproval(tx as unknown as Database, {
        userId: p.userId,
        action: transferStepUpAction(p, mode),
        approval: p.approval,
        passkeyOnly: p.alwaysPasskey,
        rp: p.rp,
        now,
      });
      if (!approved.ok) return approved;
    }

    if (enforceLimits) {
      await tx
        .update(dailySpend)
        .set({
          spentUnits: ledgerSpent + p.amountUnits,
          updatedAt: now,
        })
        .where(and(eq(dailySpend.userId, p.userId), eq(dailySpend.networkMode, mode), eq(dailySpend.dayUtc, dayUtc)));
    }

    return { ok: true, reserved: enforceLimits, dayUtc };
  });
}

/** Releases a previously reserved spend amount if the Circle submission failed before broadcast. */
export async function releaseReservedSpend(
  db: Database,
  userId: string,
  amountUnits: bigint,
  dayUtc: string,
  inputMode?: NetworkMode,
): Promise<void> {
  const mode = parseNetworkMode(inputMode);
  if (amountUnits <= 0n) return;
  await db
    .update(dailySpend)
    .set({
      spentUnits: sql`GREATEST(0, ${dailySpend.spentUnits} - ${amountUnits})`,
      updatedAt: new Date(),
    })
    .where(and(eq(dailySpend.userId, userId), eq(dailySpend.networkMode, mode), eq(dailySpend.dayUtc, dayUtc)));
}

/** Formats a failed outbound spend authorization into a consistent HTTP error response. */
export function spendFailureResponse(
  result: Exclude<OutboundSpendResult, { ok: true }>,
  now?: Date,
): Response {
  if (result.reason === "outbound_cooldown") {
    const remaining = formatCooldownRemaining(result.cooldownUntil, now);
    return apiError(
      403,
      "OUTBOUND_COOLDOWN",
      `Outbound transfers are paused for ${remaining} following a Payment PIN reset. Self-moves and incoming claims are still available.`,
    );
  }
  if ("dailyLimit" in result) {
    if (result.reason === "non_positive_amount") {
      return apiError(400, "BAD_REQUEST", "Amount must be greater than zero");
    }
    const remaining =
      result.dailyLimit > result.spentToday
        ? result.dailyLimit - result.spentToday
        : 0n;
    return apiError(
      400,
      "OVER_DAILY_LIMIT",
      `Daily limit is ${formatUsdc(result.dailyLimit)} USDC (${formatUsdc(remaining)} USDC remaining today). Increase your limit in Settings to continue.`,
    );
  }
  return approvalErrorResponse(result, "payment");
}
