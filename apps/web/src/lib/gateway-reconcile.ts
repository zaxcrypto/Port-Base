import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { Connection } from "@solana/web3.js";
import type { Hex } from "viem";
import { db } from "@/db/client";
import { gatewayDeposits, gatewayMints } from "@/db/schema";
import { formatUsdc } from "@/lib/chain";
import { cctpChainsForMode, publicClientForViemChain, type CctpChainId } from "@/lib/cctp";
import {
  fetchGatewayBalances,
  relayGatewayMintOnDestination,
  relayGatewayMintOnSolana,
  submitGatewayTransfer,
  type GatewayTransferSignedItem,
} from "@/lib/gateway";
import { notifySafe } from "@/lib/notifications";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { parseNetworkMode, type NetworkMode } from "@/lib/network-mode";
import { isValidTxHash } from "@/lib/tx-verification";

export const MAX_GATEWAY_MINT_RETRIES = 12;
const EVM_DROPPED_TX_GRACE_MS = 5 * 60_000;
const SOLANA_DROPPED_TX_GRACE_MS = 2 * 60_000;

export interface PersistedGatewayBundle {
  __fazerBundleVersion: 2;
  items: GatewayTransferSignedItem[];
  enableForwarder: boolean;
  networkMode: NetworkMode;
}

/**
 * Extracts an immutable v2 signed Gateway bundle persisted before `/v1/transfer`.
 * Legacy v1 rows (which only saved the first allocation without `enableForwarder`) are explicitly
 * rejected so crash recovery never submits a mutated or partial transfer request.
 */
export function extractPersistedGatewayBundle(
  raw: unknown,
): { ok: true; bundle: PersistedGatewayBundle } | { ok: false; reason: string } {
  let obj: unknown = raw;
  if (typeof obj === "string") {
    try {
      obj = JSON.parse(obj);
    } catch {
      return { ok: false, reason: "Malformed signed mint bundle; requires manual reconciliation" };
    }
  }
  if (!obj || typeof obj !== "object") {
    return { ok: false, reason: "Missing signed mint bundle; requires manual reconciliation" };
  }
  const rec = obj as Record<string, unknown>;
  if (rec.__fazerBundleVersion !== 2 || !Array.isArray(rec.items) || rec.items.length === 0) {
    return { ok: false, reason: "Legacy incomplete signed mint bundle; requires manual reconciliation" };
  }
  const items: GatewayTransferSignedItem[] = [];
  for (const item of rec.items) {
    if (!item || typeof item !== "object") {
      return { ok: false, reason: "Corrupt item in signed mint bundle; requires manual reconciliation" };
    }
    const entry = item as Record<string, unknown>;
    if (!entry.burnIntent || typeof entry.burnIntent !== "object" || typeof entry.signature !== "string" || !entry.signature.startsWith("0x")) {
      return { ok: false, reason: "Incomplete signed mint item; requires manual reconciliation" };
    }
    items.push({
      burnIntent: entry.burnIntent as Record<string, unknown>,
      signature: entry.signature as Hex,
    });
  }
  return {
    ok: true,
    bundle: {
      __fazerBundleVersion: 2,
      items,
      enableForwarder: Boolean(rec.enableForwarder),
      networkMode: parseNetworkMode(rec.networkMode),
    },
  };
}

export type MintBroadcastStatus = "confirmed" | "failed" | "pending";

export interface GatewayReconcileDeps {
  verifyBroadcast?: (p: {
    destChain: CctpChainId;
    txHash: string;
    createdAt: Date;
    mode: NetworkMode;
  }) => Promise<MintBroadcastStatus>;
  submitTransfer?: typeof submitGatewayTransfer;
  relayEvm?: typeof relayGatewayMintOnDestination;
  relaySolana?: typeof relayGatewayMintOnSolana;
  fetchBalances?: typeof fetchGatewayBalances;
}

