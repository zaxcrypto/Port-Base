import { randomUUID } from "node:crypto";
import { and, eq, gt, like } from "drizzle-orm";
import { after } from "next/server";
import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { bridgeTransfers } from "@/db/schema";
import { releaseArcDailySlot, reserveArcDailySlot } from "@/lib/arc-quota";
import { authEnv } from "@/lib/auth";
import { parseUsdc } from "@/lib/chain";
import {
  deletePendingBridgeBurn,
  evaluateBridgeGasQuote,
  findBridgeTransferByKey,
  getBridgePolicySnapshot,
  insertPendingBridgeBurn,
  resolveBridgeTreasuryAddress,
  updateBridgeFeeTxHash,
  updatePendingBridgeBurnHash,
} from "@/lib/bridge-policy";
import { sweepPendingBridgeMints } from "@/lib/bridge-sweeper";
import { armChainSync } from "@/lib/chain-sync-jobs";
import {
  addressToBytes32,
  cctpChainsForMode,
  circleBlockchainForCctp,
  cctpForwardHookData,
  cctpForwardSolanaAtaHookData,
  explorerTxUrl,
  nativeGasToUsdCents,
  readChainBalances,
  type CctpChainId,
} from "@/lib/cctp";
import {
  circleWalletProvider,
  ensureCircleChainWallet,
} from "@/lib/circle";
import {
  estimateEvmActionGas,
  formatFeeUsdcDisplay,
  isQuoteSpikeWithinTolerance,
  signActionQuoteToken,
  verifyActionQuoteToken,
  type SignedQuoteTokenPayload,
} from "@/lib/gas-oracle";
import { apiError, badRequest, guarded } from "@/lib/http";
import { verifyTwoFactorStepUp } from "@/lib/mfa";
import { log } from "@/lib/log";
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
  withRelayerChainLock,
} from "@/lib/relayer-engine";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";
import {
  burnCctpFromSolanaCircleWallet,
  computeBpsCeiling,
  isValidSolanaAddress,
  solanaAddressToUsdcAtaBytes32,
} from "@/lib/solana-cctp";
import {
  buildDummyGaslessBridgeCalldata,
  deterministicEip3009Nonce,
  executeGaslessRouterBridge,
} from "@/lib/usdc-auth";
import { withUpstreamRetry } from "@/lib/upstream";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { ensureWallet } from "@/lib/wallets";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const burnSchema = z.object({
  sourceChain: z.enum(chainIds).default("arc"),
  destChain: z.enum(chainIds),
  amount: z.string().regex(/^\d+(\.\d{1,6})?$/, "Invalid USDC amount"),
  recipientAddress: z.string().trim().optional(),
  isManualClaim: z.boolean(),
  fastTransfer: z.boolean().default(true),
  quoteToken: z.string().min(1).optional(),
  idempotencyKey: z.string().uuid().optional(),
  passkeyAssertion: z.string().min(1).optional(),
  password: z.string().min(1).optional(),
  onAnotherSite: z.boolean().optional(),
});

function ndjsonResponse(lines: unknown[]): Response {
  const body = lines.map((l) => `${JSON.stringify(l)}\n`).join("");
  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}

