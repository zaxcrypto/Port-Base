import { randomUUID } from "node:crypto";
import { connection } from "next/server";
import { isAddress, zeroAddress, type Address } from "viem";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { cryptoTransfers } from "@/db/schema";
import { releaseArcDailySlot, reserveArcDailySlot } from "@/lib/arc-quota";
import { authEnv } from "@/lib/auth";
import { encodeErc20Transfer, sendCdpSponsoredCalls } from "@/lib/cdp";
import { BASE_MAINNET_USDC_ADDRESS, parseUsdc } from "@/lib/chain";
import {
  cctpChainsForMode,
  circleBlockchainForCctp,
  explorerTxUrl,
  nativeGasToUsdCents,
  type CctpChainId,
} from "@/lib/cctp";
import {
  circleWalletProvider,
  ensureCircleChainWallet,
} from "@/lib/circle";
import { findCryptoTransfer, runCryptoSend } from "@/lib/crypto-transfers";
import { fazerSendFeeBps } from "@/lib/fees";
import { verifyActionQuoteToken } from "@/lib/gas-oracle";
import { apiError, badRequest, guarded } from "@/lib/http";
import { verifyTwoFactorStepUp } from "@/lib/mfa";
import { networkModeFromRequest } from "@/lib/network-mode";
import {
  authorizeAndReserveSpend,
  releaseReservedSpend,
  spendFailureResponse,
} from "@/lib/outbound-spend";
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
import {
  isValidSolanaAddress,
  transferUsdcOnSolanaFromCircleWallet,
} from "@/lib/solana-cctp";
import { stepUpRp } from "@/lib/step-up";
import {
  deterministicEip3009Nonce,
  executeGaslessRouterSend,
} from "@/lib/usdc-auth";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { executeBaseAssetSend } from "@/lib/base-asset-send";
import { notifySafe } from "@/lib/notifications";
import { ensureWallet } from "@/lib/wallets";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const bodySchema = z.object({
  chain: z.enum(chainIds),
  to: z.string().trim().min(1),
  amount: z.string().min(1),
  token: z.string().trim().min(1).max(16).optional().default("USDC"),
  quoteToken: z.string().min(1).optional(),
  idempotencyKey: z.string().uuid().optional(),
  passkeyAssertion: z.string().min(1).optional(),
  password: z.string().min(1).optional(),
  onAnotherSite: z.boolean().optional(),
}).superRefine((v, ctx) => {
  // USDC stays at 6 decimals; ETH (18) and B20 stocks (8) get room - exact precision is
  // enforced per asset in executeBaseAssetSend, so over-precision fails here or there, never silently.
  if (!sendAmountOk(v.amount, v.token)) {
    ctx.addIssue({ code: "custom", path: ["amount"], message: "Invalid request" });
  }
});

export const maxDuration = 60;