/**
 * Verifies a previously broadcast destination mint hash on-chain before any sweep is allowed to
 * finalize or retry it:
 * - `"confirmed"`: on-chain receipt/signature confirmed with zero error -> safe to finalize.
 * - `"failed"`: reverted receipt or expired/dropped tx past grace window -> safe to clear hash & retry.
 * - `"pending"`: still in mempool / confirming or RPC inconclusive -> keep attested, do NOT finalize or double-mint.
 */
export async function verifyGatewayMintBroadcast(p: {
  destChain: CctpChainId;
  txHash: string;
  createdAt: Date;
  mode: NetworkMode;
}): Promise<MintBroadcastStatus> {
  const chains = cctpChainsForMode(p.mode);
  const cfg = chains[p.destChain];
  if (!cfg) return "pending";

  if (cfg.isSolana) {
    try {
      const rpcUrl =
        p.mode === "mainnet"
          ? process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com"
          : process.env.SOLANA_DEVNET_RPC_URL?.trim() || "https://api.devnet.solana.com";
      const conn = new Connection(rpcUrl, "confirmed");
      const { value } = await conn.getSignatureStatuses([p.txHash], { searchTransactionHistory: true });
      const status = value[0];
      if (!status) {
        return Date.now() - p.createdAt.getTime() > SOLANA_DROPPED_TX_GRACE_MS ? "failed" : "pending";
      }
      if (status.err) return "failed";
      if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized") {
        return "confirmed";
      }
      return "pending";
    } catch {
      return "pending";
    }
  }

  if (!cfg.chain) return "pending";
  try {
    const client = publicClientForViemChain(cfg.chain, undefined, p.mode);
    const receipt = await client.getTransactionReceipt({ hash: p.txHash as Hex }).catch(() => null);
    if (receipt) {
      return receipt.status === "success" ? "confirmed" : "failed";
    }
    const pendingTx = await client.getTransaction({ hash: p.txHash as Hex }).catch(() => null);
    if (pendingTx) return "pending";
    return Date.now() - p.createdAt.getTime() > EVM_DROPPED_TX_GRACE_MS ? "failed" : "pending";
  } catch {
    return "pending";
  }
}

function isAttestationAlreadyUsedError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes("already used") ||
    lower.includes("already minted") ||
    lower.includes("used_transfer_spec_hash") ||
    lower.includes("transfer spec hash already") ||
    lower.includes("account already in use")
  );
}

/**
 * Shared Gateway reconciliation (#audit): the one implementation both the cron sweep and the
 * read-time trigger in `/api/gateway/history` run, so a row can never get permanently stuck at
 * a non-terminal status just because no cron happened to fire.
 *
 * - indexing/submitted deposits are reconciled against live Circle Gateway balances
 * - attested non-forwarder mints are re-relayed on the destination chain; the relayer waits for
 *   the on-chain receipt, so `finalized` is only ever written with a real confirmed tx hash
 */