async function handlePost(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;
  const mode = networkModeFromRequest(request);
  const chains = cctpChainsForMode(mode);

  const limited = await limitRequest(`bridge-burn:${user.id}`, 10);
  if (limited) return limited;

  const raw = await request.json().catch(() => null);
  const parsed = burnSchema.safeParse(raw);
  if (!parsed.success) return badRequest(parsed.error);
  const bodyStepUpToken =
    typeof (raw as { stepUpToken?: unknown } | null)?.stepUpToken === "string"
      ? (raw as { stepUpToken: string }).stepUpToken
      : undefined;

  const { sourceChain, destChain, amount, recipientAddress, isManualClaim, fastTransfer } = parsed.data;
  if (destChain === sourceChain) {
    return apiError(400, "BAD_REQUEST", "Source and destination chains must be different");
  }

  let validatedExternalRecipient: string | null = null;
  if (recipientAddress) {
    if (destChain === "solana") {
      if (!isValidSolanaAddress(recipientAddress)) {
        return apiError(400, "BAD_REQUEST", "Invalid recipient Solana address");
      }
      validatedExternalRecipient = recipientAddress.trim();
    } else {
      if (!isAddress(recipientAddress)) {
        return apiError(400, "BAD_REQUEST", "Invalid recipient EVM address");
      }
      const normalized = getAddress(recipientAddress);
      if (normalized === zeroAddress) {
        return apiError(400, "BAD_REQUEST", "Recipient address cannot be the zero address");
      }
      validatedExternalRecipient = normalized;
    }
  }

  const amountUnits = parseUsdc(amount);
  if (amountUnits <= 0n) {
    return apiError(400, "BAD_REQUEST", "Amount must be greater than zero");
  }

  const idempotencyKey = parsed.data.idempotencyKey ?? randomUUID();
  if (parsed.data.idempotencyKey) {
    const existing = await findBridgeTransferByKey(db(), user.id, idempotencyKey, mode);
    if (existing && !existing.burnTxHash.startsWith("pending:")) {
      return ndjsonResponse([
        {
          type: "burned",
          txHash: existing.burnTxHash,
          feeTxHash: existing.feeTxHash ?? null,
          feeUnits: (existing.feeUnits ?? 0n).toString(),
          netAmountUnits: existing.amountUnits.toString(),
          sourceChain: existing.sourceChain,
          destChain: existing.destChain,
          recipient: existing.recipient,
          explorerUrl: explorerTxUrl(existing.sourceChain as CctpChainId, existing.burnTxHash, mode),
        },
      ]);
    }
    if (existing) {
      return apiError(409, "CONFLICT", "This bridge is already in progress");
    }
  }

  // Fast-path: if the UI supplied a fresh (<180s) HMAC-verified quoteToken, reuse its fee/gas snapshot.
  // If the quote aged past 180s (e.g. while user completed 2FA), keep its fee to compare against
  // a live recomputed quote within safe tolerance ($0.05 or 10%) rather than failing the bridge.
  let verifiedQuotePayload: SignedQuoteTokenPayload | null = null;
  let expiredQuoteFeeUnits: bigint | null = null;
  if (parsed.data.quoteToken) {
    const verified = verifyActionQuoteToken(parsed.data.quoteToken, {
      userId: user.id,
      networkMode: mode,
      action: "bridge",
      sourceChain,
      destChain,
      inputAmountUnits: amountUnits,
    });
    if (verified.ok) {
      // Legacy or incomplete tokens are never trusted for fee execution, but they also do not
      // block the transfer: the live requote path below calculates the exact recipient-bound fee.
      if (typeof verified.payload.manualClaim === "boolean" && verified.payload.recipient) {
        verifiedQuotePayload = verified.payload;
      }
    } else if (verified.code === "QUOTE_EXPIRED" && verified.expiredPayload) {
      expiredQuoteFeeUnits = BigInt(verified.expiredPayload.fazerTotalFeeUnits);
    } else {
      return apiError(409, "CONFLICT", verified.message);
    }
  }

  const sourceCfg = chains[sourceChain];
  const destCfg = chains[destChain];

  // Serialize per-user bridge initiation so double-submits from multiple tabs can never both pass balance checks
  const setupOutcome = await withRelayerChainLock(`user-bridge-init:${user.id}`, async () => {
    // Reject if this user already has an active pending burn on the same source chain from the last 45s
    const recentCutoff = new Date(Date.now() - 45_000);
    const [activePending] = await db()
      .select({ id: bridgeTransfers.id })
      .from(bridgeTransfers)
      .where(
        and(
          eq(bridgeTransfers.userId, user.id),
          eq(bridgeTransfers.networkMode, mode),
          eq(bridgeTransfers.sourceChain, sourceChain),
          like(bridgeTransfers.burnTxHash, "pending:%"),
          gt(bridgeTransfers.createdAt, recentCutoff),
        ),
      )
      .limit(1);
    if (activePending) {
      return { ok: false as const, response: apiError(409, "CONFLICT", "Another bridge on this chain is already starting") };
    }

    const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode: mode });
    const [sourceWallet, destWallet] = await Promise.all([
      sourceChain === "arc"
        ? Promise.resolve({ id: wallet.circleWalletId, address: wallet.address })
        : ensureCircleChainWallet(user.id, wallet.address, circleBlockchainForCctp(sourceChain, mode), mode),
      destChain === "arc"
        ? Promise.resolve({ id: wallet.circleWalletId, address: wallet.address })
        : ensureCircleChainWallet(user.id, wallet.address, circleBlockchainForCctp(destChain, mode), mode),
    ]);

    if (!sourceWallet || !destWallet) {
      return { ok: false as const, response: apiError(400, "BAD_REQUEST", "That chain is not available on this network") };
    }
    const recipient: string = validatedExternalRecipient ?? destWallet.address;
    if (verifiedQuotePayload) {
      const normalizedRecipient =
        destChain === "solana" ? recipient.trim() : recipient.toLowerCase();
      if (verifiedQuotePayload.recipient !== normalizedRecipient) {
        verifiedQuotePayload = null;
      }
    }
    const mintRecipientBytes32 =
      destChain === "solana"
        ? solanaAddressToUsdcAtaBytes32(recipient, mode)
        : addressToBytes32(recipient as Address);

    let forwarded: boolean;
    let effectiveManual: boolean;
    let sourceGasFeeUnits: bigint;
    let destGasFeeUnits: bigint;
    let platformFeeUnits: bigint;
    let fastTransferEnabled: boolean;
    let maxFeeUnits: bigint;
    let fastFeeBps = 0;
    let solanaAtaMissing = false;
    let estimatedSourceGasWei: bigint;
    let estimatedDestGasWei: bigint;

    const [sourceBalances, policySnapshot, fullQuote] = await Promise.all([
      readChainBalances(sourceChain, sourceWallet.address, mode),
      getBridgePolicySnapshot(user.id, mode),
      verifiedQuotePayload
        ? Promise.resolve(null)
        : // Pure read (gas estimates + fee lookups), retry as a whole, name it on failure.
          withUpstreamRetry("the fee service", () =>
            evaluateBridgeGasQuote(destChain, recipient, {
              userId: user.id,
              amountUnits,
              sourceChainId: sourceChain,
              isManualClaim,
              fastTransfer,
              networkMode: mode,
            }),
          ),
    ]);

    if (fullQuote) {
      if (fullQuote.bridgeDisabled) {
        return {
          ok: false as const,
          response: apiError(403, "SERVICE_UNAVAILABLE", fullQuote.policyMessage ?? "Bridge is temporarily unavailable"),
        };
      }
      if (fullQuote.forceReason === "below_minimum") {
        return {
          ok: false as const,
          response: apiError(400, "BAD_REQUEST", fullQuote.policyMessage ?? "Amount is below the minimum bridge amount"),
        };
      }
      forwarded = Boolean(fullQuote.forwarded);
      effectiveManual = !forwarded && Boolean(isManualClaim || fullQuote.forceManualClaim);
      sourceGasFeeUnits = BigInt(fullQuote.feeBreakdown?.sourceGasFeeUnits ?? "0");
      destGasFeeUnits = BigInt(fullQuote.feeBreakdown?.destGasFeeUnits ?? "0");
      platformFeeUnits = BigInt(fullQuote.feeBreakdown?.platformFeeUnits ?? "0");
      fastTransferEnabled = Boolean(fullQuote.feeBreakdown?.fastTransferEnabled);
      maxFeeUnits = BigInt(fullQuote.feeBreakdown?.fastFeeUnits ?? "0");
      fastFeeBps = fullQuote.feeBreakdown?.fastFeeBps ?? 0;
      solanaAtaMissing = Boolean(fullQuote.solanaAtaMissing);
      estimatedSourceGasWei = BigInt(fullQuote.estimatedSourceGasWei ?? "0");
      estimatedDestGasWei = BigInt(fullQuote.estimatedGasWei ?? "0");

      // If an aged quote was refreshed, auto-accept within $0.05 or 10% tolerance.
      // Only on a large fee spike return 409 QUOTE_UPDATED WITHOUT consuming the user's stepUpToken.
      if (expiredQuoteFeeUnits !== null) {
        const liveFeeUnits = sourceGasFeeUnits + destGasFeeUnits + platformFeeUnits;
        if (!isQuoteSpikeWithinTolerance(expiredQuoteFeeUnits, liveFeeUnits)) {
          const receiveUnits = amountUnits > liveFeeUnits + maxFeeUnits ? amountUnits - liveFeeUnits - maxFeeUnits : 0n;
          const refreshedToken = signActionQuoteToken({
            userId: user.id,
            networkMode: mode,
            action: "bridge",
            sourceChain,
            destChain,
            inputAmountUnits: amountUnits.toString(),
            walletDebitUnits: amountUnits.toString(),
            recipientReceiveUnits: receiveUnits.toString(),
            fazerTotalFeeUnits: liveFeeUnits.toString(),
            sourceGasFeeUnits: sourceGasFeeUnits.toString(),
            destGasFeeUnits: destGasFeeUnits.toString(),
            platformFeeUnits: platformFeeUnits.toString(),
            feeMode: liveFeeUnits === 0n ? "sponsored" : "deducted_from_amount",
            forwarded,
            fastTransferEnabled,
            fastFeeUnits: maxFeeUnits.toString(),
            fastFeeBps,
            solanaAtaMissing,
            manualClaim: effectiveManual,
            recipient: destChain === "solana" ? recipient.trim() : recipient.toLowerCase(),
            estimatedSourceGasWei: estimatedSourceGasWei.toString(),
            estimatedDestGasWei: estimatedDestGasWei.toString(),
          });
          return {
            ok: false as const,
            response: Response.json(
              {
                error: {
                  code: "QUOTE_UPDATED",
                  message: "Network fee updated. Please confirm the new fee.",
                },
                updatedQuote: {
                  totalFeeUsdc: formatFeeUsdcDisplay(liveFeeUnits + maxFeeUnits),
                  estimatedReceiveUsdc: formatFeeUsdcDisplay(receiveUnits),
                  quoteToken: refreshedToken,
                },
              },
              { status: 409 },
            ),
          };
        }
      }
    } else {
      if (!policySnapshot.settings.bridgeEnabled || !policySnapshot.chainRules[destChain].enabled || !policySnapshot.chainRules[sourceChain].enabled) {
        return { ok: false as const, response: apiError(403, "SERVICE_UNAVAILABLE", "Bridge is temporarily paused") };
      }
      forwarded = Boolean(verifiedQuotePayload!.forwarded);
      effectiveManual = !forwarded && Boolean(verifiedQuotePayload!.manualClaim);
      sourceGasFeeUnits = BigInt(verifiedQuotePayload!.sourceGasFeeUnits || "0");
      destGasFeeUnits = BigInt(verifiedQuotePayload!.destGasFeeUnits || "0");
      platformFeeUnits = BigInt(verifiedQuotePayload!.platformFeeUnits || "0");
      fastTransferEnabled = Boolean(verifiedQuotePayload!.fastTransferEnabled);
      maxFeeUnits = BigInt(verifiedQuotePayload!.fastFeeUnits ?? "0");
      fastFeeBps = verifiedQuotePayload!.fastFeeBps ?? 0;
      solanaAtaMissing = Boolean(verifiedQuotePayload!.solanaAtaMissing);
      estimatedSourceGasWei = BigInt(verifiedQuotePayload!.estimatedSourceGasWei ?? "0");
      estimatedDestGasWei = BigInt(verifiedQuotePayload!.estimatedDestGasWei ?? "0");
    }

    // 3-Tier Verification Policy:
    // - Tier 1 (self-bridge: destination strictly matches user's own wallet on destChain): zero auth friction.
    // - Tier 2 (external destination): Passkey or 6-Digit PIN only (Google Authenticator rejected).
    // Checked after fee tolerance so a QUOTE_UPDATED 409 never consumes the user's stepUpToken.
    const isExternalRecipient = recipient.toLowerCase() !== destWallet.address.toLowerCase();
    const mfa = isExternalRecipient
      ? await verifyTwoFactorStepUp(request, {
          userId: user.id,
          actionScope: "bridge",
          isInternal: false,
          bodyStepUpToken,
        })
      : { ok: true as const, verified: false, method: undefined };
    if (!mfa.ok) {
      return { ok: false as const, response: mfa.response };
    }

    if (sourceBalances.usdcUnits < amountUnits) {
      return {
        ok: false as const,
        response: apiError(400, "INSUFFICIENT_BALANCE", `Insufficient USDC balance on ${sourceCfg.name}`),
      };
    }

    const minFinalityThreshold = fastTransferEnabled ? 1000 : 2000;

    let reservedArcDay: string | null = null;
    if (sourceChain === "arc") {
      const arcSlot = await reserveArcDailySlot(db(), user.id, undefined, undefined, mode);
      if (arcSlot.sponsored) {
        reservedArcDay = arcSlot.dayUtc;
        sourceGasFeeUnits = 0n;
      } else if (sourceGasFeeUnits === 0n && sourceCfg.gaslessRouter) {
        const arcGas = await estimateEvmActionGas({
          chainId: "arc",
          to: sourceCfg.gaslessRouter,
          data: buildDummyGaslessBridgeCalldata({
            from: sourceWallet.address as Address,
            amountUnits,
            feeUnits: 4_000n,
            destinationDomain: destCfg.domainId,
            mintRecipientBytes32,
            maxFeeUnits: 1_000n,
            minFinalityThreshold,
          }),
          fallbackGasLimit: 320_000n,
          bufferPct: policySnapshot.settings.gasBufferPct,
          networkMode: mode,
        });
        estimatedSourceGasWei = arcGas.totalBufferedWei;
        sourceGasFeeUnits = arcGas.usdcFeeUnits;
      }
    }

    const releaseArcIfReserved = async () => {
      if (reservedArcDay) {
        await releaseArcDailySlot(db(), user.id, reservedArcDay, undefined, mode).catch(() => {});
        reservedArcDay = null;
      }
    };

    const gasFeeUnits = sourceGasFeeUnits + destGasFeeUnits;
    const totalFeeUnits = gasFeeUnits + platformFeeUnits;
    if (amountUnits <= totalFeeUnits) {
      await releaseArcIfReserved();
      const minTotalUsd = (Number(totalFeeUnits) / 1_000_000 + 0.01).toFixed(2);
      return {
        ok: false as const,
        response: apiError(400, "BAD_REQUEST", `Amount must exceed $${minTotalUsd} USDC to cover bridge fees`),
      };
    }

    const netBurnUnits = amountUnits - totalFeeUnits;
    if (!forwarded && fastTransferEnabled && fastFeeBps > 0) {
      maxFeeUnits = computeBpsCeiling(netBurnUnits, fastFeeBps);
    }

    // A signed quote is the fee commitment shown on Review Bridge. The Arc free-slot reservation
    // above can legitimately change the source gas after the quote was rendered (another tab took
    // the final free slot), so re-check the final integer fee before broadcasting. Small movement
    // uses the same tolerance as aged quotes; a real spike goes back to review instead of charging
    // more than the user saw.
    if (verifiedQuotePayload) {
      const quotedFeeUnits = BigInt(verifiedQuotePayload.fazerTotalFeeUnits || "0");
      if (!isQuoteSpikeWithinTolerance(quotedFeeUnits, totalFeeUnits)) {
        await releaseArcIfReserved();
        const receiveUnits = netBurnUnits > maxFeeUnits ? netBurnUnits - maxFeeUnits : 0n;
        return {
          ok: false as const,
          response: Response.json(
            {
              error: {
                code: "QUOTE_UPDATED",
                message: "Network fee updated. Please confirm the new fee.",
              },
              updatedQuote: {
                totalFeeUsdc: formatFeeUsdcDisplay(totalFeeUnits + maxFeeUnits),
                estimatedReceiveUsdc: formatFeeUsdcDisplay(receiveUnits),
              },
            },
            { status: 409 },
          ),
        };
      }
    }

    if (netBurnUnits <= maxFeeUnits) {
      await releaseArcIfReserved();
      const minTotalUsd = (Number(totalFeeUnits + maxFeeUnits) / 1_000_000 + 0.01).toFixed(2);
      return {
        ok: false as const,
        response: apiError(400, "BAD_REQUEST", `Amount must be greater than the bridge fees ($${minTotalUsd} USDC)`),
      };
    }

    let routerAddress: Address | null = null;
    let treasuryAddress: string | null = null;
    if (sourceCfg.isSolana) {
      treasuryAddress =
        totalFeeUnits > 0n
          ? resolveBridgeTreasuryAddress(sourceChain, policySnapshot.settings, mode)
          : null;
      if (totalFeeUnits > 0n && !treasuryAddress) {
        await releaseArcIfReserved();
        return {
          ok: false as const,
          response: apiError(503, "SERVICE_UNAVAILABLE", "Solana fee treasury address is not configured"),
        };
      }
    } else {
      routerAddress = sourceCfg.gaslessRouter ?? null;
      if (!routerAddress) {
        await releaseArcIfReserved();
        return {
          ok: false as const,
          response: apiError(503, "SERVICE_UNAVAILABLE", `Gasless bridge router is not available on ${sourceCfg.name}`),
        };
      }
    }

    if (estimatedSourceGasWei <= 0n) {
      estimatedSourceGasWei = sourceCfg.isSolana ? 5_500_000n : 80_000_000_000_000n;
    }
    const sourceGasRes = await reserveRelayerGas({
      chainId: sourceChain,
      userId: user.id,
      kind: "bridge_source",
      idempotencyKey,
      reservedWei: estimatedSourceGasWei,
      networkMode: mode,
    });
    if (!sourceGasRes.ok) {
      await releaseArcIfReserved();
      return { ok: false as const, response: apiError(503, "SERVICE_UNAVAILABLE", sourceGasRes.reason) };
    }

    const spend = await authorizeAndReserveSpend(db(), {
      userId: user.id,
      scope: isExternalRecipient ? "external" : "internal",
      kind: "bridge",
      chain: `${sourceChain}->${destChain}`,
      recipient: validatedExternalRecipient ?? "self",
      amountUnits,
      idempotencyKey,
      approval: {
        passkeyAssertion: parsed.data.passkeyAssertion,
        password: parsed.data.password,
        verifiedMfaMethod: mfa.method,
      },
      alwaysPasskey: Boolean(parsed.data.onAnotherSite),
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
      networkMode: mode,
    });
    if (!spend.ok) {
      await releaseRelayerGas(sourceGasRes.reservationId).catch(() => {});
      await releaseArcIfReserved();
      return { ok: false as const, response: spendFailureResponse(spend) };
    }

    const releaseAllPreBurn = async () => {
      if (spend.reserved) {
        await releaseReservedSpend(db(), user.id, amountUnits, spend.dayUtc, mode).catch(() => {});
      }
      await releaseRelayerGas(sourceGasRes.reservationId).catch(() => {});
      await releaseArcIfReserved();
    };

    const pendingBurnKey = `pending:${randomUUID()}`;
    const autoMint = !effectiveManual;
    const pendingRow = await insertPendingBridgeBurn(db(), {
      userId: user.id,
      networkMode: mode,
      burnTxHash: pendingBurnKey,
      sourceChain,
      destChain,
      amountUnits: netBurnUnits,
      recipient,
      isManualClaim: effectiveManual,
      feeUnits: totalFeeUnits,
      gasFeeUnits,
      sourceGasFeeUnits,
      destGasFeeUnits,
      platformFeeUnits,
      feeTxHash: null,
      reservedGasWei: autoMint && !forwarded ? estimatedDestGasWei : 0n,
      forwarded,
      forwardMaxFeeUnits: forwarded ? maxFeeUnits : 0n,
      viaRouter: true,
      idempotencyKey,
    }).catch(async (err) => {
      await releaseAllPreBurn();
      throw err;
    });
    if (pendingRow === "duplicate") {
      await releaseAllPreBurn();
      return { ok: false as const, response: apiError(409, "CONFLICT", "This bridge is already in progress") };
    }

    return {
      ok: true as const,
      sourceWallet,
      recipient,
      mintRecipientBytes32,
      forwarded,
      solanaAtaMissing,
      netBurnUnits,
      totalFeeUnits,
      maxFeeUnits,
      minFinalityThreshold,
      routerAddress,
      treasuryAddress,
      estimatedSourceGasWei,
      sourceGasReservationId: sourceGasRes.reservationId,
      pendingBurnKey,
      autoMint,
      releaseAllPreBurn,
    };
  });

  if (!setupOutcome.ok) {
    return setupOutcome.response;
  }

  const {
    sourceWallet,
    recipient,
    mintRecipientBytes32,
    forwarded,
    solanaAtaMissing,
    netBurnUnits,
    totalFeeUnits,
    maxFeeUnits,
    minFinalityThreshold,
    routerAddress,
    treasuryAddress,
    estimatedSourceGasWei,
    sourceGasReservationId,
    pendingBurnKey,
    autoMint,
    releaseAllPreBurn,
  } = setupOutcome;

  emitWalletBalanceEvent(user.id);
  const authNonce = deterministicEip3009Nonce("bridge", user.id, idempotencyKey);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let streamClosed = false;
      const sendLine = (payload: unknown) => {
        if (streamClosed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
        } catch {
          streamClosed = true;
        }
      };
      // The receipt wait inside executeEvmRelayerTx is silent for up to a minute, and mobile
      // carriers or TMA webviews kill idle connections. A keepalive line every 5s keeps the pipe
      // warm; clients ignore unknown event types.
      const heartbeat = setInterval(() => sendLine({ type: "keepalive" }), 5_000);

      let hasRealBurnHash = false;
      let realBurnHash = "";

      try {
        if (sourceCfg.isSolana) {
          sendLine({ type: "approved" });
          const recordSolanaBurn = async (txHash: string) => {
            if (hasRealBurnHash) return;
            hasRealBurnHash = true;
            realBurnHash = txHash;
            const feeTxHash = totalFeeUnits > 0n ? txHash : null;
            await updatePendingBridgeBurnHash(pendingBurnKey, txHash, feeTxHash, mode);
            void armChainSync({ site: authEnv().BETTER_AUTH_URL, mode });
            emitWalletBalanceEvent(user.id);
            sendLine({
              type: "broadcast",
              txHash,
              explorerUrl: explorerTxUrl(sourceChain, txHash, mode),
            });
          };

          const { burnTxHash } = await burnCctpFromSolanaCircleWallet({
            walletId: sourceWallet.id,
            ownerAddress: sourceWallet.address,
            amountUnits: netBurnUnits,
            destinationDomain: destCfg.domainId,
            mintRecipientBytes32,
            maxFeeUnits,
            minFinalityThreshold,
            feeParams:
              totalFeeUnits > 0n && treasuryAddress
                ? { treasuryOwner: treasuryAddress, feeUnits: totalFeeUnits }
                : undefined,
            onBurnHash: recordSolanaBurn,
            networkMode: mode,
          });
          await recordSolanaBurn(burnTxHash);
          await consumeRelayerGas(sourceGasReservationId, {
            actualWei: estimatedSourceGasWei,
          }).catch(() => {});

          const feeTxHash = totalFeeUnits > 0n ? burnTxHash : null;
          sendLine({
            type: "burned",
            circleTxId: burnTxHash,
            txHash: burnTxHash,
            feeTxHash,
            feeUnits: totalFeeUnits.toString(),
            netAmountUnits: netBurnUnits.toString(),
            sourceChain,
            sourceDomain: sourceCfg.domainId,
            destChain,
            destDomain: destCfg.domainId,
            recipient,
            explorerUrl: explorerTxUrl(sourceChain, burnTxHash, mode),
          });
          return;
        }

        const recordEvmBurn = async (burnHash: string) => {
          if (hasRealBurnHash) return;
          hasRealBurnHash = true;
          realBurnHash = burnHash;
          await updatePendingBridgeBurnHash(pendingBurnKey, burnHash, burnHash, mode);
          void armChainSync({ site: authEnv().BETTER_AUTH_URL, mode });
          emitWalletBalanceEvent(user.id);
          // Hand the hash to the client at broadcast time, before the receipt wait: if the
          // connection drops now, the client already has everything recovery needs.
          sendLine({
            type: "broadcast",
            txHash: burnHash,
            explorerUrl: explorerTxUrl(sourceChain, burnHash, mode),
          });
        };

        const hookData = forwarded
          ? destChain === "solana" && solanaAtaMissing
            ? cctpForwardSolanaAtaHookData(recipient)
            : cctpForwardHookData()
          : undefined;

        const res = await executeGaslessRouterBridge({
          sourceChain,
          walletId: sourceWallet.id,
          from: sourceWallet.address as Address,
          router: routerAddress!,
          amountUnits: netBurnUnits,
          feeUnits: totalFeeUnits,
          destinationDomain: destCfg.domainId,
          mintRecipientBytes32,
          maxFeeUnits,
          minFinalityThreshold,
          hookData,
          nonce: authNonce,
          onAuthorized: () => {
            sendLine({ type: "approved" });
          },
          onBurnHash: recordEvmBurn,
          networkMode: mode,
        });

        await recordEvmBurn(res.txHash);
        const actualCents = await nativeGasToUsdCents(sourceChain, res.costWei, mode).catch(() => undefined);
        await consumeRelayerGas(sourceGasReservationId, {
          actualWei: res.costWei,
          actualCostCents: actualCents,
        }).catch(() => {});
        await updateBridgeFeeTxHash(realBurnHash, res.txHash, mode).catch(() => {});

        sendLine({
          type: "burned",
          circleTxId: res.txHash,
          txHash: res.txHash,
          feeTxHash: res.txHash,
          feeUnits: totalFeeUnits.toString(),
          netAmountUnits: netBurnUnits.toString(),
          sourceChain,
          sourceDomain: sourceCfg.domainId,
          destChain,
          destDomain: destCfg.domainId,
          recipient,
          explorerUrl: explorerTxUrl(sourceChain, res.txHash, mode),
        });
      } catch (err) {
        if (!hasRealBurnHash) {
          await deletePendingBridgeBurn(pendingBurnKey, mode).catch(() => {});
          await releaseAllPreBurn();
        }
        log.error("bridge burn failed", {
          userId: user.id,
          sourceChain,
          destChain,
          error: err instanceof Error ? err.message : String(err),
        });
        sendLine({ type: "error", message: sanitizeUserFacingTxError(err, sourceCfg.shortName) });
      } finally {
        clearInterval(heartbeat);
        streamClosed = true;
        controller.close();
      }
    },
  });

  if (autoMint) {
    after(() => sweepPendingBridgeMints(mode).catch(() => {}));
  }

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}

export const maxDuration = 60;

export async function POST(request: Request) {
  return guarded("bridge/burn", () => handlePost(request));
}
