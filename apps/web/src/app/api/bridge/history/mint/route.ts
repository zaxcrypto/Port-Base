import { PublicKey } from "@solana/web3.js";
import { and, eq } from "drizzle-orm";
import { hexToBytes, type Address, type Hex } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { bridgeTransfers } from "@/db/schema";
import {
  evaluateBridgeGasQuote,
  markBridgeMintedByUser,
  recordBridgeBurn,
  recordSponsoredMint,
  sanitizeBridgeErrorMessage,
} from "@/lib/bridge-policy";
import { reconcileBridgeTransfer } from "@/lib/bridge-reconcile";
import { log } from "@/lib/log";
import {
  addressToBytes32,
  attestationLikelyExpired,
  cctpChainListForMode,
  cctpChainsForMode,
  explorerTxUrl,
  fetchIrisV2Message,
  isAttestationExpiredError,
  nativeGasToUsdCents,
  reattestCctpV2Attestation,
  type CctpChainId,
} from "@/lib/cctp";
import { relayMintOnDestination } from "@/lib/bridge-relay";
import { circleWalletProvider } from "@/lib/circle";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { relayMintOnSolanaDestination } from "@/lib/solana-cctp";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { ensureWallet } from "@/lib/wallets";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const bodySchema = z.object({
  burnTxHash: z.string().trim().min(10),
  sourceChain: z.enum(chainIds).optional(),
});