export async function sweepPendingGatewayRows(
  database: ReturnType<typeof db> = db(),
  inputMode: NetworkMode = "mainnet",
  deps: GatewayReconcileDeps = {},
): Promise<{
  finalizedDeposits: number;
  retriedMints: number;
  finalizedMints: number;
}> {
  const mode = parseNetworkMode(inputMode);
  const chains = cctpChainsForMode(mode);
  const verifyBroadcast = deps.verifyBroadcast ?? verifyGatewayMintBroadcast;
  const submitTransferFn = deps.submitTransfer ?? submitGatewayTransfer;
  const relayEvmFn = deps.relayEvm ?? relayGatewayMintOnDestination;
  const relaySolanaFn = deps.relaySolana ?? relayGatewayMintOnSolana;
  const fetchBalancesFn = deps.fetchBalances ?? fetchGatewayBalances;
  let finalizedDeposits = 0;
  let retriedMints = 0;
  let finalizedMints = 0;

  // 1. Reconcile any indexing deposits older than 30s against live Gateway /v1/balances
  const pendingDeposits = await database
    .select()
    .from(gatewayDeposits)
    .where(and(eq(gatewayDeposits.networkMode, mode), inArray(gatewayDeposits.status, ["submitted", "indexing"])))
    .orderBy(asc(gatewayDeposits.createdAt))
    .limit(20);

  for (const dep of pendingDeposits) {
    try {
      const live = await fetchBalancesFn({
        depositor: dep.depositor,
        domains: [dep.sourceDomain],
        token: dep.token === "EURC" ? "EURC" : "USDC",
        networkMode: mode,
      });
      if (live.totalAvailableUsdc > 0) {
        await database
          .update(gatewayDeposits)
          .set({ status: "finalized", finalizedAt: new Date() })
          .where(eq(gatewayDeposits.id, dep.id));
        emitWalletBalanceEvent(dep.userId);
        finalizedDeposits++;
      }
    } catch {
      // leave in indexing for next sweep
    }
  }

  // 1b. Reconcile stale `signed` mints (older than 2m) whose transfer submission timed out
  // after persisting burnIntentJson + burnSignature so they can advance to `attested`.
  const signedCutoff = new Date(Date.now() - 2 * 60_000);
  const staleSignedMints = await database
    .select()
    .from(gatewayMints)
    .where(
      and(
        eq(gatewayMints.networkMode, mode),
        eq(gatewayMints.status, "signed"),
        lt(gatewayMints.createdAt, signedCutoff),
        lt(gatewayMints.retryCount, MAX_GATEWAY_MINT_RETRIES),
      ),
    )
    .orderBy(asc(gatewayMints.createdAt))
    .limit(10);

  for (const mint of staleSignedMints) {
    if (!mint.burnIntentJson) continue;
    const extracted = extractPersistedGatewayBundle(mint.burnIntentJson);
    if (!extracted.ok) {
      await database
        .update(gatewayMints)
        .set({ errorMessage: extracted.reason })
        .where(and(eq(gatewayMints.id, mint.id), eq(gatewayMints.status, "signed")));
      continue;
    }
    const [claimed] = await database
      .update(gatewayMints)
      .set({ retryCount: mint.retryCount + 1 })
      .where(
        and(
          eq(gatewayMints.id, mint.id),
          eq(gatewayMints.status, "signed"),
          eq(gatewayMints.retryCount, mint.retryCount),
        ),
      )
      .returning({ id: gatewayMints.id });
    if (!claimed) continue;
    try {
      const { bundle } = extracted;
      const res = await submitTransferFn(bundle.items, {
        enableForwarder: bundle.enableForwarder,
        networkMode: bundle.networkMode,
      });
      await database
        .update(gatewayMints)
        .set({
          status: "attested",
          transferId: res.transferId,
          attestation: res.attestation,
          attestationSig: res.signature,
          errorMessage: null,
        })
        .where(eq(gatewayMints.id, mint.id));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Signed mint reconciliation failed";
      await database
        .update(gatewayMints)
        .set({ errorMessage: msg })
        .where(eq(gatewayMints.id, mint.id));
    }
  }

  // 2. Retry any attested mints that did not finalize yet (non-forwarder)
  const pendingMints = await database
    .select()
    .from(gatewayMints)
    .where(
      and(
        eq(gatewayMints.networkMode, mode),
        eq(gatewayMints.status, "attested"),
        eq(gatewayMints.useForwarder, false),
        lt(gatewayMints.retryCount, MAX_GATEWAY_MINT_RETRIES),
      ),
    )
    .orderBy(asc(gatewayMints.createdAt))
    .limit(10);

  for (const mint of pendingMints) {
    if (!mint.attestation || !mint.attestationSig) continue;
    const destChain = mint.destChain as CctpChainId;
    // Never treat a broadcast hash as confirmed settlement: verify the destination receipt or
    // Solana signature status first. Pending stays attested; reverted/dropped clears the stale
    // hash for a safe retry; only verified success finalizes the row and notifies the user.
    if (mint.mintTxHash && isValidTxHash(mint.mintTxHash)) {
      const broadcastState = await verifyBroadcast({
        destChain,
        txHash: mint.mintTxHash,
        createdAt: mint.createdAt,
        mode,
      });
      if (broadcastState === "confirmed") {
        await database
          .update(gatewayMints)
          .set({ status: "finalized", finalizedAt: new Date(), errorMessage: null })
          .where(and(eq(gatewayMints.id, mint.id), eq(gatewayMints.status, "attested")));
        emitWalletBalanceEvent(mint.userId);
        const destName = chains[destChain]?.name ?? mint.destChain;
        await notifySafe(database, {
          userId: mint.userId,
          type: "payment",
          title: "Gateway Mint Completed",
          body: `Minted ${formatUsdc(mint.receiveUnits)} ${mint.token} on ${destName}.`,
          dedupeKey: `gateway-mint:${mint.id}`,
          networkMode: mode,
        });
        finalizedMints++;
        continue;
      }
      if (broadcastState === "pending") {
        // Still in flight on the destination chain - do not finalize and do not double-relay.
        continue;
      }
      // Verified reverted or dropped: clear the stale broadcast hash before retrying below.
      await database
        .update(gatewayMints)
        .set({ mintTxHash: null, errorMessage: "Previous mint transaction reverted or dropped; retrying" })
        .where(and(eq(gatewayMints.id, mint.id), eq(gatewayMints.status, "attested")));
    }
    // Atomically claim this retry slot so concurrent history/cron sweeps cannot double-relay.
    const [claimed] = await database
      .update(gatewayMints)
      .set({ retryCount: mint.retryCount + 1 })
      .where(
        and(
          eq(gatewayMints.id, mint.id),
          eq(gatewayMints.status, "attested"),
          eq(gatewayMints.retryCount, mint.retryCount),
        ),
      )
      .returning({ id: gatewayMints.id });
    if (!claimed) continue;

    retriedMints++;
    const persistBroadcastHash = (mintTxHash: string) => {
      void database
        .update(gatewayMints)
        .set({ mintTxHash })
        .where(eq(gatewayMints.id, mint.id))
        .catch(() => {});
    };
    try {
      const { txHash } = chains[destChain]?.isSolana
        ? await relaySolanaFn({
            recipientSolanaOwner: mint.recipient,
            attestation: mint.attestation as Hex,
            attestationSig: mint.attestationSig as Hex,
            onTxHash: persistBroadcastHash,
            networkMode: mode,
          })
        : await relayEvmFn({
            destChain,
            attestation: mint.attestation as Hex,
            attestationSig: mint.attestationSig as Hex,
            onTxHash: persistBroadcastHash,
            networkMode: mode,
          });
      await database
        .update(gatewayMints)
        .set({
          status: "finalized",
          mintTxHash: txHash,
          finalizedAt: new Date(),
          errorMessage: null,
        })
        .where(eq(gatewayMints.id, mint.id));
      emitWalletBalanceEvent(mint.userId);
      const destName = chains[mint.destChain as CctpChainId]?.name ?? mint.destChain;
      await notifySafe(database, {
        userId: mint.userId,
        type: "payment",
        title: "Gateway Mint Completed",
        body: `Minted ${formatUsdc(mint.receiveUnits)} ${mint.token} on ${destName}.`,
        dedupeKey: `gateway-mint:${mint.id}`,
        networkMode: mode,
      });
      finalizedMints++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Sweeper mint retry failed";
      if (isAttestationAlreadyUsedError(msg)) {
        // The prior broadcast landed on-chain before a crash; finalize so the row is never stranded.
        await database
          .update(gatewayMints)
          .set({
            status: "finalized",
            finalizedAt: new Date(),
            errorMessage: null,
          })
          .where(eq(gatewayMints.id, mint.id));
        emitWalletBalanceEvent(mint.userId);
        finalizedMints++;
        continue;
      }
      await database
        .update(gatewayMints)
        .set({ errorMessage: msg })
        .where(eq(gatewayMints.id, mint.id));
    }
  }

  return { finalizedDeposits, retriedMints, finalizedMints };
}
