import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { connection } from "next/server";
import type { Address } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { fazerTransfers } from "@/db/schema";
import { releaseArcDailySlot, reserveArcDailySlot } from "@/lib/arc-quota";
import { authEnv } from "@/lib/auth";
import { BaseConfirmationPending } from "@/lib/base-confirmation";
import { encodeErc20Transfer, sendCdpSponsoredCalls } from "@/lib/cdp";
import { BASE_MAINNET_USDC_ADDRESS, formatUsdc, parseUsdc } from "@/lib/chain";
import {
  cctpChainsForMode,
  explorerTxUrl,
  nativeGasToUsdCents,
  type CctpChainId,
} from "@/lib/cctp";
import { fazerSendFeeBps } from "@/lib/fees";
import { verifyActionQuoteToken } from "@/lib/gas-oracle";
import { apiError, badRequest, guarded } from "@/lib/http";
import { verifyTwoFactorStepUp } from "@/lib/mfa";
import { networkModeFromRequest } from "@/lib/network-mode";
import { notifySafe } from "@/lib/notifications";
import {
  authorizeAndReserveSpend,
  releaseReservedSpend,
  spendFailureResponse,
} from "@/lib/outbound-spend";
import {
  canExposeWalletAddress,
  getOwnProfile,
  getPublicProfileByUsername,
  resolveUserChainWallet,
} from "@/lib/profiles";
import { log } from "@/lib/log";
import { limitRequest } from "@/lib/rate-limit";
import {
  consumeRelayerGas,
  releaseRelayerGas,
  reserveRelayerGas,
  sanitizeUserFacingTxError,
} from "@/lib/relayer-engine";
import { sendAmountOk } from "@/lib/send-amount";
import { evaluateSendQuote, SENDING_UNAVAILABLE_MESSAGE } from "@/lib/send-quote";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { requireMainnetBetaAccess } from "@/lib/beta-access";
import { transferUsdcOnSolanaFromCircleWallet } from "@/lib/solana-cctp";
import { stepUpRp } from "@/lib/step-up";
import {
  deterministicEip3009Nonce,
  executeGaslessRouterSend,
} from "@/lib/usdc-auth";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { executeBaseAssetSend } from "@/lib/base-asset-send";
import { notifyUserEmail, renderIncomingDepositEmail, renderPaymentSentEmail } from "@/lib/transactional-emails";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const bodySchema = z.object({
  recipientUsername: z.string().trim().min(1).max(32),
  chain: z.enum(chainIds),
  amount: z.string().min(1),
  token: z.string().trim().min(1).max(16).optional().default("USDC"),
  quoteToken: z.string().min(1).optional(),
  idempotencyKey: z.string().uuid().optional(),
  passkeyAssertion: z.string().min(1).optional(),
  password: z.string().min(1).optional(),
  onAnotherSite: z.boolean().optional(),
}).superRefine((v, ctx) => {
  // Same rule as /api/send/crypto: USDC stays at 6 decimals, stock/ETH amounts get room.
  if (!sendAmountOk(v.amount, v.token)) {
    ctx.addIssue({ code: "custom", path: ["amount"], message: "Invalid request" });
  }
});

/**
 * POST /api/send/fazer
 * Gaslessly sends USDC across all 9 supported chains to another Fazer user's bound Circle wallet,
 * enforcing Arc 50/day free quota, dynamic fee mode on non-Arc chains, spend limits, and idempotency.
 */
export const maxDuration = 60;

