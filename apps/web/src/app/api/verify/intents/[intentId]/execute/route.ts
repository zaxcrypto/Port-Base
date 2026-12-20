import { after, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { wallets } from "@/db/schema";
import { parseUnits, type Address } from "viem";
import { releaseArcDailySlot, reserveArcDailySlot } from "@/lib/arc-quota";
import { authEnv } from "@/lib/auth";
import { primaryChainIdForMode, parseUsdc } from "@/lib/chain";
import { processAndSyncPayment } from "@/lib/claim-bridge";
import { fazerFee } from "@/lib/fees";
import { txUrl } from "@/lib/explorer";
import { apiError, badRequest, guarded } from "@/lib/http";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { EnvironmentConfigError } from "@/lib/env";
import { verifyMfaPasskeyAssertion } from "@/lib/mfa-passkey";
import { networkModeFromRequest } from "@/lib/network-mode";
import { createPayment, toPaymentResponse } from "@/lib/payments";
import { verifyCurrentPin } from "@/lib/payment-pin";
import type { Platform } from "@/lib/platforms";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { sendAssetForSymbol } from "@/lib/send-asset-options";
import { envelopeUnitPriceUsd, PriceUnavailableError } from "@/lib/spend-pricing";
import { paymentView, sendDeps } from "@/lib/send-deps";
import { sendErrorResponse } from "@/lib/send-errors";
import { evaluateSendQuote } from "@/lib/send-quote";
import { refreshSessionFreshness, requireSession } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";
import {
  claimPendingIntentAtomically, getVerificationIntentForOwner, markIntentFailed,
  matchesIntentQuote, refreshVerificationIntentSettlement, verificationIntentActionScope,
} from "@/lib/verification-intents";

const bodySchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("pin"), pin: z.string().regex(/^\d{6}$/), claimPassword: z.string().min(8).max(128).optional() }),
  z.object({
    method: z.literal("passkey"),
    assertion: z.union([z.string().min(1), z.record(z.string(), z.unknown())]),
    claimPassword: z.string().min(8).max(128).optional(),
  }),
]);

