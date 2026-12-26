import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { erc20Abi, isAddress, zeroAddress, type Address, type Hex } from "viem";
import { db } from "@/db/client";
import { pendingSubmission } from "./submission";
import { cryptoTransfers, fazerTransfers } from "@/db/schema";
import { authEnv } from "@/lib/auth";
import { BaseConfirmationPending } from "./base-confirmation";
import { encodeErc20Transfer, getBaseMainnetClient, getOrCreateCdpSmartAccount, isCdpConfigured, sendCdpSponsoredCalls } from "@/lib/cdp";
import { findCryptoTransfer, insertPendingCryptoTransfer, markCryptoTransferCompleted, markCryptoTransferFailed } from "@/lib/crypto-transfers";
import { formatFeeUnitsExact } from "@/lib/fee-display";
import { fazerFee, fazerSendFeeBps, splitSendAmount } from "@/lib/fees";
import { BASE_MAINNET_USDC_ADDRESS } from "@/lib/chain";
import { computeLiveGasPreflight, reportGasEstimateDrift } from "@/lib/gas-preflight";
import { apiError } from "@/lib/http";
import { log } from "@/lib/log";
import { EnvironmentConfigError } from "@/lib/env";
import type { NetworkMode } from "@/lib/network-mode";
import { notifySafe } from "@/lib/notifications";
import { authorizeAndReserveSpend, releaseReservedSpend, spendFailureResponse } from "@/lib/outbound-spend";
import { parseAssetUnits } from "@/lib/parse-asset-units";
import { canExposeWalletAddress, getOwnProfile, getPublicProfileByUsername, resolveUserChainWallet } from "@/lib/profiles";
import { stepUpRp } from "@/lib/step-up";
import { envelopeUnitPriceUsd, PriceUnavailableError } from "@/lib/spend-pricing";
import { catalogSeedShape, liveTransferPausedEntry } from "@/lib/tokenized-stock-catalog-server";
import { notifyUserEmail, renderIncomingDepositEmail, renderPaymentSentEmail } from "@/lib/transactional-emails";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";

type MfaMethod = "password" | "passkey" | "totp" | "pin";

export interface BaseAssetSendParams {
  userId: string;
  networkMode: NetworkMode;
  tokenSymbol: string;
  amountInput: string;
  idempotencyKeyInput?: string;
  passkeyAssertion?: string;
  password?: string;
  verifiedMfaMethod?: MfaMethod;
  onAnotherSite: boolean;
  /** A Fazer user (by username) or a plain external Base address. */
  target: { kind: "fazer"; recipientUsername: string } | { kind: "crypto"; to: string };
}

function sponsoredReceipt(
  fields: Record<string, unknown>,
  amount: string,
  fee: { platformFee: string; debit: string; receive: string; feeMode: "added_on_top" | "deducted_from_amount"; platformFeeBps: number; sourceGasFeeUnits: string },
) {
  return Response.json({
    ...fields,
    amount,
    feeMode: fee.feeMode,
    walletDebitUsdc: fee.debit,
    recipientReceiveUsdc: fee.receive,
    totalFeeUsdc: fee.platformFee,
    sourceGasFeeUsdc: "0",
    platformFeeUsdc: fee.platformFee,
    platformFeeBps: fee.platformFeeBps,
    sourceGasFeeUnits: fee.sourceGasFeeUnits,
  });
}


function recipientAddressFields(recipient: { isPrivate: boolean; walletPublic: boolean } | null, destAddress: string) {
  return canExposeWalletAddress(recipient) ? { recipientAddress: destAddress } : {};
}

/**
 * Live Base Mainnet send of native ETH or a whitelisted Coinbase B20 tokenized stock, from the
 * sender's CDP Smart Account. The caller has already verified the mandatory step-up; this applies
 * the same USDC-valued daily spend envelope as a USDC send, a deterministic gas pre-flight (so a
 * transfer never fails onchain for want of gas), and the shared receipt + notification pipeline.
 * External-address sends are ETH-only, matching the production Base product.
 */
