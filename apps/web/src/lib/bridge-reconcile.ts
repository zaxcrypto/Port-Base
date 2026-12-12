import type { Database } from "@/db/client";
import {
  cctpChainsForMode,
  fetchIrisV2Message,
  type CctpChainId,
  type IrisV2Message,
} from "@/lib/cctp";
import { markBridgeMintedByUser, type BridgeTransferRow } from "@/lib/bridge-policy";
import { findCctpMintTxHash } from "@/lib/bridge-relay";
import { log } from "@/lib/log";
import { parseNetworkMode } from "@/lib/network-mode";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import type { Hex } from "viem";

/** The Iris fields that prove the destination mint landed (forwarded or relayer). */
export function irisMintTxHash(msg: IrisV2Message | null | undefined): string | null {
  if (msg?.destinationMintTxHash) return msg.destinationMintTxHash;
  // forwardTxHash can appear while forwarding is still pending: only trust it once Circle says done.
  const state = (msg?.forwardState ?? "").toUpperCase();
  return msg?.forwardTxHash && (state === "CONFIRMED" || state === "COMPLETE") ? msg.forwardTxHash : null;
}

/**
 * Self-healing check for a bridge row whose DB status may lag the chain: if Iris (or the
 * destination's MessageReceived log) shows the mint already happened, the row is marked minted
 * and the result reports the hash. Rows still 'minted' pass straight through. Never writes a
 * failure, reconcile only ever upgrades a row to minted or leaves it alone.
 *
 * Used by the sweeper, the history/check route, and the manual claim route so a row wrongly
 * marked 'failed' (or stuck 'burned') repairs itself instead of telling the user to claim.
 */
export async function reconcileBridgeTransfer(
  transfer: BridgeTransferRow,
  opts?: { database?: Database; fetchMessage?: () => Promise<IrisV2Message | null> },
): Promise<{ minted: boolean; mintTxHash: string | null }> {
  if (transfer.status === "minted") {
    return { minted: true, mintTxHash: transfer.mintTxHash };
  }
  const mode = parseNetworkMode(transfer.networkMode);
  const chains = cctpChainsForMode(mode);
  const sourceChain = transfer.sourceChain as CctpChainId;
  const destChain = transfer.destChain as CctpChainId;
  const sourceCfg = chains[sourceChain];
  const destCfg = chains[destChain];
  if (!sourceCfg || !destCfg || transfer.burnTxHash.startsWith("pending:")) {
    return { minted: false, mintTxHash: null };
  }

  const fetchMsg =
    opts?.fetchMessage ??
    (() => fetchIrisV2Message(sourceCfg.domainId, transfer.burnTxHash, mode).catch(() => null));

  try {
    const msg = await fetchMsg();
    // Primary signal: the actual destination mint hash (forwarded rows), forwardState values like
    // CONFIRMED/COMPLETE/PENDING/FAILED vary, so never key on them for "done".
    const mintHash = irisMintTxHash(msg);
    if (mintHash) {
      await markBridgeMintedByUser(transfer.burnTxHash, mintHash, mode);
      emitWalletBalanceEvent(transfer.userId);
      return { minted: true, mintTxHash: mintHash };
    }
    // Non-forwarded rows: the relayer (or a prior attempt) may have executed the nonce already.
    if (!transfer.forwarded && !destCfg.isSolana && msg?.message) {
      const txHash = await findCctpMintTxHash(destChain, msg.message as Hex, mode);
      if (txHash) {
        await markBridgeMintedByUser(transfer.burnTxHash, txHash, mode);
        emitWalletBalanceEvent(transfer.userId);
        return { minted: true, mintTxHash: txHash };
      }
    }
    return { minted: false, mintTxHash: null };
  } catch (err) {
    // Reconcile is best-effort: an Iris/RPC outage must never mark anything failed.
    log.warn("bridge reconcile failed", {
      burn: transfer.burnTxHash,
      error: err instanceof Error ? err.message : String(err),
    });
    return { minted: false, mintTxHash: null };
  }
}
