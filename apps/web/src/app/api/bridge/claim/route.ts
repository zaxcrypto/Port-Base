import { PublicKey } from "@solana/web3.js";
import { and, desc, eq } from "drizzle-orm";
import { hexToBytes, type Address, type Hex } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { bridgeTransfers } from "@/db/schema";
import { relayMintOnDestination, findCctpMintTxHash } from "@/lib/bridge-relay";
import {
  addressToBytes32,
  cctpChainListForMode,
  cctpChainsForMode,
  circleBlockchainForCctp,
  explorerTxUrl,
  RECEIVE_MESSAGE_GAS_LIMIT,
  type CctpChainId,
} from "@/lib/cctp";
import { circleWalletProvider, ensureCircleChainWallet } from "@/lib/circle";
import { apiError, badRequest, guarded } from "@/lib/http";
import { notifySafe } from "@/lib/notifications";
import { limitRequest } from "@/lib/rate-limit";
import { networkModeFromRequest } from "@/lib/network-mode";
import { checkRelayerHealth, sanitizeUserFacingTxError } from "@/lib/relayer-engine";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { relayMintOnSolanaDestination, solanaAddressToUsdcAtaBytes32, solanaConnection } from "@/lib/solana-cctp";
import {
  cctpMessageAmountUnits,
  checkRelayerClaimCaps,
  recordRelayerClaim,
  relayerClaimCapsFor,
} from "@/lib/bridge-claim-caps";
import { getGasUsdPrices } from "@/lib/cctp";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { ensureWallet } from "@/lib/wallets";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const claimSchema = z.object({
  destChain: z.enum(chainIds),
  message: z.string().regex(/^0x[0-9a-fA-F]+$/, "Invalid CCTP message"),
  attestation: z.string().regex(/^0x[0-9a-fA-F]+$/, "Invalid CCTP attestation"),
});