export async function executeBaseAssetSend(params: BaseAssetSendParams): Promise<Response> {
  if (params.networkMode !== "mainnet") {
    return apiError(400, "BAD_REQUEST", "Only USDC is supported on Testnet");
  }
  const symbol = params.tokenSymbol.toUpperCase();
  const isEth = symbol === "ETH";
  // Catalog-driven resolution: every live positive-supply B20 stock is directly sendable, to a
  // raw 0x address exactly as to a Fazer user - the locked direct-routing policy. Seed-era
  // restrictions (seed-only lists, stocks-blocked-from-crypto-targets) are gone.
  const shape = isEth ? null : catalogSeedShape(symbol);
  if (!isEth && !shape) return apiError(400, "BAD_REQUEST", "Unsupported asset");
  if (shape) {
    // Issuer pause enforcement on the direct rail: a paused asset never moves.
    const pausedEntry = await liveTransferPausedEntry(shape.apiSymbol).catch(() => null);
    if (pausedEntry) {
      return apiError(409, "TRANSFER_PAUSED", `${pausedEntry.name} transfers are currently paused by the issuer. Try again later.`);
    }
  }
  if (!isCdpConfigured()) {
    return apiError(503, "SERVICE_UNAVAILABLE", `Live ${symbol} sends are not configured on this deployment yet.`);
  }

  const decimals = isEth ? 18 : shape!.decimals;
  let amountUnits: bigint;
  try {
    // parseUnits silently rounds excess decimals; parseAssetUnits refuses them outright.
    amountUnits = parseAssetUnits(params.amountInput, decimals);
  } catch {
    return apiError(400, "BAD_REQUEST", `Invalid amount: ${symbol} supports at most ${decimals} decimal places`);
  }
  if (amountUnits <= 0n) return apiError(400, "BAD_REQUEST", "Amount must be greater than zero");

  let destAddress: Address;
  let recipient: { userId: string; username: string; isPrivate: boolean; walletPublic: boolean } | null = null;
  if (params.target.kind === "fazer") {
    const profile = await getPublicProfileByUsername(db(), params.target.recipientUsername);
    if (!profile) return apiError(404, "NOT_FOUND", "No Fazer user found with that ID");
    if (profile.userId === params.userId) return apiError(400, "BAD_REQUEST", "Cannot send to your own Fazer ID");
    recipient = {
      userId: profile.userId,
      username: profile.username,
      isPrivate: profile.isPrivate,
      walletPublic: profile.walletPublic ?? false,
    };
    destAddress = (await resolveUserChainWallet(db(), profile.userId, "base", params.networkMode)).address as Address;
  } else {
    if (!isAddress(params.target.to) || params.target.to.toLowerCase() === zeroAddress) {
      return apiError(400, "BAD_REQUEST", "Invalid recipient address");
    }
    destAddress = params.target.to as Address;
  }

  const opIdempotencyKey = params.idempotencyKeyInput ?? randomUUID();
  const forFazer = params.target.kind === "fazer";
  const existing = forFazer
    ? (
        await db()
          .select()
          .from(fazerTransfers)
          .where(
            and(
              eq(fazerTransfers.senderUserId, params.userId),
              eq(fazerTransfers.networkMode, params.networkMode),
              eq(fazerTransfers.idempotencyKey, opIdempotencyKey),
            ),
          )
          .limit(1)
      )[0]
    : await findCryptoTransfer(db(), params.userId, opIdempotencyKey, params.networkMode);
  if (existing) {
    // Base asset rows store the debit. Recover the reviewed input from the original fee mode.
    const { feeMode, recipientUnits, walletDebitUnits, platformFeeUnits } = existing;
    const sameTarget = "recipientUserId" in existing
      ? recipient?.userId === existing.recipientUserId && existing.recipientAddress.toLowerCase() === destAddress.toLowerCase()
      : !recipient && existing.toAddress.toLowerCase() === destAddress.toLowerCase();
    if (!sameTarget || existing.chain !== "base" || existing.tokenSymbol !== symbol || existing.tokenDecimals !== decimals ||
        (feeMode !== "added_on_top" && feeMode !== "deducted_from_amount") ||
        recipientUnits === null || walletDebitUnits === null ||
        (feeMode === "added_on_top" ? recipientUnits : walletDebitUnits) !== amountUnits) {
      return apiError(409, "CONFLICT", "Idempotency key already used with different transfer parameters");
    }
    if (existing.status === "failed") return apiError(409, "CONFLICT", "This send did not go through. Start a new one.");
    if (existing.status !== "completed" || !existing.txHash) return apiError(409, "CONFLICT", "This send is already in progress");
    const txHash = existing.txHash;
    return sponsoredReceipt({
      txHash, explorerUrl: `https://basescan.org/tx/${txHash}`, chain: "base", token: symbol,
      ...(recipient ? { recipientUsername: recipient.username, ...recipientAddressFields(recipient, destAddress) } : { to: destAddress }),
    }, params.amountInput, {
      platformFee: formatFeeUnitsExact(platformFeeUnits, decimals),
      debit: formatFeeUnitsExact(walletDebitUnits, decimals),
      receive: formatFeeUnitsExact(recipientUnits, decimals),
      feeMode,
      platformFeeBps: Number(fazerSendFeeBps(params.networkMode, "base")),
      sourceGasFeeUnits: existing.gasFeeUnits.toString(),
    });
  }

  // Daily spend limits are USDC-denominated, so the asset is valued at the shared ETH spot cache
  // or the stock's reference price for the reservation - the same envelope as every other send.
  // Fails closed when the ETH price read cannot complete: nothing is reserved or sent.
  let unitPriceUsd: number;
  try {
    unitPriceUsd = await envelopeUnitPriceUsd(symbol);
  } catch (err) {
    if (err instanceof PriceUnavailableError) {
      return apiError(503, "SERVICE_UNAVAILABLE", "Price unavailable, try again");
    }
    throw err;
  }
  // The spend envelope is USDC-valued. Floor dust sends to 1 micro-USDC so a real transfer is
  // never accounted as free by the daily limit.
  if (!Number.isFinite(unitPriceUsd) || unitPriceUsd <= 0) return apiError(503, "SERVICE_UNAVAILABLE", "Price unavailable, try again");
  const usdValueUnits = (() => {
    // Keep the asset quantity exact and round the final reservation up to a micro-USDC.
    const [mantissa, exponent = "0"] = unitPriceUsd.toString().split("e");
    const [whole, fraction = ""] = mantissa.split(".");
    const scale = decimals + fraction.length - Number(exponent) - 6;
    const numerator = amountUnits * BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, -scale));
    const divisor = 10n ** BigInt(Math.max(0, scale));
    const units = (numerator + divisor - 1n) / divisor;
    return units <= 0n ? 1n : units;
  })();
  const recipientLabel = recipient ? recipient.username : destAddress;
  // The Smart Account must exist for the transfer row's sender address and the balance pre-flight;
  // first use creates it either way, so resolve it before any spend is reserved.
  let senderAddress: Address;
  try {
    senderAddress = (await getOrCreateCdpSmartAccount(params.userId)).smartAccountAddress;
  } catch (err) {
    log.error("base asset send smart account resolution failed", { error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
    return apiError(503, "SERVICE_UNAVAILABLE", "Could not prepare your account for this send. Try again.");
  }

  const preflight = await computeLiveGasPreflight({
    actionType: "send",
    spentTokenSymbol: symbol,
    amount: params.amountInput,
    walletAddress: senderAddress,
  });
  if (preflight.route === "INSUFFICIENT_GAS") {
    return apiError(422, "INSUFFICIENT_BALANCE", preflight.message ?? "Not enough ETH on Base for network gas.");
  }

  // The Fazer fee (fazerSendFeeBps) is taken in the asset sent and goes to the treasury in the same
  // sponsored batch: on top of the amount when the balance covers it, otherwise deducted from it.
  // An unconfigured treasury fails closed - the send is rejected before any transaction is sent.
  const platformFeeUnits = fazerFee(amountUnits, params.networkMode, "base");
  let recipientUnits = amountUnits;
  let debitUnits = amountUnits;
  let feeMode: "added_on_top" | "deducted_from_amount" = "added_on_top";
  const feeTreasury = preflight.treasuryAddress;
  if (platformFeeUnits > 0n && !feeTreasury) {
    log.error("base asset send fee blocked: treasury not configured", { symbol });
    throw new EnvironmentConfigError("mainnet", "Mainnet fees are not configured (TREASURY_ADDRESS)");
  }
  if (platformFeeUnits > 0n && senderAddress) {
    const client = getBaseMainnetClient();
    const balance = await (isEth
      ? client.getBalance({ address: senderAddress })
      : client.readContract({ address: shape!.contractAddress as Address, abi: erc20Abi, functionName: "balanceOf", args: [senderAddress] })
    ).catch(() => null);
    if (balance === null) return apiError(503, "SERVICE_UNAVAILABLE", "Could not verify the balance for this send.");
    if (balance < amountUnits) return apiError(422, "INSUFFICIENT_BALANCE", "Insufficient balance for this send.");
    const split = splitSendAmount(amountUnits, balance, params.networkMode, "base");
    recipientUnits = split.recipientUnits;
    debitUnits = split.totalUnits;
    feeMode = split.feeMode;
  }
  const calls: Array<{ to: Address; data?: Hex; value?: bigint }> = isEth
    ? [{ to: destAddress, value: recipientUnits }]
    : [{ to: shape!.contractAddress as Address, data: encodeErc20Transfer(destAddress, recipientUnits) }];
  if (platformFeeUnits > 0n && feeTreasury) {
    calls.push(
      isEth
        ? { to: feeTreasury, value: platformFeeUnits }
        : { to: shape!.contractAddress as Address, data: encodeErc20Transfer(feeTreasury, platformFeeUnits) },
    );
  }
  if (
    !isEth &&
    preflight.route === "PAYMASTER_TOKEN_DEDUCT" &&
    preflight.treasuryAddress &&
    preflight.gasFeeTokenUnits &&
    BigInt(preflight.gasFeeTokenUnits) > 0n
  ) {
    // The pre-flight decides which token the gas deduction is collected in: the spent token
    // itself, or USDC when the user is sending 100% of the spent token.
    const feeTokenAddr = preflight.gasFeeTokenSymbol === "USDC" ? BASE_MAINNET_USDC_ADDRESS : shape!.contractAddress;
    calls.push({
      to: feeTokenAddr as Address,
      data: encodeErc20Transfer(preflight.treasuryAddress, BigInt(preflight.gasFeeTokenUnits)),
    });
  }

  const spend = await authorizeAndReserveSpend(db(), {
    userId: params.userId,
    networkMode: params.networkMode,
    scope: "external",
    kind: params.target.kind === "fazer" ? "fazer_send" : "crypto_send",
    chain: "base",
    recipient: recipientLabel,
    amountUnits: usdValueUnits,
    // The approval binds what the user reviewed: the typed amount in the asset's own units + symbol.
    actionAmountUnits: amountUnits,
    actionToken: symbol,
    idempotencyKey: opIdempotencyKey,
    approval: {
      passkeyAssertion: params.passkeyAssertion,
      password: params.password,
      verifiedMfaMethod: params.verifiedMfaMethod,
    },
    alwaysPasskey: params.onAnotherSite,
    rp: stepUpRp(authEnv().BETTER_AUTH_URL),
  });
  if (!spend.ok) return spendFailureResponse(spend);
  const releaseSpend = async () => {
    if (spend.reserved) {
      await releaseReservedSpend(db(), params.userId, usdValueUnits, spend.dayUtc, params.networkMode).catch(() => {});
    }
  };

  // No money may move without a record: if the pending row can't be written, release and stop.
  let transferRowId: string;
  if (forFazer) {
    const inserted = await db()
      .insert(fazerTransfers)
      .values({
        senderUserId: params.userId,
        recipientUserId: recipient!.userId,
        networkMode: params.networkMode,
        recipientUsername: recipient!.username,
        idempotencyKey: opIdempotencyKey,
        chain: "base",
        senderAddress,
        recipientAddress: destAddress,
        amountUnits: debitUnits,
        recipientUnits,
        walletDebitUnits: debitUnits,
        feeUnits: platformFeeUnits,
        platformFeeUnits,
        feeMode,
        tokenSymbol: symbol,
        tokenDecimals: decimals,
        status: "pending",
      })
      .onConflictDoNothing()
      .returning({ id: fazerTransfers.id })
      .catch((err: unknown) => {
        console.error("fazer transfer pending-row insert failed", err);
        return null;
      });
    if (inserted === null) {
      await releaseSpend();
      return apiError(500, "INTERNAL", "Send could not be started. Please try again.");
    }
    if (!inserted[0]) {
      await releaseSpend();
      return apiError(409, "CONFLICT", "This send is already in progress");
    }
    transferRowId = inserted[0].id;
  } else {
    const inserted = await insertPendingCryptoTransfer(db(), {
      userId: params.userId,
      idempotencyKey: opIdempotencyKey,
      chain: "base",
      fromAddress: senderAddress,
      toAddress: destAddress,
      amountUnits: debitUnits,
      recipientUnits,
      walletDebitUnits: debitUnits,
      feeUnits: platformFeeUnits,
      platformFeeUnits,
      feeMode,
      tokenSymbol: symbol,
      tokenDecimals: decimals,
      networkMode: params.networkMode,
    }).catch((err: unknown) => {
      console.error("crypto transfer pending-row insert failed", err);
      return "error" as const;
    });
    if (inserted === "error") {
      await releaseSpend();
      return apiError(500, "INTERNAL", "Send could not be started. Please try again.");
    }
    if (inserted === "duplicate") {
      await releaseSpend();
      return apiError(409, "CONFLICT", "This send is already in progress");
    }
    transferRowId = inserted.id;
  }

  const markFailed = async (message: string) => {
    if (forFazer) {
      await db()
        .update(fazerTransfers)
        .set({ status: "failed", errorMessage: message.slice(0, 200) })
        .where(eq(fazerTransfers.id, transferRowId))
        .catch(() => {});
    } else {
      await markCryptoTransferFailed(db(), transferRowId, message).catch(() => {});
    }
  };

  let txHash: string;
  try {
    const sendReimbursementUnits =
      preflight.route === "PAYMASTER_TOKEN_DEDUCT" && preflight.gasFeeTokenUnits ? BigInt(preflight.gasFeeTokenUnits) : 0n;
    txHash = (await sendCdpSponsoredCalls({
      userId: params.userId, calls, gasRoute: preflight.route,
      reimbursementUnits: sendReimbursementUnits, trackAssetConfirmation: true,
      onUserOpHash: async (hash) => {
        if (forFazer) {
          await db().update(fazerTransfers).set({ txHash: hash }).where(eq(fazerTransfers.id, transferRowId));
        } else {
          await db().update(cryptoTransfers).set({ txHash: hash }).where(eq(cryptoTransfers.id, transferRowId));
        }
      },
    })).txHash;
  } catch (err) {
    if (err instanceof BaseConfirmationPending) {
      log.warn("base asset confirmation pending", { transferRowId, userOpHash: err.userOpHash });
      return Response.json(pendingSubmission(err.userOpHash), { status: 202 });
    }
    const message = err instanceof Error ? err.message : "The transfer failed to execute.";
    await markFailed("The transfer failed to execute.");
    await releaseSpend();
    log.error("base asset send failed", { symbol, error: message.slice(0, 300) });
    const lowered = message.toLowerCase();
    if (lowered.includes("insufficient funds") || lowered.includes("aa21") || lowered.includes("prefund")) {
      return apiError(422, "INSUFFICIENT_BALANCE", "Your Base Smart Account needs a small amount of ETH for gas while Paymaster sponsorship is unavailable.");
    }
    return apiError(400, "BAD_REQUEST", "The transfer failed to execute.");
  }

  // The money has moved: never release the reservation or free the idempotency key from here. If
  // the completion write fails the row stays pending and a retry answers 409, never a second send.
  const paymentId = transferRowId;
  if (forFazer) {
    await db()
      .update(fazerTransfers)
      .set({ status: "completed", txHash })
      .where(eq(fazerTransfers.id, transferRowId))
      .catch((err) => {
        log.error("base asset send completion write failed after broadcast", {
          transferRowId,
          txHash,
          error: err instanceof Error ? err.message : String(err),
        });
      });
  } else {
    await markCryptoTransferCompleted(db(), transferRowId, txHash).catch((err: unknown) => {
      log.error("base asset send completion write failed after broadcast", {
        transferRowId,
        txHash,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  const driftEstimate = Number(preflight.estimatedGasEth);
  if (Number.isFinite(driftEstimate) && driftEstimate > 0) {
    reportGasEstimateDrift({ actionType: "send", estimatedGasEth: driftEstimate, txHash: txHash as `0x${string}` });
  }
  emitWalletBalanceEvent(params.userId);
  if (recipient) {
    emitWalletBalanceEvent(recipient.userId);
    const senderProfile = await getOwnProfile(db(), params.userId).catch(() => null);
    await notifySafe(db(), {
      userId: params.userId,
      networkMode: params.networkMode,
      type: "payment",
      title: "Payment Sent",
      body: `Sent ${params.amountInput} ${symbol} to @${recipient.username} on Base.`,
      dedupeKey: `${symbol.toLowerCase()}-send:sent:${paymentId}`,
      metadata: {
        category: "payment",
        actionUrl: "/activity",
        actionLabel: "View Activity",
        chain: "Base",
        assetSymbol: symbol,
        ...(symbol === "USDC" ? { amountUsdc: params.amountInput } : {}),
        status: "Completed",
      },
    });
    await notifySafe(db(), {
      userId: recipient.userId,
      networkMode: params.networkMode,
      type: "payment",
      title: `${symbol} Received`,
      body: `Received ${params.amountInput} ${symbol}${senderProfile?.username ? ` from @${senderProfile.username}` : ""} on Base.`,
      dedupeKey: `${symbol.toLowerCase()}-send:received:${paymentId}`,
      metadata: {
        category: "payment",
        actionUrl: "/activity",
        actionLabel: "View Activity",
        chain: "Base",
        assetSymbol: symbol,
        ...(symbol === "USDC" ? { amountUsdc: params.amountInput } : {}),
        status: "Completed",
      },
    });
    notifyUserEmail(db(), params.userId, renderPaymentSentEmail({ amount: params.amountInput, token: symbol, recipient: `@${recipient.username}`, txHash }));
    notifyUserEmail(db(), recipient.userId, renderIncomingDepositEmail({ amount: params.amountInput, token: symbol, fromAddress: senderAddress ?? "", txHash }));
  } else {
    await notifySafe(db(), {
      userId: params.userId,
      networkMode: params.networkMode,
      type: "payment",
      title: "Withdrawal Completed",
      body: `${params.amountInput} ${symbol} sent on Base`,
      dedupeKey: `withdraw:${txHash}`,
      metadata: { category: "payment", actionUrl: "/activity", actionLabel: "View Activity", chain: "Base", status: "Completed" },
    });
  }

  const explorerUrl = `https://basescan.org/tx/${txHash}`;
  return sponsoredReceipt(
    recipient
      ? { txHash, explorerUrl, chain: "base", recipientUsername: recipient.username, ...recipientAddressFields(recipient, destAddress), token: symbol }
      : { txHash, explorerUrl, chain: "base", to: destAddress, token: symbol },
    params.amountInput,
    {
      platformFee: formatFeeUnitsExact(platformFeeUnits, decimals),
      debit: formatFeeUnitsExact(debitUnits, decimals),
      receive: formatFeeUnitsExact(recipientUnits, decimals),
      feeMode,
      platformFeeBps: Number(fazerSendFeeBps(params.networkMode, "base")),
      sourceGasFeeUnits: "0",
    },
  );
}