export async function POST(request: Request, { params }: { params: Promise<{ intentId: string }> }) {
  return guarded("verify/intents:execute", async () => {
    await connection();
    const [authSession, ipLimited, rawBody, { intentId }] = await Promise.all([
      requireSession(),
      limitRequest(`verify-intent-exec-ip:${clientIp(request.headers)}`, 30, 15 * 60 * 1000),
      request.json().catch(() => null),
      params,
    ]);
    if (authSession instanceof Response) return authSession;
    if (ipLimited) return ipLimited;
    const parsed = bodySchema.safeParse(rawBody);
    if (!parsed.success) return badRequest(parsed.error);
    const user = authSession.user;
    const requestMode = networkModeFromRequest(request);
    const database = db();
    const [limited, existing] = await Promise.all([
      limitRequest(`verify-intent-exec:${user.id}`, 15, 15 * 60 * 1000),
      getVerificationIntentForOwner(database, { intentId, userId: user.id }),
    ]);
    if (limited) return limited;
    // Executing an intent moves money, so a locked session stays out of it like every other
    // money-moving route. The unlock cookie is SameSite=None, so a legitimately unlocked user
    // inside the extension's cross-site frame still passes with the same lease. The check runs
    // before the intent lookup so a locked session cannot even probe intent existence.
    const lockBlock = await requireAppLockReadAccess(database, request, user.id);
    if (lockBlock) return lockBlock;
    if (!existing) return apiError(404, "NOT_FOUND", "Verification intent not found.");
    if (existing.intent.status === "expired") return apiError(410, "INTENT_EXPIRED", "Verification intent expired.");
    if (existing.intent.status !== "pending") return apiError(409, "INTENT_NOT_PENDING", "Verification intent is no longer pending.");
    if (existing.intent.networkMode !== requestMode) return apiError(409, "NETWORK_MODE_MISMATCH", "Payment belongs to a different network mode");

    if (parsed.data.method === "pin") {
      const pin = await verifyCurrentPin(database, { userId: user.id, pin: parsed.data.pin });
      if (!pin.ok) {
        const res = apiError(
          pin.reason === "locked" ? 429 : 403,
          pin.reason === "locked" ? "PIN_LOCKED" : "PIN_INVALID",
          pin.message,
        );
        if (pin.reason === "locked") {
          const retryAfter = pin.lockedUntil
            ? Math.max(1, Math.ceil((pin.lockedUntil.getTime() - Date.now()) / 1000))
            : 900;
          res.headers.set("retry-after", String(retryAfter));
        }
        return res;
      }
    } else {
      const passkey = await verifyMfaPasskeyAssertion(database, {
        userId: user.id, mode: "step-up", actionScope: verificationIntentActionScope(existing.intent),
        assertion: parsed.data.assertion, rp: stepUpRp(authEnv().BETTER_AUTH_URL),
      });
      if (!passkey.ok) return apiError(401, "PASSKEY_INVALID", "Passkey verification failed. Please try again.");
    }
    const [, claimed] = await Promise.all([
      refreshSessionFreshness(database, authSession.session.id).catch(() => {}),
      claimPendingIntentAtomically(database, { intentId, userId: user.id }),
    ]);
    if (!claimed.ok) return apiError(409, "INTENT_ALREADY_USED", "Verification intent is expired, cancelled, or already used.");
    const intent = claimed.intent;
    const mode = intent.networkMode;
    let reservedArcDay: string | null = null;
    let creationAttempted = false;
    try {
      const [wallet] = await database.select({ address: wallets.address }).from(wallets).where(and(eq(wallets.userId, user.id), eq(wallets.networkMode, mode)));
      if (!wallet) {
        await markIntentFailed(database, { intentId, userId: user.id, errorMessage: "Wallet is unavailable." });
        return apiError(409, "NO_WALLET", "Wallet is unavailable.");
      }
      const slot = await reserveArcDailySlot(database, user.id, undefined, undefined, mode);
      reservedArcDay = slot.sponsored ? slot.dayUtc : null;
      // A non-USDC asset (mainnet only) replays the same deterministic fee arithmetic used at
      // intent creation and by createPayment; USDC keeps the live gas/fee re-quote.
      const asset = sendAssetForSymbol(intent.asset);
      if (intent.asset !== "USDC" && !asset) {
        if (reservedArcDay) await releaseArcDailySlot(database, user.id, reservedArcDay, undefined, mode);
        await markIntentFailed(database, { intentId, userId: user.id, errorMessage: "Payment asset is no longer supported. Create a new verification request." });
        return apiError(409, "QUOTE_UNAVAILABLE", "Payment asset is no longer supported. Create a new verification request.");
      }
      const deps = sendDeps(mode);
      const totalUnits = asset ? parseUnits(intent.amount, asset.decimals) : BigInt(intent.quotedDebitUnits);
      let extraGasFeeUnits = 0n;
      let platformFeeUnits = 0n;
      let spendEnvelopeUnits: bigint | undefined;
      let quote: { canExecute: boolean; totalFeeUnits: string; walletDebitUnits: string; recipientReceiveUnits: string };
      if (!asset) {
        const evaluated = await evaluateSendQuote({
          userId: user.id, mode: "social", chain: primaryChainIdForMode(mode), senderAddress: wallet.address,
          inputAmountUnits: parseUsdc(intent.amount), overrideArcFreeAvailable: slot.sponsored,
          networkMode: mode,
        });
        platformFeeUnits = BigInt(evaluated.platformFeeUnits);
        extraGasFeeUnits = BigInt(evaluated.totalFeeUnits) - platformFeeUnits;
        quote = evaluated;
      } else {
        const fee = fazerFee(totalUnits, mode);
        platformFeeUnits = fee;
        quote = {
          canExecute: true,
          totalFeeUnits: fee.toString(),
          walletDebitUnits: totalUnits.toString(),
          recipientReceiveUnits: (totalUnits - fee).toString(),
        };
        // Stale-balance check against the SAME asset the intent was approved for.
        const balance = await deps.balanceOfAsset?.(wallet.address as Address, asset.tokenAddress).catch(() => null);
        if (balance === null || balance === undefined || balance < totalUnits) {
          if (reservedArcDay) await releaseArcDailySlot(database, user.id, reservedArcDay, undefined, mode);
          await markIntentFailed(database, { intentId, userId: user.id, errorMessage: `Insufficient ${asset.symbol} balance. Create a new verification request.` });
          return apiError(409, "QUOTE_UNAVAILABLE", `Insufficient ${asset.symbol} balance. Create a new verification request.`);
        }
        // The daily spend envelope is USDC-denominated: price the send into USDC exactly as
        // POST /api/send does (ETH at the shared spot cache, stocks at their reference price).
        let unitPriceUsd: number;
        try {
          unitPriceUsd = await envelopeUnitPriceUsd(asset.symbol);
        } catch (err) {
          if (err instanceof PriceUnavailableError) {
            if (reservedArcDay) await releaseArcDailySlot(database, user.id, reservedArcDay, undefined, mode);
            return apiError(503, "SERVICE_UNAVAILABLE", "Price unavailable, try again");
          }
          throw err;
        }
        spendEnvelopeUnits = parseUnits((Number(intent.amount) * unitPriceUsd).toFixed(6), 6);
      }
      if (!matchesIntentQuote(intent, quote) || extraGasFeeUnits < 0n) {
        if (reservedArcDay) await releaseArcDailySlot(database, user.id, reservedArcDay, undefined, mode);
        await markIntentFailed(database, { intentId, userId: user.id, errorMessage: "Payment quote changed. Create a new verification request." });
        return apiError(409, "QUOTE_CHANGED", "Payment quote changed. Review a new quote before approving.");
      }
      creationAttempted = true;
      const result = await createPayment(database, deps, {
        senderId: user.id, platform: intent.recipientPlatform as Platform, handle: intent.recipientHandleOrAddress,
        expectedAccountId: intent.recipientAccountId, totalUnits, extraGasFeeUnits, platformFeeUnits,
        ...(asset ? { asset, spendEnvelopeUnits } : {}),
        idempotencyKey: intent.idempotencyKey, refundDays: intent.refundDays, replyClaim: intent.replyClaim,
        claimPassword: parsed.data.claimPassword, isPrivate: intent.isPrivate,
        verifiedMfaMethod: parsed.data.method, onAnotherSite: false,
        networkMode: mode,
      });
      if (!result.ok) {
        if (reservedArcDay) await releaseArcDailySlot(database, user.id, reservedArcDay, undefined, mode);
        const refusalRes = sendErrorResponse(result, intent.recipientPlatform as Platform);
        const refusalBody = (await refusalRes.clone().json().catch(() => null)) as { error?: { message?: string } } | null;
        await markIntentFailed(database, {
          intentId,
          userId: user.id,
          errorMessage: refusalBody?.error?.message ?? "Payment could not be created. Review a new request.",
        });
        return refusalRes;
      }
      const rawPayment = result.payment;
      after(async () => {
        try {
          await processAndSyncPayment(database, rawPayment.id);
        } finally {
          await refreshVerificationIntentSettlement(database, { intentId, userId: user.id });
        }
      });
      await refreshVerificationIntentSettlement(database, { intentId, userId: user.id });
      const payment = toPaymentResponse(rawPayment, paymentView(user.id));
      const settledTxHash = payment.txHash && /^0x[0-9a-fA-F]{64}$/.test(payment.txHash) ? payment.txHash : null;
      return Response.json(
        {
          status: settledTxHash ? "executed" : "verifying",
          intentId,
          paymentId: payment.id,
          route: payment.route,
          txHash: settledTxHash,
          explorerUrl: settledTxHash ? txUrl(settledTxHash, intent.chain, mode) : null,
          claimUrl: payment.route === "escrow" ? payment.claimUrl : null,
          claimCode: payment.route === "escrow" ? (payment.claimCode ?? null) : null,
          recipientDmStatus: payment.route === "escrow" ? (payment.recipientDmStatus ?? null) : null,
          telegramShareUrl: payment.route === "escrow" ? (payment.telegramShareUrl ?? null) : null,
        },
        { status: settledTxHash ? 200 : 202, headers: { "Cache-Control": "private, no-store" } },
      );
    } catch (error) {
      if (!creationAttempted) {
        if (reservedArcDay) await releaseArcDailySlot(database, user.id, reservedArcDay, undefined, mode).catch(() => {});
        if (error instanceof EnvironmentConfigError) {
          const msg =
            error.mode === "mainnet"
              ? "Mainnet payments are not configured yet. Switch to Testnet Mode in Settings to continue."
              : "Testnet payments are not configured yet. Please try again shortly.";
          await markIntentFailed(database, { intentId, userId: user.id, errorMessage: msg });
          throw error;
        }
        await markIntentFailed(database, { intentId, userId: user.id, errorMessage: "Payment quote is unavailable. Create a new verification request." });
        return apiError(409, "QUOTE_UNAVAILABLE", "Payment quote is unavailable. Create a new verification request.");
      }
      await refreshVerificationIntentSettlement(database, { intentId, userId: user.id });
      return Response.json({ status: "verifying", intentId }, { status: 202, headers: { "Cache-Control": "private, no-store" } });
    }
  });
}