export async function POST(request: Request) {
  return guarded("send/crypto", async () => {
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

    const limited = await limitRequest(`send-crypto:${user.id}`, 20);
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
        target: { kind: "crypto", to: parsed.data.to },
      });
    }

    const { chain, to, amount } = parsed.data;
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

    if (cfg.isSolana) {
      if (!isValidSolanaAddress(to)) {
        return apiError(400, "BAD_REQUEST", "Invalid Solana recipient address");
      }
    } else if (!isAddress(to) || to.toLowerCase() === zeroAddress) {
      return apiError(400, "BAD_REQUEST", "Invalid EVM recipient address");
    }

    const opIdempotencyKey = parsed.data.idempotencyKey ?? randomUUID();

    // Replay check before reserving Arc quota or relayer gas
    const replay = await findCryptoTransfer(db(), user.id, opIdempotencyKey, networkMode);
    if (
      replay &&
      (replay.tokenSymbol !== "USDC" || replay.tokenDecimals !== 6 ||
        replay.chain !== chain ||
        (cfg.isSolana ? replay.toAddress !== to : replay.toAddress.toLowerCase() !== to.toLowerCase()) ||
        replay.amountUnits !== amountUnits)
    ) {
      return apiError(409, "CONFLICT", "Idempotency key already used with different transfer parameters");
    }
    const replayReceipt = (txHash: string, feeMode: string, gasFeeUnits: bigint) => {
      return Response.json({
        txHash,
        explorerUrl: explorerTxUrl(chain, txHash, networkMode),
        chain,
        to,
        amount,
        feeMode,
        platformFeeBps: Number(fazerSendFeeBps(networkMode, chain)),
        sourceGasFeeUnits: gasFeeUnits.toString(),
      });
    };
    if (replay?.status === "completed" && replay.txHash) {
      return replayReceipt(replay.txHash, replay.feeMode, replay.gasFeeUnits);
    }
    if (replay?.status === "pending") {
      return apiError(409, "CONFLICT", "This payment is already being sent");
    }
    if (replay?.status === "failed") {
      return apiError(409, "CONFLICT", "This payment didn't go through. Start a new one.");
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

    const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode });
    const sourceWallet =
      chain === "arc"
        ? { id: wallet.circleWalletId, address: wallet.address }
        : await ensureCircleChainWallet(user.id, wallet.address, circleBlockchainForCctp(chain, networkMode), networkMode);
    if (!sourceWallet) {
      return apiError(400, "BAD_REQUEST", "That chain is not available on this network");
    }

    if (sourceWallet.address.toLowerCase() === to.toLowerCase()) {
      return apiError(400, "BAD_REQUEST", "Cannot send to your own wallet address on the same network");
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
mode: "crypto",
      chain,
      senderAddress: sourceWallet.address,
      recipientAddress: to,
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
      kind: "crypto_send",
      idempotencyKey: opIdempotencyKey,
      reservedWei: estimatedRelayerWei > 0n ? estimatedRelayerWei : 60_000_000_000_000n,
      networkMode,
    });
    if (!gasRes.ok) {
      await releaseArc();
      return apiError(503, "SERVICE_UNAVAILABLE", SENDING_UNAVAILABLE_MESSAGE);
    }

    let broadcasted = false;
    let outcome;
    try {
      outcome = await runCryptoSend(
        db(),
        {
          userId: user.id,
networkMode,
idempotencyKey: opIdempotencyKey,
          chain,
          fromAddress: sourceWallet.address,
          toAddress: to,
          amountUnits,
          recipientUnits,
          walletDebitUnits,
          feeUnits: totalFeeUnits,
          gasFeeUnits,
          platformFeeUnits,
          feeMode: quote.feeMode,
        },
        {
          reserve: () =>
            authorizeAndReserveSpend(db(), {
              userId: user.id,
              networkMode,
              scope: "external",
              kind: "crypto_send",
              chain,
              recipient: to,
              amountUnits: walletDebitUnits,
              idempotencyKey: opIdempotencyKey,
              approval: {
                passkeyAssertion: parsed.data.passkeyAssertion,
                password: parsed.data.password,
                verifiedMfaMethod: mfa.method,
              },
              alwaysPasskey: Boolean(parsed.data.onAnotherSite),
              rp: stepUpRp(authEnv().BETTER_AUTH_URL),
            }),
          release: async (dayUtc) => {
            await releaseReservedSpend(db(), user.id, walletDebitUnits, dayUtc, networkMode).catch(() => {});
            if (!broadcasted) {
              await releaseRelayerGas(gasRes.reservationId).catch(() => {});
              await releaseArc();
            }
          },
          send: async (transferRowId) => {
            if (networkMode === "mainnet") {
              const res = await sendCdpSponsoredCalls({
                userId: user.id,
                trackAssetConfirmation: true,
                calls: [
                  { to: BASE_MAINNET_USDC_ADDRESS, data: encodeErc20Transfer(to as Address, recipientUnits) },
                  ...(totalFeeUnits > 0n && quote.treasuryAddress
                    ? [{ to: BASE_MAINNET_USDC_ADDRESS, data: encodeErc20Transfer(quote.treasuryAddress as Address, totalFeeUnits) }]
                    : []),
                ],
                reimbursementUnits: totalFeeUnits > 0n && quote.treasuryAddress ? totalFeeUnits : 0n,
                onUserOpHash: async (userOpHash) => {
                  broadcasted = true;
                  await db()
                    .update(cryptoTransfers)
                    .set({ txHash: userOpHash })
                    .where(eq(cryptoTransfers.id, transferRowId));
                },
              });
              broadcasted = true;
              await consumeRelayerGas(gasRes.reservationId, { actualWei: estimatedRelayerWei }).catch(() => {});
              return { txHash: res.txHash, sponsoredGasCents: 0 };
            }
            if (cfg.isSolana) {
              const res = await transferUsdcOnSolanaFromCircleWallet({
                walletId: sourceWallet.id,
                ownerAddress: sourceWallet.address,
                recipientAddress: to,
                amountUnits: recipientUnits,
networkMode,
feeParams:
                  totalFeeUnits > 0n && quote.treasuryAddress
                    ? { treasuryOwner: quote.treasuryAddress, feeUnits: totalFeeUnits }
                    : undefined,
              });
              broadcasted = true;
              await consumeRelayerGas(gasRes.reservationId, { actualWei: estimatedRelayerWei }).catch(() => {});
              return { txHash: res.txHash, sponsoredGasCents: 0 };
            }

            if (!cfg.gaslessRouter) {
              throw new Error(`Missing gasless router configuration for ${cfg.name}`);
            }
            const nonce = deterministicEip3009Nonce("crypto-send", user.id, opIdempotencyKey);
            const res = await executeGaslessRouterSend({
              chain,
              walletId: sourceWallet.id,
              from: sourceWallet.address as Address,
              to: to as Address,
              router: cfg.gaslessRouter,
              recipientUnits,
              feeUnits: totalFeeUnits,
              nonce,
networkMode,
});
            broadcasted = true;
            const actualCents = await nativeGasToUsdCents(chain, res.costWei, networkMode).catch(() => 0);
            await consumeRelayerGas(gasRes.reservationId, {
              actualWei: res.costWei,
              actualCostCents: actualCents,
            }).catch(() => {});
            return {
              txHash: res.txHash,
              sponsoredGasCents: quote.arcSponsoredFree ? actualCents : 0,
            };
          },
        },
      );
    } catch (err) {
      if (!broadcasted) {
        await releaseRelayerGas(gasRes.reservationId).catch(() => {});
        await releaseArc();
      }
      return apiError(400, "BAD_REQUEST", sanitizeUserFacingTxError(err, cfg.shortName));
    }

    if (outcome.kind === "conflict" || outcome.kind === "replay") {
      await releaseRelayerGas(gasRes.reservationId).catch(() => {});
      await releaseArc();
      if (outcome.kind === "conflict") return apiError(409, "CONFLICT", "Idempotency key already used with different transfer parameters");
      return replayReceipt(outcome.txHash, outcome.feeMode, outcome.gasFeeUnits);
    }
    if (outcome.kind === "denied") {
      await releaseRelayerGas(gasRes.reservationId).catch(() => {});
      await releaseArc();
      return spendFailureResponse(outcome.spend);
    }
    if (outcome.kind === "pending_confirmation") {
      await consumeRelayerGas(gasRes.reservationId, { actualWei: estimatedRelayerWei }).catch(() => {});
      return Response.json(
        {
          status: "pending_confirmation",
          userOpHash: outcome.userOpHash,
          txHash: outcome.userOpHash,
          chain,
          to,
          amount,
          feeMode: quote.feeMode,
          walletDebitUsdc: quote.walletDebitUsdc,
          recipientReceiveUsdc: quote.recipientReceiveUsdc,
          totalFeeUsdc: quote.totalFeeUsdc,
          sourceGasFeeUsdc: quote.sourceGasFeeUsdc,
          platformFeeUsdc: quote.platformFeeUsdc,
          platformFeeBps: quote.platformFeeBps,
          sourceGasFeeUnits: quote.sourceGasFeeUnits,
          message: "Transfer submitted on Base and still confirming on-chain. Check Activity before retrying.",
        },
        { status: 202 },
      );
    }
    if (outcome.kind === "pending") {
      await releaseRelayerGas(gasRes.reservationId).catch(() => {});
      await releaseArc();
      return apiError(409, "CONFLICT", "This payment is already being sent");
    }
    if (outcome.kind === "failed") {
      await releaseRelayerGas(gasRes.reservationId).catch(() => {});
      await releaseArc();
      return apiError(409, "CONFLICT", "This payment didn't go through. Start a new one.");
    }

    emitWalletBalanceEvent(user.id);
    if (networkMode === "mainnet") {
      await notifySafe(db(), {
        userId: user.id,
        networkMode,
        type: "payment",
        title: "Withdrawal Completed",
        body: `${amount} USDC sent on Base`,
        dedupeKey: `withdraw:${outcome.txHash}`,
        metadata: { category: "payment", actionUrl: "/activity", actionLabel: "View Activity", chain: "Base", status: "Completed" },
      });
    }

    return Response.json({
      txHash: outcome.txHash,
      explorerUrl: explorerTxUrl(chain, outcome.txHash, networkMode),
      chain,
      to,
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