async function handlePost(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;

  const limited = await limitRequest(`bridge-history-mint:${user.id}`, 10);
  if (limited) return limited;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);
  const requestMode = networkModeFromRequest(request);

  const [existingTransfer] = await db()
    .select()
    .from(bridgeTransfers)
    .where(and(eq(bridgeTransfers.burnTxHash, parsed.data.burnTxHash), eq(bridgeTransfers.networkMode, requestMode)))
    .limit(1);

  if (existingTransfer && existingTransfer.userId !== user.id) {
    return apiError(404, "NOT_FOUND", "Bridge transfer not found");
  }

  const transfer = existingTransfer ?? null;
  const mode = requestMode;
  const chains = cctpChainsForMode(mode);
  const chainList = cctpChainListForMode(mode);

  if (!transfer) {
    if (!parsed.data.sourceChain) {
      return apiError(404, "NOT_FOUND", "Bridge transfer not found");
    }

    const sourceChain = parsed.data.sourceChain;
    const sourceCfg = chains[sourceChain];
    const msg = await fetchIrisV2Message(sourceCfg.domainId, parsed.data.burnTxHash, mode);
    if (!msg || msg.status !== "complete" || !msg.message || !msg.attestation) {
      return Response.json({
        status: "pending",
        message: "Circle attestation is still in progress. Try again in a few moments.",
      });
    }

    const domainNum =
      msg.decodedMessage?.destinationDomain !== undefined
        ? Number(msg.decodedMessage.destinationDomain)
        : msg.message.length >= 26
          ? Number.parseInt(msg.message.slice(18, 26), 16)
          : -1;
    const destCfg = chainList.find((c) => c.domainId === domainNum);
    if (!destCfg) {
      return apiError(400, "BAD_REQUEST", "Unsupported destination chain in CCTP message");
    }

    if (destCfg.id !== "arc") {
      return apiError(403, "UNAUTHORIZED", "Unrecorded bridge transfers can only be auto-minted to your Fazer Arc wallet");
    }

    const decodedRecipientBytes32 =
      msg.decodedMessage?.decodedMessageBody?.mintRecipient ??
      (msg.message.length >= 434 ? (`0x${msg.message.slice(370, 434)}` as Hex) : null);
    const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode: mode });
    const expectedRecipientBytes32 = addressToBytes32(wallet.address as Address);
    if (
      !decodedRecipientBytes32 ||
      decodedRecipientBytes32.toLowerCase() !== expectedRecipientBytes32.toLowerCase()
    ) {
      return apiError(403, "UNAUTHORIZED", "Bridge recipient does not belong to your Fazer wallet");
    }

    const quote = await evaluateBridgeGasQuote(destCfg.id, wallet.address, {
      userId: user.id,
      sourceChainId: sourceChain,
      networkMode: mode,
    });
    if (quote.forceManualClaim) {
      return apiError(
        400,
        "BAD_REQUEST",
        quote.policyMessage ?? "Auto-mint is currently unavailable; manual claim required",
      );
    }

    let mintTxHash = "";
    let alreadyMinted = false;
    let actualCostCents: number | undefined;
    if (destCfg.isSolana) {
      const mintRecipientBytes32 =
        msg.message.length >= 434 ? (`0x${msg.message.slice(370, 434)}` as Hex) : undefined;
      const recipientAtaAddress = mintRecipientBytes32
        ? new PublicKey(hexToBytes(mintRecipientBytes32)).toBase58()
        : undefined;
      const res = await relayMintOnSolanaDestination({
        recipientAtaAddress,
        sourceDomain: sourceCfg.domainId,
        sourceUsdcAddressHex: addressToBytes32(sourceCfg.usdcAddress as Address),
        messageHex: msg.message as Hex,
        attestationHex: msg.attestation as Hex,
        networkMode: mode,
      });
      mintTxHash = res.txHash ?? "";
      alreadyMinted = Boolean(res.alreadyMinted);
      if (res.costLamports !== undefined) {
        actualCostCents = await nativeGasToUsdCents(destCfg.id, res.costLamports, mode).catch(
          () => undefined,
        );
      }
    } else {
      const res = await relayMintOnDestination(
        destCfg.id,
        msg.message as Hex,
        msg.attestation as Hex,
        mode,
      );
      mintTxHash = res.txHash ?? "";
      alreadyMinted = Boolean(res.alreadyMinted);
      if (res.costWei !== undefined) {
        actualCostCents = await nativeGasToUsdCents(destCfg.id, res.costWei, mode).catch(
          () => undefined,
        );
      }
    }

    if (!mintTxHash && !alreadyMinted) {
      return apiError(502, "SERVICE_UNAVAILABLE", "Mint transaction was not confirmed on-chain");
    }

    const decodedBody = msg.decodedMessage?.decodedMessageBody;
    let amountUnits = 0n;
    if (decodedBody?.amount && /^\d+$/.test(decodedBody.amount)) {
      amountUnits = BigInt(decodedBody.amount);
    }
    let recipient = "";
    if (decodedBody?.mintRecipient) {
      recipient =
        !destCfg.isSolana &&
        decodedBody.mintRecipient.startsWith("0x") &&
        decodedBody.mintRecipient.length === 66
          ? `0x${decodedBody.mintRecipient.slice(-40)}`
          : decodedBody.mintRecipient;
    }

    if (mintTxHash) {
      await recordBridgeBurn({
        userId: user.id,
        networkMode: mode,
        burnTxHash: parsed.data.burnTxHash,
        sourceChain,
        destChain: destCfg.id,
        amountUnits,
        recipient,
        isManualClaim: false,
      });
      await recordSponsoredMint({
        burnTxHash: parsed.data.burnTxHash,
        destChain: destCfg.id,
        mintTxHash,
        estimatedFeeUsd: quote.estimatedFeeUsd,
        actualCostCents,
        networkMode: mode,
      });
    }

    emitWalletBalanceEvent(user.id);
    return Response.json({
      status: "minted",
      mintTxHash,
      explorerUrl: mintTxHash ? explorerTxUrl(destCfg.id, mintTxHash, mode) : undefined,
    });
  }
  if (transfer.status === "minted") {
    return Response.json({
      status: "minted",
      mintTxHash: transfer.mintTxHash,
      explorerUrl: transfer.mintTxHash
        ? explorerTxUrl(transfer.destChain as CctpChainId, transfer.mintTxHash, mode)
        : undefined,
    });
  }

  // Self-heal before spending any gas: a row marked failed by a transient error may already be
  // minted on-chain (Circle forward, or a nonce our relayer used). Never relay what's done.
  const reconciled = await reconcileBridgeTransfer(transfer);
  if (reconciled.minted) {
    emitWalletBalanceEvent(user.id);
    return Response.json({
      status: "minted",
      mintTxHash: reconciled.mintTxHash,
      explorerUrl: reconciled.mintTxHash
        ? explorerTxUrl(transfer.destChain as CctpChainId, reconciled.mintTxHash, mode)
        : undefined,
    });
  }

  const sourceChain = transfer.sourceChain as CctpChainId;
  const destChain = transfer.destChain as CctpChainId;
  const sourceCfg = chains[sourceChain];
  const destCfg = chains[destChain];
  if (!sourceCfg || !destCfg) {
    return apiError(400, "BAD_REQUEST", "Unsupported chain in transfer record");
  }

  // Manual-claim rows never paid the destination gas fee at burn time - that was the entire
  // point of choosing manual - so Fazer's relayer minting them would be a complete fee bypass.
  // The user keeps the escape the manual path always promised: claim with their own wallet gas.
  if (transfer.isManualClaim) {
    return apiError(
      422,
      "MANUAL_CLAIM_REQUIRED",
      `This bridge was sent as a manual claim and does not include destination gas - claim it with your own wallet on ${destCfg.name} instead.`,
    );
  }

  try {
    // CCTP V2 attestations expire ~24h after the burn; re-attest by nonce instead of minting
    // against a stale one, and let the next attempt refetch the refreshed attestation.
    if (attestationLikelyExpired(transfer.createdAt)) {
      const old = await fetchIrisV2Message(sourceCfg.domainId, transfer.burnTxHash, mode).catch(
        () => null,
      );
      if (old?.eventNonce) {
        await reattestCctpV2Attestation(old.eventNonce, mode);
      }
      return Response.json({
        status: "pending",
        message: "Circle attestation is being refreshed. Try again in a few moments.",
      });
    }

    const msg = await fetchIrisV2Message(sourceCfg.domainId, transfer.burnTxHash, mode);
    if (!msg || msg.status !== "complete" || !msg.message || !msg.attestation) {
      return Response.json({
        status: "pending",
        message: "Circle attestation is still in progress. Try again in a few moments.",
      });
    }

    const quote = await evaluateBridgeGasQuote(destChain, transfer.recipient, {
      userId: user.id,
      sourceChainId: sourceChain,
      networkMode: mode,
    });

    // Always relay via Fazer's destination relayer so users never need native gas on any chain
    let mintTxHash = "";
    let alreadyMinted = false;
    let actualCostCents: number | undefined;
    if (destCfg.isSolana) {
      const mintRecipientBytes32 =
        msg.message.length >= 434 ? (`0x${msg.message.slice(370, 434)}` as Hex) : undefined;
      const recipientAtaAddress = mintRecipientBytes32
        ? new PublicKey(hexToBytes(mintRecipientBytes32)).toBase58()
        : undefined;
      const res = await relayMintOnSolanaDestination({
        recipientSolanaAddress: transfer.recipient,
        recipientAtaAddress,
        sourceDomain: sourceCfg.domainId,
        sourceUsdcAddressHex: addressToBytes32(sourceCfg.usdcAddress as Address),
        messageHex: msg.message as Hex,
        attestationHex: msg.attestation as Hex,
        networkMode: mode,
      });
      mintTxHash = res.txHash ?? "";
      alreadyMinted = Boolean(res.alreadyMinted);
      if (res.costLamports !== undefined) {
        actualCostCents = await nativeGasToUsdCents(destChain, res.costLamports, mode).catch(
          () => undefined,
        );
      }
    } else {
      const res = await relayMintOnDestination(
        destChain,
        msg.message as Hex,
        msg.attestation as Hex,
        mode,
      );
      mintTxHash = res.txHash ?? "";
      alreadyMinted = Boolean(res.alreadyMinted);
      if (res.costWei !== undefined) {
        actualCostCents = await nativeGasToUsdCents(destChain, res.costWei, mode).catch(
          () => undefined,
        );
      }
    }

    if (!mintTxHash && !alreadyMinted) {
      return apiError(502, "SERVICE_UNAVAILABLE", "Mint transaction was not confirmed on-chain");
    }

    if (mintTxHash) {
      await recordSponsoredMint({
        burnTxHash: transfer.burnTxHash,
        destChain,
        mintTxHash,
        estimatedFeeUsd: quote.estimatedFeeUsd,
        actualCostCents,
        networkMode: mode,
      });
    } else {
      await markBridgeMintedByUser(transfer.burnTxHash, null, mode);
    }
    emitWalletBalanceEvent(user.id);

    return Response.json({
      status: "minted",
      mintTxHash: mintTxHash || null,
      explorerUrl: mintTxHash ? explorerTxUrl(destChain, mintTxHash, mode) : undefined,
    });
  } catch (err) {
    const axiosMsg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
    const rawMsg = axiosMsg || (err instanceof Error ? err.message : "Mint failed");
    // An expired attestation is retryable: re-attest and ask the user to try again shortly.
    if (isAttestationExpiredError(rawMsg)) {
      const old = await fetchIrisV2Message(sourceCfg.domainId, transfer.burnTxHash, mode).catch(
        () => null,
      );
      if (old?.eventNonce) {
        await reattestCctpV2Attestation(old.eventNonce, mode);
      }
      return Response.json({
        status: "pending",
        message: "Circle attestation expired and is being refreshed. Try again in a few moments.",
      });
    }
    const message = rawMsg.includes("may not be used to pay transaction fees")
      ? `Your ${destCfg.shortName} wallet has 0 ${destCfg.gasSymbol} to pay manual claim fees.`
      : sanitizeBridgeErrorMessage(rawMsg, destCfg.shortName);
    // Never fail a row for an infrastructure error, the row stays claimable and the sweeper's
    // reconcile pass repairs anything that actually minted. The raw error stays in the log.
    log.error("bridge mint attempt failed", {
      burn: transfer.burnTxHash,
      error: rawMsg,
      cause: err instanceof Error ? String((err as { cause?: unknown }).cause ?? "") : "",
    });
    return apiError(400, "BAD_REQUEST", message);
  }
}

export const maxDuration = 60;

export async function POST(request: Request) {
  return guarded("bridge/history/mint", () => handlePost(request));
}