export async function POST(request: Request) {
  return guarded("send/fazer", async () => {
    await connection();
    const networkMode = networkModeFromRequest(request);
    const user = await requireUser();
    if (user instanceof Response) return user;
    // Mainnet outbound transfers stay closed during private beta until an invite code passes;
    // testnet sends are open to every signed-in user.
    if (networkMode === "mainnet") {
      const betaBlock = await requireMainnetBetaAccess(db(), user);
      if (betaBlock) return betaBlock;
    }
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const limited = await limitRequest(`send-fazer:${user.id}`, 20);
    if (limited) return limited;

    const raw = await request.json().catch(() => null);
    // Direct sends carry no escrow-only controls: a password/privacy/expiry flag the sender
    // believes is set but this rail cannot honor must never be silently stripped by the schema.
    if (raw && typeof raw === "object") {
      const escrowOnly = ["claimPassword", "claimPasswordHash", "isPrivate", "replyClaim", "refundDays"].find(
        (key) => (raw as Record<string, unknown>)[key] !== undefined,
      );
      if (escrowOnly) {
        return apiError(400, "BAD_REQUEST", `${escrowOnly} does not apply to direct sends - they are always immediate wallet-to-wallet transfers.`);
      }
    }
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    const mfa = await verifyTwoFactorStepUp(request, {
      userId: user.id,
      actionScope: "send",
      isInternal: true,
      bodyStepUpToken: typeof (raw as { stepUpToken?: unknown } | null)?.stepUpToken === "string"
        ? (raw as { stepUpToken: string }).stepUpToken
        : undefined,
    });
    if (!mfa.ok) return mfa.response;

    const requestedToken = parsed.data.token.toUpperCase();
    if (requestedToken !== "USDC") {
      return await executeBaseAssetSend({
        userId: user.id,
        networkMode,
        tokenSymbol: requestedToken,
        amountInput: parsed.data.amount,
        idempotencyKeyInput: parsed.data.idempotencyKey,
        passkeyAssertion: parsed.data.passkeyAssertion,
        password: parsed.data.password,
        verifiedMfaMethod: mfa.method,
        onAnotherSite: Boolean(parsed.data.onAnotherSite),
        target: { kind: "fazer", recipientUsername: parsed.data.recipientUsername },
      });
    }

    const { recipientUsername, chain, amount } = parsed.data;
    const cfg = cctpChainsForMode(networkMode)[chain];
    if (!cfg) {
      return apiError(400, "BAD_REQUEST", `Unsupported network ${chain}`);
    }
    if (networkMode === "mainnet" && chain !== "base") {
      return apiError(400, "BAD_REQUEST", "Only Base is enabled on Mainnet");
    }

    const amountUnits = parseUsdc(amount);
    if (amountUnits <= 0n) {
      return apiError(400, "BAD_REQUEST", "Amount must be greater than zero");
    }

    const recipient = await getPublicProfileByUsername(db(), recipientUsername);
    // A recipient's wallet address only leaves this API when they publish it: private profiles and
    // private wallets strip it from every response, including idempotent replays.
    const recipientAddressVisible = canExposeWalletAddress(recipient);
    if (!recipient) {
      return apiError(404, "NOT_FOUND", "No Fazer user found with that ID");
    }
    if (recipient.userId === user.id) {
      return apiError(400, "BAD_REQUEST", "Cannot send to your own Fazer ID");
    }

    const opIdempotencyKey = parsed.data.idempotencyKey ?? randomUUID();

    // Idempotency replay check before reserving quotas, spend, or relayer gas
    const [existing] = await db()
      .select()
      .from(fazerTransfers)
      .where(
        and(
          eq(fazerTransfers.senderUserId, user.id),
          eq(fazerTransfers.networkMode, networkMode),
          eq(fazerTransfers.idempotencyKey, opIdempotencyKey),
        ),
      )
      .limit(1);

    if (existing) {
      if (
        existing.recipientUserId !== recipient.userId ||
        existing.tokenSymbol !== "USDC" || existing.tokenDecimals !== 6 ||
        existing.recipientUsername !== recipient.username ||
        existing.chain !== chain ||
        existing.amountUnits !== amountUnits
      ) {
        return apiError(409, "CONFLICT", "Idempotency key was already used for a different transfer");
      }
      if (existing.status === "completed" && existing.txHash) {
        return Response.json({
          txHash: existing.txHash,
          explorerUrl: explorerTxUrl(chain, existing.txHash, networkMode),
          chain,
          recipientUsername: existing.recipientUsername,
          ...(recipientAddressVisible ? { recipientAddress: existing.recipientAddress } : {}),
          amount,
          feeMode: existing.feeMode,
          platformFeeBps: Number(fazerSendFeeBps(networkMode, chain)),
          sourceGasFeeUnits: existing.gasFeeUnits.toString(),
        });
      }
      if (existing.status === "pending") {
        return apiError(409, "CONFLICT", "Transfer is already in progress");
      }
      return apiError(409, "CONFLICT", "Previous transfer with this key failed");
    }

    let expiredQuoteFeeUnits: bigint | undefined;
    if (parsed.data.quoteToken) {
      const verified = verifyActionQuoteToken(parsed.data.quoteToken, {
        userId: user.id,
        networkMode,
        action: "send",
        sourceChain: chain,
        destChain: chain,
        inputAmountUnits: amountUnits,
      });
      // Allow aged quotes to proceed using the fresh live quote computed below; only reject tampered tokens.
      if (!verified.ok && verified.code !== "QUOTE_EXPIRED") {
        return apiError(409, "CONFLICT", verified.message);
      }
      if (!verified.ok && verified.code === "QUOTE_EXPIRED") {
        expiredQuoteFeeUnits = verified.quotedFeeUnits;
      }
    }

    const [sourceWallet, destWallet] = await Promise.all([
      resolveUserChainWallet(db(), user.id, chain, networkMode),
      resolveUserChainWallet(db(), recipient.userId, chain, networkMode),
    ]);

    if (sourceWallet.address.toLowerCase() === destWallet.address.toLowerCase()) {
      return apiError(400, "BAD_REQUEST", "Cannot send to the same wallet address");
    }

    let reservedArcDay: string | null = null;
    let arcSponsoredThisTx = true;
    if (chain === "arc") {
      const slot = await reserveArcDailySlot(db(), user.id, undefined, undefined, networkMode);
      arcSponsoredThisTx = slot.sponsored;
      if (slot.sponsored) {
        reservedArcDay = slot.dayUtc;
      }
    }

    const releaseArc = async () => {
      if (reservedArcDay) {
        await releaseArcDailySlot(db(), user.id, reservedArcDay, undefined, networkMode).catch(() => {});
        reservedArcDay = null;
      }
    };

    const quote = await evaluateSendQuote({
      userId: user.id,
      networkMode,
      mode: "fazer",
      chain,
      senderAddress: sourceWallet.address,
      recipientAddress: destWallet.address,
      inputAmountUnits: amountUnits,
      ...(chain === "arc" ? { overrideArcFreeAvailable: arcSponsoredThisTx } : {}),
    });

    if (!quote.canExecute) {
      await releaseArc();
      const status = quote.blockCode === "SPONSOR_UNAVAILABLE" || quote.blockCode === "SERVICE_UNAVAILABLE" ? 503 : 400;
      const code = quote.blockCode === "INSUFFICIENT_BALANCE" ? "INSUFFICIENT_BALANCE" : "BAD_REQUEST";
      return apiError(status, code, quote.blockMessage ?? `Cannot execute transfer on ${cfg.name}`);
    }

    // An expired quote must never execute at a higher fee than the user confirmed.
    if (expiredQuoteFeeUnits !== undefined && BigInt(quote.totalFeeUnits) > expiredQuoteFeeUnits) {
      await releaseArc();
      return apiError(409, "QUOTE_EXPIRED", "Quote expired and the network fee increased. Please review the updated quote.");
    }

    const walletDebitUnits = BigInt(quote.walletDebitUnits);
    const recipientUnits = BigInt(quote.recipientReceiveUnits);
    const totalFeeUnits = BigInt(quote.totalFeeUnits);
    const gasFeeUnits = BigInt(quote.sourceGasFeeUnits);
    const platformFeeUnits = BigInt(quote.platformFeeUnits);
    const estimatedRelayerWei = BigInt(quote.estimatedRelayerGasWei);

    const gasRes = await reserveRelayerGas({
      chainId: chain,
      userId: user.id,
      kind: "fazer_send",
      idempotencyKey: opIdempotencyKey,
      reservedWei: estimatedRelayerWei > 0n ? estimatedRelayerWei : 60_000_000_000_000n,
      networkMode,
    });
    if (!gasRes.ok) {
      await releaseArc();
      return apiError(503, "SERVICE_UNAVAILABLE", SENDING_UNAVAILABLE_MESSAGE);
    }

    const spend = await authorizeAndReserveSpend(db(), {
      userId: user.id,
      networkMode,
      scope: "external",
      kind: "fazer_send",
      chain,
      recipient: recipient.username,
      amountUnits: walletDebitUnits,
      idempotencyKey: opIdempotencyKey,
      approval: {
        passkeyAssertion: parsed.data.passkeyAssertion,
        password: parsed.data.password,
        verifiedMfaMethod: mfa.method,
      },
      alwaysPasskey: Boolean(parsed.data.onAnotherSite),
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    });
    if (!spend.ok) {
      await releaseRelayerGas(gasRes.reservationId).catch(() => {});
      await releaseArc();
      return spendFailureResponse(spend);
    }

    let transferRowId: string;
    try {
      const [inserted] = await db()
        .insert(fazerTransfers)
        .values({
          senderUserId: user.id,
          recipientUserId: recipient.userId,
          networkMode,
          recipientUsername: recipient.username,
          idempotencyKey: opIdempotencyKey,
          chain,
          senderAddress: sourceWallet.address,
          recipientAddress: destWallet.address,
          amountUnits,
          recipientUnits,
          walletDebitUnits,
          feeUnits: totalFeeUnits,
          gasFeeUnits,
          platformFeeUnits,
          feeMode: quote.feeMode,
          status: "pending",
        })
        .returning({ id: fazerTransfers.id });
      transferRowId = inserted.id;
    } catch (err) {
      if (spend.reserved) {
        await releaseReservedSpend(db(), user.id, walletDebitUnits, spend.dayUtc, networkMode).catch(() => {});
      }
      await releaseRelayerGas(gasRes.reservationId).catch(() => {});
      await releaseArc();
      const pgCode =
        (err as { code?: string; cause?: { code?: string } })?.code ??
        (err as { cause?: { code?: string } })?.cause?.code;
      if (pgCode === "23505") {
        return apiError(409, "CONFLICT", "Transfer is already in progress");
      }
      throw err;
    }

    let txHash = "";
    let broadcasted = false;
    try {
      if (networkMode === "mainnet") {
        const res = await sendCdpSponsoredCalls({
          userId: user.id,
          trackAssetConfirmation: true,
          calls: [
            { to: BASE_MAINNET_USDC_ADDRESS, data: encodeErc20Transfer(destWallet.address as Address, recipientUnits) },
            ...(totalFeeUnits > 0n && quote.treasuryAddress
              ? [{ to: BASE_MAINNET_USDC_ADDRESS, data: encodeErc20Transfer(quote.treasuryAddress as Address, totalFeeUnits) }]
              : []),
          ],
          reimbursementUnits: totalFeeUnits > 0n && quote.treasuryAddress ? totalFeeUnits : 0n,
          onUserOpHash: async (userOpHash) => {
            broadcasted = true;
            txHash = userOpHash;
            await db()
              .update(fazerTransfers)
              .set({ txHash: userOpHash })
              .where(eq(fazerTransfers.id, transferRowId));
          },
        });
        txHash = res.txHash;
        broadcasted = true;
        await consumeRelayerGas(gasRes.reservationId, { actualWei: estimatedRelayerWei }).catch(() => {});
      } else if (cfg.isSolana) {
        const res = await transferUsdcOnSolanaFromCircleWallet({
          walletId: sourceWallet.circleWalletId,
          ownerAddress: sourceWallet.address,
          recipientAddress: destWallet.address,
          amountUnits: recipientUnits,
          networkMode,
          feeParams:
            totalFeeUnits > 0n && quote.treasuryAddress
              ? { treasuryOwner: quote.treasuryAddress, feeUnits: totalFeeUnits }
              : undefined,
        });
        txHash = res.txHash;
        broadcasted = true;
        await consumeRelayerGas(gasRes.reservationId, { actualWei: estimatedRelayerWei }).catch(() => {});
      } else {
        if (!cfg.gaslessRouter) {
          throw new Error(`Missing gasless router configuration for ${cfg.name}`);
        }
        const nonce = deterministicEip3009Nonce("fazer-send", user.id, opIdempotencyKey);
        const res = await executeGaslessRouterSend({
          chain,
          walletId: sourceWallet.circleWalletId,
          from: sourceWallet.address as Address,
          to: destWallet.address as Address,
          router: cfg.gaslessRouter,
          recipientUnits,
          feeUnits: totalFeeUnits,
          nonce,
          networkMode,
          onTxHash: (hash) => {
            broadcasted = true;
            txHash = hash;
          },
        });
        txHash = res.txHash;
        broadcasted = true;
        await consumeRelayerGas(gasRes.reservationId, { actualWei: res.costWei }).catch(() => {});
        void nativeGasToUsdCents(chain, res.costWei, networkMode)
          .then((actualCostCents) =>
            consumeRelayerGas(gasRes.reservationId, { actualCostCents }),
          )
          .catch(() => {});
      }

      await db()
        .update(fazerTransfers)
        .set({ status: "completed", txHash })
        .where(eq(fazerTransfers.id, transferRowId));
    } catch (err) {
      if (err instanceof BaseConfirmationPending) {
        await consumeRelayerGas(gasRes.reservationId, { actualWei: estimatedRelayerWei }).catch(() => {});
        return Response.json(
          {
            status: "pending_confirmation",
            userOpHash: err.userOpHash,
            txHash: err.userOpHash,
            chain,
            amount,
            feeMode: quote.feeMode,
            walletDebitUsdc: quote.walletDebitUsdc,
            recipientReceiveUsdc: quote.recipientReceiveUsdc,
            totalFeeUsdc: quote.totalFeeUsdc,
            message: "Transfer submitted on Base and still confirming on-chain. Check Activity before retrying.",
          },
          { status: 202 },
        );
      }
      const friendly = sanitizeUserFacingTxError(err, cfg.shortName);
      if (!broadcasted) {
        if (spend.reserved) {
          await releaseReservedSpend(db(), user.id, walletDebitUnits, spend.dayUtc, networkMode).catch(() => {});
        }
        await releaseRelayerGas(gasRes.reservationId).catch(() => {});
        await releaseArc();
        await db()
          .update(fazerTransfers)
          .set({
            status: "failed",
            errorMessage: friendly,
          })
          .where(eq(fazerTransfers.id, transferRowId))
          .catch(() => {});
        return apiError(400, "BAD_REQUEST", friendly);
      }

      // After broadcast the transfer may already be irreversible on-chain. Never release the user's
      // spend reservation or mark the row failed here; reconciliation must use the chain as truth.
      log.error("fazer transfer post-broadcast accounting failure", {
        transferRowId,
        txHash,
        chain,
        error: err instanceof Error ? err.message : String(err),
      });
      return apiError(500, "INTERNAL", "Transfer was broadcast but confirmation is still being reconciled");
    }

    emitWalletBalanceEvent(user.id);
    emitWalletBalanceEvent(recipient.userId);

    const senderProfile = await getOwnProfile(db(), user.id).catch(() => null);
    await notifySafe(db(), {
      userId: recipient.userId,
      networkMode,
      type: "payment",
      title: "USDC Received",
      body: `Received ${formatUsdc(recipientUnits)} USDC${senderProfile?.username ? ` from @${senderProfile.username}` : ""} on ${cfg.name}.`,
      dedupeKey: `fazer-transfer:received:${transferRowId}`,
      metadata: {
        category: "payment",
        actionUrl: "/activity",
        actionLabel: "View Activity",
        sender: senderProfile
          ? {
              userId: user.id,
              name: senderProfile.displayName || senderProfile.username || "Fazer user",
              username: senderProfile.username,
              avatarUrl: senderProfile.avatarUrl ?? null,
            }
          : null,
        chain: cfg.name,
        amountUsdc: formatUsdc(recipientUnits),
        status: "Completed",
      },
    });

    if (networkMode === "mainnet") {
      notifyUserEmail(db(), user.id, renderPaymentSentEmail({ amount, token: "USDC", recipient: `@${recipient.username}`, txHash }));
      notifyUserEmail(db(), recipient.userId, renderIncomingDepositEmail({ amount: formatUsdc(recipientUnits), token: "USDC", fromAddress: sourceWallet.address, txHash }));
    }

    return Response.json({
      txHash,
      explorerUrl: explorerTxUrl(chain, txHash, networkMode),
      chain,
      recipientUsername: recipient.username,
      ...(recipientAddressVisible ? { recipientAddress: destWallet.address } : {}),
      amount,
      feeMode: quote.feeMode,
      walletDebitUsdc: quote.walletDebitUsdc,
      recipientReceiveUsdc: quote.recipientReceiveUsdc,
      totalFeeUsdc: quote.totalFeeUsdc,
      sourceGasFeeUsdc: quote.sourceGasFeeUsdc,
      platformFeeUsdc: quote.platformFeeUsdc,
      platformFeeBps: quote.platformFeeBps,
      sourceGasFeeUnits: quote.sourceGasFeeUnits,
    });
  });
}