async function handlePost(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;
  const mode = networkModeFromRequest(request);
  const chains = cctpChainsForMode(mode);
  const chainList = cctpChainListForMode(mode);

  const limited = await limitRequest(`bridge-claim:${user.id}`, 10);
  if (limited) return limited;

  const parsed = claimSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);

  const { destChain, message, attestation } = parsed.data;
  const destCfg = chains[destChain];

  if (message.length < 434) {
    return apiError(400, "BAD_REQUEST", "Invalid CCTP V2 message payload");
  }
  const destinationDomain = Number.parseInt(message.slice(18, 26), 16);
  if (destinationDomain !== destCfg.domainId) {
    return apiError(400, "BAD_REQUEST", "Invalid CCTP V2 message payload");
  }
  const mintRecipientBytes32 = (`0x${message.slice(370, 434)}`).toLowerCase() as Hex;
  const recipientAtaAddress = destCfg.isSolana ? new PublicKey(hexToBytes(mintRecipientBytes32)).toBase58() : null;

  // A claim spends Fazer's destination relayer gas, so the message recipient must either be one of the
  // caller's own chain wallets in this network mode or the recipient of a bridge row they initiated.
  const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode: mode });
  const ownedRecipientBytes32 = new Set<string>();
  if (destCfg.isSolana) {
    const solWallet = await ensureCircleChainWallet(
      user.id,
      wallet.address as Address,
      circleBlockchainForCctp("solana", mode),
      mode,
    );
    if (!solWallet) return apiError(400, "BAD_REQUEST", "No Solana wallet available on this network");
    ownedRecipientBytes32.add(solanaAddressToUsdcAtaBytes32(solWallet.address, mode).toLowerCase());
  } else if (destChain === "arc") {
    ownedRecipientBytes32.add(addressToBytes32(wallet.address as Address).toLowerCase());
  } else {
    const chainWallet = await ensureCircleChainWallet(
      user.id,
      wallet.address as Address,
      circleBlockchainForCctp(destChain, mode),
      mode,
    );
    if (!chainWallet) return apiError(400, "BAD_REQUEST", "That chain is not available on this network");
    ownedRecipientBytes32.add(addressToBytes32(chainWallet.address as Address).toLowerCase());
  }

  const transferRows = await db()
    .select({ recipient: bridgeTransfers.recipient })
    .from(bridgeTransfers)
    .where(
      and(
        eq(bridgeTransfers.userId, user.id),
        eq(bridgeTransfers.networkMode, mode),
        eq(bridgeTransfers.destChain, destChain),
      ),
    )
    .orderBy(desc(bridgeTransfers.createdAt))
    .limit(100);
  const evmRecipientAddress = (`0x${mintRecipientBytes32.slice(-40)}`).toLowerCase();
  const matchesTransferRecipient = transferRows.some((row) => {
    if (destCfg.isSolana) {
      if (row.recipient === recipientAtaAddress) return true;
      try {
        return solanaAddressToUsdcAtaBytes32(row.recipient, mode).toLowerCase() === mintRecipientBytes32;
      } catch {
        return false;
      }
    }
    return row.recipient.toLowerCase() === evmRecipientAddress;
  });

  if (!ownedRecipientBytes32.has(mintRecipientBytes32) && !matchesTransferRecipient) {
    return apiError(403, "UNAUTHORIZED", "Bridge recipient does not belong to your account");
  }

  // Dust economics gate: a relayered claim spends Fazer's destination gas on a transfer that
  // never paid for it, so below the minimum the relayer simply does not move - the user can
  // still self-claim with their own gas. Solana additionally prices the recipient ATA rent into
  // the floor when the token account does not exist yet, since creating it is the relayer's cost.
  const amountUnits = cctpMessageAmountUnits(message);
  const caps = relayerClaimCapsFor(mode);
  let minimumUnits = caps.minAmountUnits;
  if (destCfg.isSolana && recipientAtaAddress) {
    try {
      const connection = solanaConnection(mode);
      const ataInfo = await connection.getAccountInfo(new PublicKey(recipientAtaAddress));
      if (!ataInfo) {
        const prices = await getGasUsdPrices().catch(() => null);
        const solUsd = prices?.solana ?? 120;
        // ~0.00204 SOL rent-exempt minimum for a token account, expressed in USDC base units.
        const rentUnits = BigInt(Math.ceil(0.00204 * solUsd * 1e6));
        minimumUnits += rentUnits;
      }
    } catch {
      // An unreadable chain cannot prove the ATA exists - price the rent in, the safe direction.
      const prices = await getGasUsdPrices().catch(() => null);
      const solUsd = prices?.solana ?? 120;
      minimumUnits += BigInt(Math.ceil(0.00204 * solUsd * 1e6));
    }
  }
  if (amountUnits < minimumUnits) {
    return apiError(
      422,
      "BELOW_RELAYER_MINIMUM",
      `This transfer is too small for Fazer to pay the destination gas - you can still claim it yourself with your own wallet on ${destCfg.name}.`,
    );
  }

  const capCheck = await checkRelayerClaimCaps({ userId: user.id, destChain, networkMode: mode });
  if (!capCheck.ok) {
    return apiError(
      503,
      "SERVICE_UNAVAILABLE",
      capCheck.reason === "user_cap"
        ? "Daily relayered claim limit reached - try again tomorrow or claim with your own wallet gas."
        : "Relayered claims are temporarily rate-limited on this chain - try again later or claim with your own wallet gas.",
    );
  }

  try {
    // Reconcile first before spending any relayer gas: if already minted, return the existing hash.
    if (!destCfg.isSolana) {
      const existingHash = await findCctpMintTxHash(destChain, message as Hex, mode);
      if (existingHash) {
        emitWalletBalanceEvent(user.id);
        return Response.json({
          circleTxId: existingHash,
          txHash: existingHash,
          destChain,
          explorerUrl: explorerTxUrl(destChain, existingHash, mode),
        });
      }
    }

    const health = await checkRelayerHealth(
      destChain,
      destCfg.isSolana ? 4_000_000n : RECEIVE_MESSAGE_GAS_LIMIT * 25_000_000_000n,
      db(),
      mode,
    );
    if (!health.healthy) {
      return apiError(
        503,
        "SERVICE_UNAVAILABLE",
        health.reason ?? `${destCfg.shortName} relayer is temporarily refilling gas, try again shortly`,
      );
    }

    if (destCfg.isSolana) {
      const sourceDomain = Number.parseInt(message.slice(10, 18), 16);
      const sourceCfg = chainList.find((c) => c.domainId === sourceDomain);
      if (!sourceCfg || sourceCfg.isSolana) {
        return apiError(400, "BAD_REQUEST", `Unsupported source domain ${sourceDomain} for Solana claim`);
      }
      const solRes = await relayMintOnSolanaDestination({
        recipientAtaAddress: recipientAtaAddress ?? undefined,
        sourceDomain,
        sourceUsdcAddressHex: addressToBytes32(sourceCfg.usdcAddress as Address),
        messageHex: message as Hex,
        attestationHex: attestation as Hex,
        networkMode: mode,
      });
      const txHash = solRes.txHash ?? "";
      if (!txHash && !solRes.alreadyMinted) {
        return apiError(502, "SERVICE_UNAVAILABLE", "Solana claim could not be confirmed");
      }
      if (txHash) {
        await recordRelayerClaim({ userId: user.id, destChain, networkMode: mode, mintTxHash: txHash, amountUnits });
      }

      emitWalletBalanceEvent(user.id);
      if (txHash) {
        await notifySafe(db(), {
          userId: user.id,
          networkMode: mode,
          type: "payment",
          title: "CCTP Bridge Completed",
          body: `Claimed bridged USDC on ${destCfg.name}.`,
          dedupeKey: `bridge-mint:${txHash.toLowerCase()}`,
          metadata: {
            category: "bridge",
            actionUrl: "/bridge?tab=history",
            actionLabel: "View Bridge",
            sourceChain: sourceCfg.id,
            destChain,
            status: "Completed",
          },
        });
      }

      return Response.json({
        circleTxId: txHash || null,
        txHash: txHash || null,
        alreadyMinted: !txHash,
        destChain,
        explorerUrl: txHash ? explorerTxUrl(destChain, txHash, mode) : undefined,
      });
    }

    const evmRes = await relayMintOnDestination(destChain, message as Hex, attestation as Hex, mode);
    const txHash = evmRes.txHash ?? "";
    if (!txHash && !evmRes.alreadyMinted) {
      return apiError(502, "SERVICE_UNAVAILABLE", `Claim transaction could not be confirmed on ${destCfg.name}`);
    }
    if (txHash) {
      await recordRelayerClaim({ userId: user.id, destChain, networkMode: mode, mintTxHash: txHash, amountUnits });
    }

    emitWalletBalanceEvent(user.id);
    if (txHash) {
      await notifySafe(db(), {
        userId: user.id,
        networkMode: mode,
        type: "payment",
        title: "CCTP Bridge Completed",
        body: `Claimed bridged USDC on ${destCfg.name}.`,
        dedupeKey: `bridge-mint:${txHash.toLowerCase()}`,
        metadata: {
          category: "bridge",
          actionUrl: "/bridge?tab=history",
          actionLabel: "View Bridge",
          destChain,
          status: "Completed",
        },
      });
    }

    return Response.json({
      circleTxId: txHash || null,
      txHash: txHash || null,
      alreadyMinted: !txHash,
      destChain,
      explorerUrl: txHash ? explorerTxUrl(destChain, txHash, mode) : undefined,
    });
  } catch (err) {
    return apiError(400, "BAD_REQUEST", sanitizeUserFacingTxError(err, destCfg.shortName));
  }
}

export const maxDuration = 60;

export async function POST(request: Request) {
  return guarded("bridge/claim", () => handlePost(request));
}
