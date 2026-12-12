import { PublicKey } from "@solana/web3.js";
import { and, eq } from "drizzle-orm";
import { hexToBytes, type Address, type Hex } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { bridgeTransfers } from "@/db/schema";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import { recordSponsoredMint, sanitizeBridgeErrorMessage } from "@/lib/bridge-policy";
import { reconcileBridgeTransfer } from "@/lib/bridge-reconcile";
import { log } from "@/lib/log";
import {
  addressToBytes32,
  cctpChainsForMode,
  fetchIrisV2Message,
  getBridgeGasQuote,

  type CctpChainId,
} from "@/lib/cctp";
import { relayMintOnDestination } from "@/lib/bridge-relay";
import { apiError, badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { limitRequest } from "@/lib/rate-limit";
import { relayMintOnSolanaDestination } from "@/lib/solana-cctp";

const bodySchema = z.object({
  burnTxHash: z.string().min(10),
});

async function handlePost(request: Request) {
  const requestMode = networkModeFromRequest(request);
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const limited = await limitRequest(`admin-bridge-retry:${admin.id}`, 20);
  if (limited) return limited;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);

  const [transfer] = await db()
    .select()
    .from(bridgeTransfers)
    .where(and(eq(bridgeTransfers.burnTxHash, parsed.data.burnTxHash), eq(bridgeTransfers.networkMode, requestMode)))
    .limit(1);

  if (!transfer) {
    return apiError(404, "NOT_FOUND", "Bridge transfer not found");
  }
  if (transfer.status === "minted") {
    return apiError(400, "BAD_REQUEST", "Transfer is already minted");
  }

  // Self-heal first: a row failed by a transient error may already be minted on-chain, spending
  // relayer gas on it would just hit "Nonce already used".
  const reconciled = await reconcileBridgeTransfer(transfer);
  if (reconciled.minted) {
    return Response.json({ ok: true, mintTxHash: reconciled.mintTxHash, reconciled: true });
  }

  const mode = transfer.networkMode;
  const chains = cctpChainsForMode(mode);
  const sourceChain = transfer.sourceChain as CctpChainId;
  const destChain = transfer.destChain as CctpChainId;
  const sourceCfg = chains[sourceChain];
  const destCfg = chains[destChain];
  if (!sourceCfg || !destCfg) {
    return apiError(400, "BAD_REQUEST", "Unsupported chain in transfer record");
  }

  try {
    const msg = await fetchIrisV2Message(sourceCfg.domainId, transfer.burnTxHash, mode);
    if (!msg || msg.status !== "complete" || !msg.message || !msg.attestation) {
      return apiError(409, "BAD_REQUEST", "Iris attestation is not complete yet");
    }

    const quote = await getBridgeGasQuote(destChain, transfer.recipient, mode);
    let mintTxHash = "";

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
    } else {
      const res = await relayMintOnDestination(
        destChain,
        msg.message as Hex,
        msg.attestation as Hex,
      mode,
      );
      mintTxHash = res.txHash ?? "";
      if (!mintTxHash && res.alreadyMinted) {
        await reconcileBridgeTransfer(transfer);
        return Response.json({ ok: true, mintTxHash: null, reconciled: true });
      }
    }

    if (mintTxHash) {
      await recordSponsoredMint({
        burnTxHash: transfer.burnTxHash,
        destChain,
        mintTxHash,
        estimatedFeeUsd: quote.estimatedFeeUsd,
      networkMode: mode,
      });
    }
    await logAdminAction(admin, "bridge.transfer.retry", {
      burnTxHash: transfer.burnTxHash,
      mintTxHash,
      destChain,
    });

    return Response.json({ ok: true, mintTxHash });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Retry mint failed";
    // Log the raw error but never fail the row for an infrastructure problem, it stays retryable.
    log.error("admin bridge retry failed", { burn: transfer.burnTxHash, error: message });
    return apiError(500, "SERVICE_UNAVAILABLE", sanitizeBridgeErrorMessage(message, destCfg?.shortName));
  }
}

export async function POST(request: Request) {
  return guarded("admin/bridge/retry", () => handlePost(request));
}
