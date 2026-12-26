import { and, eq, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import { formatUnits, type Address, type Hex } from "viem";
import type { Database } from "@/db/client";
import { payments, profiles } from "@/db/schema";
import { recordBridgeBurn } from "./bridge-policy";
import { armChainSync } from "./chain-sync-jobs";
import {
  addressToBytes32,
  bridgeUsesForwarding,
  cctpChainsForMode,
  cctpForwardHookData,
  cctpTokenMessengerForMode,
  cctpForwardSolanaAtaHookData,
  fetchCctpV2Fees,
  fetchCctpV2ForwardFees,
  forwardMaxFeeUnits,
  pickForwardFeeTier,
  ZERO_BYTES32,
  type CctpChainId,
} from "./cctp";
import {
  burnCctpFromCircleWallet,
  circlePaymentRail,
  circleRelayRailForMode,
  getRelayerArcAddress,
  waitForCircleTxConfirmed,
} from "./circle";
import type { ClaimantAccount } from "./claims";
import { getEscrowEnvironmentConfig, isEscrowEnvironmentConfigured, relayerWalletIdForMode } from "./env";
import { deterministicUuid } from "./ids";
import { log } from "./log";
import { NETWORK_MODES, parseNetworkMode, type NetworkMode } from "./network-mode";
import { notifyUserEmail, renderClaimConfirmedEmail } from "./transactional-emails";
import { emitWalletBalanceEvent } from "./wallet-events";
import { processPayment, type PaymentRail } from "./payments";
import { submitClaim, submitRefunds, syncRelays } from "./relay";
import { trackingDeps } from "./services";
import { computeBpsCeiling, solanaAddressToUsdcAtaBytes32 } from "./solana-cctp";
import { syncPayment } from "./tracking";

const BRIDGE_LEASE_MS = 3 * 60 * 1000;

/**
 * Submits a newly created payment to Circle, waits for Circle confirmation, and immediately
 * syncs the on-chain receipt so deposits transition from `pending` -> `held` in seconds even on localhost.
 */
export async function processAndSyncPayment(database: Database, paymentId: string): Promise<void> {
  await processPayment(database, paymentId, circlePaymentRail);
  const [row] = await database
    .select({ status: payments.status, circleTxId: payments.circleTxId, networkMode: payments.networkMode })
    .from(payments)
    .where(eq(payments.id, paymentId));

  if (row?.status === "pending" && row.circleTxId) {
    await waitForCircleTxConfirmed(row.circleTxId, 90_000, row.networkMode);
    await syncPayment(database, paymentId, trackingDeps(row.networkMode));
  }
}

/**
 * How long after a failed submission attempt a status poll waits before driving the next one. Grows
 * exponentially with the attempt count so a Circle outage is retried for minutes, not seconds, while
 * a burst of polling clients can never turn into a submission storm against Circle's API.
 */
export function resubmitThrottleMs(submitAttempts: number): number {
  return Math.min(15_000 * 2 ** Math.max(0, submitAttempts - 1), 120_000);
}

/**
 * Actively reconciles a pending payment that never reached Circle (no `circleTxId` yet): the payment
 * the "Confirming" screen otherwise waits on for the twice-daily cron. The processing lease makes
 * concurrent nudges no-ops, fresh failures back off exponentially, and permanent submission errors
 * (a pre-intent-binding escrow deployment, a missing wallet) fail the payment outright on the first
 * attempt instead of spinning forever. When the submission lands, the deposit syncs in the same
 * request, so the receipt flips to its settled state without another poll round-trip.
 */
export async function nudgeUnsubmittedPayment(
  database: Database,
  paymentId: string,
  deps: { rail?: PaymentRail; syncAfterSubmit?: (paymentId: string) => Promise<void> } = {},
): Promise<void> {
  try {
    const [row] = await database
      .select({
        id: payments.id,
        status: payments.status,
        circleTxId: payments.circleTxId,
        processingUntil: payments.processingUntil,
        submitAttempts: payments.submitAttempts,
        updatedAt: payments.updatedAt,
        networkMode: payments.networkMode,
      })
      .from(payments)
      .where(eq(payments.id, paymentId));
    if (!row || row.status !== "pending" || row.circleTxId) return;
    const now = Date.now();
    if (row.processingUntil && row.processingUntil.getTime() > now) return;
    if (row.submitAttempts > 0 && now - row.updatedAt.getTime() < resubmitThrottleMs(row.submitAttempts)) return;
    await processPayment(database, paymentId, deps.rail ?? circlePaymentRail);
    if (deps.syncAfterSubmit) await deps.syncAfterSubmit(paymentId);
    else await nudgePendingDeposits(database, { paymentId });
  } catch (err) {
    log.error("nudgeUnsubmittedPayment failed", { paymentId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Lazily syncs any pending deposits (for a specific payment or a recipient account) that already
 * have a `circleTxId`, so status polls and `/api/claim/check` never stall waiting for an external cron.
 */
export async function nudgePendingDeposits(
  database: Database,
  filter: ({ paymentId: string } | { account: ClaimantAccount }) & { networkMode?: NetworkMode },
): Promise<void> {
  try {
    const modeClause = filter.networkMode ? [eq(payments.networkMode, parseNetworkMode(filter.networkMode))] : [];
    const whereClause =
      "paymentId" in filter
        ? and(eq(payments.id, filter.paymentId), eq(payments.status, "pending"), isNotNull(payments.circleTxId), ...modeClause)
        : and(
            eq(payments.route, "escrow"),
            eq(payments.status, "pending"),
            eq(payments.recipientPlatform, filter.account.platform),
            eq(payments.recipientAccountId, filter.account.accountId),
            isNotNull(payments.circleTxId),
            ...modeClause,
          );

    const pending = await database.select({ id: payments.id, networkMode: payments.networkMode }).from(payments).where(whereClause).limit(5);
    if (pending.length === 0) return;
    await Promise.allSettled(pending.map((p) => syncPayment(database, p.id, trackingDeps(p.networkMode))));
  } catch (err) {
    log.error("nudgePendingDeposits failed", { error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Submits a signed claim via Circle Relayer on Arc, waits for confirmation, syncs the `Claimed` event,
 * and if the claimer chose a non-Arc external chain (Base, Arbitrum, Optimism, Polygon, Avalanche,
 * Ethereum, or Solana), bridges the claimed USDC via CCTP V2 and starts the auto-mint sweeper.
 */
export async function submitAndSettleClaim(database: Database, paymentId: string, claimerUserId?: string): Promise<void> {
  const [before] = await database
    .select({ networkMode: payments.networkMode })
    .from(payments)
    .where(eq(payments.id, paymentId));
  if (!before) return;
  const env = getEscrowEnvironmentConfig(before.networkMode);
  const escrows = {
    escrow: env.address as Address,
    previousEscrow: env.previousAddress as Address | undefined,
  };

  await submitClaim(database, circleRelayRailForMode(before.networkMode), paymentId, escrows);

  const [submitted] = await database
    .select({ status: payments.status, claimCircleTxId: payments.claimCircleTxId, networkMode: payments.networkMode })
    .from(payments)
    .where(eq(payments.id, paymentId));

  if (submitted?.status === "held" && submitted.claimCircleTxId) {
    await waitForCircleTxConfirmed(submitted.claimCircleTxId, 90_000, submitted.networkMode);
    await syncRelays(database, trackingDeps(submitted.networkMode), submitted.networkMode, { paymentId });
  }

  await bridgeClaimedEscrowUsdcIfNeeded(database, paymentId);

  // Base Mainnet claim receipts for both sides (best-effort; never fails the settlement).
  if (before.networkMode === "mainnet") await emailMainnetClaimConfirmation(database, paymentId, claimerUserId);
}

async function emailMainnetClaimConfirmation(database: Database, paymentId: string, claimerUserId?: string): Promise<void> {
  try {
    const [settled] = await database
      .select({
        status: payments.status,
        claimTxHash: payments.claimTxHash,
        senderUserId: payments.senderUserId,
        recipientUserId: payments.recipientUserId,
        recipientHandle: payments.recipientHandle,
        tokenSymbol: payments.tokenSymbol,
        tokenDecimals: payments.tokenDecimals,
        amountUnits: payments.amountUnits,
        feeUnits: payments.feeUnits,
      })
      .from(payments)
      .where(eq(payments.id, paymentId));
    if (settled?.status !== "claimed" || !settled.claimTxHash) return;
    const amount = formatUnits(settled.amountUnits - settled.feeUnits, settled.tokenDecimals);
    const recipientId = settled.recipientUserId ?? claimerUserId;
    // The claim tx moved USDC on-chain: drop cached wallet snapshots so the next read revalidates.
    if (recipientId) void emitWalletBalanceEvent(recipientId);
    const [senderProfile] = await database
      .select({ username: profiles.username })
      .from(profiles)
      .where(eq(profiles.userId, settled.senderUserId))
      .limit(1)
      .catch(() => [] as Array<{ username: string | null }>);
    const senderDisplay = senderProfile?.username ? `@${senderProfile.username}` : "A Fazer sender";
    notifyUserEmail(database, settled.senderUserId, renderClaimConfirmedEmail({
      role: "sender",
      amount,
      token: settled.tokenSymbol,
      counterparty: `@${settled.recipientHandle}`,
      txHash: settled.claimTxHash,
    }));
    if (recipientId) {
      notifyUserEmail(database, recipientId, renderClaimConfirmedEmail({
        role: "recipient",
        amount,
        token: settled.tokenSymbol,
        counterparty: senderDisplay,
        txHash: settled.claimTxHash,
      }));
    }
  } catch (err) {
    log.warn("claim confirmation email failed", { error: err instanceof Error ? err.message : String(err) });
  }
}

const GLOBAL_CLAIM_SWEEP_WINDOW_MS = 15_000;

/**
 * Syncs in-flight claim relays and executes any pending cross-chain CCTP V2 burns.
 * When `paymentId` is provided, only that single row is synced; when omitted (public nudge),
 * the global sweep is throttled across instances and bounded to prevent DoS amplification.
 */
export async function nudgeClaimSettlement(database: Database, paymentId?: string): Promise<void> {
  try {
    if (!paymentId) {
      const { rateLimit } = await import("./rate-limit");
      const lease = await rateLimit(database, "global:nudge-claim-settlement", {
        limit: 1,
        windowMs: GLOBAL_CLAIM_SWEEP_WINDOW_MS,
      });
      if (!lease.ok) return;
    }
    for (const mode of NETWORK_MODES) {
      if (!isEscrowEnvironmentConfigured(mode)) continue;
      await syncRelays(
        database,
        trackingDeps(mode),
        mode,
        paymentId ? { paymentId, limit: 1 } : { limit: 20 },
      );
    }
    if (paymentId) {
      await bridgeClaimedEscrowUsdcIfNeeded(database, paymentId);
    }
  } catch (err) {
    log.error("nudgeClaimSettlement failed", { error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * When a payment has `status = 'claimed'` on Arc (released into Fazer's Relayer Wallet) and has
 * `claimChain !== 'arc'`, burns the exact net USDC on Arc via CCTP V2 to `claimExternalAddress` on
 * `claimChain` and registers it with the background auto-mint sweeper.
 */
export async function bridgeClaimedEscrowUsdcIfNeeded(database: Database, paymentId: string): Promise<void> {
  const now = new Date();
  const [leased] = await database
    .update(payments)
    .set({ processingUntil: new Date(now.getTime() + BRIDGE_LEASE_MS) })
    .where(
      and(
        eq(payments.id, paymentId),
        eq(payments.status, "claimed"),
        isNotNull(payments.claimTxHash),
        isNotNull(payments.claimedTo),
        isNotNull(payments.claimChain),
        ne(payments.claimChain, "arc"),
        isNotNull(payments.claimExternalAddress),
        isNull(payments.claimBridgeTxHash),
        or(isNull(payments.processingUntil), lt(payments.processingUntil, now)),
      ),
    )
    .returning();

  if (!leased || !leased.claimChain || !leased.claimExternalAddress) return;

  try {
    const mode = leased.networkMode;
    const relayerArc = (await getRelayerArcAddress(mode)).toLowerCase();
    if (leased.claimedTo?.toLowerCase() !== relayerArc) {
      throw new Error("Escrow claim destination was not the relayer wallet");
    }
    const destChain = leased.claimChain as CctpChainId;
    const chains = cctpChainsForMode(mode);
    const sourceCfg = chains.arc;
    const destCfg = chains[destChain];
    if (!destCfg) throw new Error(`Unsupported claim destination chain: ${destChain}`);

    const netUnits = leased.amountUnits - leased.feeUnits;
    if (netUnits <= 0n) throw new Error("Claimed net USDC amount must be positive");

    // Apply Arc -> Non-Arc rule: 0.05% Fazer fee (stays in Fazer's Arc relayer wallet) + Circle Forwarding fee
    const platformFeeUnits = (netUnits * 5n) / 10_000n;
    const burnAmountUnits = netUnits - platformFeeUnits;
    if (burnAmountUnits <= 0n) throw new Error("Claimed USDC amount is below cross-chain fees");

    const recipient = leased.claimExternalAddress;
    const mintRecipientBytes32: Hex =
      destChain === "solana"
        ? solanaAddressToUsdcAtaBytes32(recipient, mode)
        : addressToBytes32(recipient as Address);

    let forwarded = bridgeUsesForwarding("arc", destChain, mode);
    let maxFeeUnits = 0n;
    let minFinalityThreshold = 2000;
    let hookData: Hex | undefined;

    if (forwarded) {
      const tiers = await fetchCctpV2ForwardFees(sourceCfg.domainId, destCfg.domainId, {
        includeRecipientSetup: destChain === "solana",
        networkMode: mode,
      }).catch(() => null);
      const tier = tiers ? pickForwardFeeTier(tiers, true) : null;
      if (tier) {
        const fwdMaxFee = forwardMaxFeeUnits(burnAmountUnits, tier);
        if (fwdMaxFee < burnAmountUnits) {
          maxFeeUnits = fwdMaxFee;
          minFinalityThreshold = tier.finalityThreshold;
          hookData =
            destChain === "solana"
              ? cctpForwardSolanaAtaHookData(recipient)
              : cctpForwardHookData();
        } else {
          forwarded = false;
        }
      } else {
        forwarded = false;
      }
    }

    if (!forwarded) {
      const cctpFees = await fetchCctpV2Fees(sourceCfg.domainId, destCfg.domainId, mode).catch(() => ({
        fastTransferSupported: false,
        fastFeeBps: 0,
      }));
      const rawFastFee =
        cctpFees.fastTransferSupported && cctpFees.fastFeeBps > 0
          ? computeBpsCeiling(burnAmountUnits, cctpFees.fastFeeBps) + 1_000n
          : 0n;
      const canUseFast = cctpFees.fastTransferSupported && rawFastFee < burnAmountUnits;
      maxFeeUnits = canUseFast ? rawFastFee : 0n;
      minFinalityThreshold = canUseFast ? 1000 : 2000;
    }

    const burnRes = await burnCctpFromCircleWallet({
      walletId: relayerWalletIdForMode(mode),
      usdcAddress: sourceCfg.usdcAddress as Address,
      tokenMessenger: cctpTokenMessengerForMode(mode),
      amountUnits: burnAmountUnits,
      destinationDomain: destCfg.domainId,
      mintRecipientBytes32,
      destinationCallerBytes32: ZERO_BYTES32,
      maxFeeUnits,
      minFinalityThreshold,
      hookData,
      approveIdempotencyKey: deterministicUuid(`dots-pay:claim-bridge:approve:v1:${leased.id}`),
      burnIdempotencyKey: deterministicUuid(`dots-pay:claim-bridge:burn:v1:${leased.id}`),
      networkMode: mode,
    });

    await database
      .update(payments)
      .set({
        claimBridgeTxHash: burnRes.txHash.toLowerCase(),
        processingUntil: null,
        failureReason: null,
      })
      .where(eq(payments.id, leased.id));

    await recordBridgeBurn({
      userId: leased.senderUserId,
      networkMode: mode,
      burnTxHash: burnRes.txHash,
      sourceChain: "arc",
      destChain,
      amountUnits: burnAmountUnits,
      feeUnits: platformFeeUnits,
      platformFeeUnits,
      forwarded,
      forwardMaxFeeUnits: forwarded ? maxFeeUnits : 0n,
      recipient,
      isManualClaim: false,
    });

    void armChainSync({ site: process.env.BETTER_AUTH_URL?.trim() ?? "", mode });
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 500) : "Cross-chain claim bridge failed";
    log.error("bridgeClaimedEscrowUsdcIfNeeded failed", { paymentId: leased.id, error: msg });
    await database
      .update(payments)
      .set({ processingUntil: null, failureReason: msg })
      .where(eq(payments.id, leased.id));
  }
}

/** The refund job caps its Circle confirmation wait here so it always finishes inside its 60s runtime. */
export const REFUND_JOB_CONFIRM_WAIT_MS = 30_000;

/**
 * Submits any due escrow refunds via Circle Relayer, waits for Circle confirmation when targeting a
 * specific payment, and syncs the on-chain `Refunded` event so expired funds return without waiting for cron.
 */
export async function submitAndSettleRefund(
  database: Database,
  paymentId?: string,
  opts?: { confirmWaitMs?: number },
): Promise<{ ok: boolean; error?: string }> {
  try {
    const modes = paymentId
      ? await database
          .select({ networkMode: payments.networkMode })
          .from(payments)
          .where(eq(payments.id, paymentId))
          .then((rows) => rows.map((row) => row.networkMode))
      : (["mainnet", "testnet"] as const);

    for (const mode of modes) {
      if (!isEscrowEnvironmentConfigured(mode)) continue;
      const env = getEscrowEnvironmentConfig(mode);
      const escrows = {
        escrow: env.address as Address,
        previousEscrow: env.previousAddress as Address | undefined,
      };
      // Clear any stale/failed claim relay on this payment before submitting the refund so
      // `submitRefunds`'s `isNull(payments.claimCircleTxId)` guard does not skip it.
      if (paymentId) {
        const [pre] = await database
          .select({ status: payments.status, claimCircleTxId: payments.claimCircleTxId })
          .from(payments)
          .where(eq(payments.id, paymentId));
        if (pre?.status === "held" && pre.claimCircleTxId) {
          await syncRelays(database, trackingDeps(mode), mode, { paymentId });
        }
      }
      await submitRefunds(
        database,
        circleRelayRailForMode(mode),
        escrows,
        undefined,
        { ...(paymentId ? { paymentId } : {}), networkMode: mode },
      );

      if (paymentId) {
        const [row] = await database
          .select({ status: payments.status, refundCircleTxId: payments.refundCircleTxId })
          .from(payments)
          .where(eq(payments.id, paymentId));
        if (row?.status === "held" && row.refundCircleTxId) {
          await waitForCircleTxConfirmed(row.refundCircleTxId, opts?.confirmWaitMs ?? 90_000, mode).catch(() => {});
        }
      }

      await syncRelays(database, trackingDeps(mode), mode, paymentId ? { paymentId } : undefined);
    }
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error("submitAndSettleRefund failed", {
      paymentId,
      error: message,
    });
    return { ok: false, error: message };
  }
}
