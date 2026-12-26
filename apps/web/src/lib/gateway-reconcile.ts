import { and, asc, eq, inArray, lt, or, isNotNull, isNull } from "drizzle-orm";
import { solanaConnection, solanaUsdcMintForMode } from "@/lib/solana-cctp";
import type { Hex } from "viem";
import { db } from "@/db/client";
import { gatewayDeposits, gatewayMints } from "@/db/schema";
import { formatUsdc } from "@/lib/chain";
import { cctpChainsForMode, publicClientForViemChain, type CctpChainId } from "@/lib/cctp";
import {
  gatewayMinterAddressForMode, solanaGatewayMinterProgramIdForMode,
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
export interface PersistedGatewayBundle {
  __fazerBundleVersion: 2;
  items: GatewayTransferSignedItem[];
  feeRecipientSolanaOwner?: string | null;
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
  if (typeof rec.enableForwarder !== "boolean" || (rec.networkMode !== "mainnet" && rec.networkMode !== "testnet") ||
    (rec.feeRecipientSolanaOwner != null && typeof rec.feeRecipientSolanaOwner !== "string") || rec.__fazerBundleVersion !== 2 || !Array.isArray(rec.items) || rec.items.length === 0) {
    return { ok: false, reason: "Legacy incomplete signed mint bundle; requires manual reconciliation" };
  }
  const items: GatewayTransferSignedItem[] = [];
  for (const item of rec.items) {
    if (!item || typeof item !== "object") {
      return { ok: false, reason: "Corrupt item in signed mint bundle; requires manual reconciliation" };
    }
    const entry = item as Record<string, unknown>;
    if (!entry.burnIntent || typeof entry.burnIntent !== "object" || typeof entry.signature !== "string" || !/^0x[0-9a-f]{130}$/i.test(entry.signature) || !("spec" in entry.burnIntent)) {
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
      enableForwarder: rec.enableForwarder,
      feeRecipientSolanaOwner: rec.feeRecipientSolanaOwner as string | null,
      networkMode: parseNetworkMode(rec.networkMode),
    },
  };
}

export type MintBroadcastStatus = "confirmed" | "failed" | "pending";

export interface GatewayReconcileDeps {
  verifyBroadcast?: (p: {
    destChain: CctpChainId;
    txHash: string;
    recipient: string;
    receiveUnits: bigint;
    createdAt: Date;
    mode: NetworkMode;
  }) => Promise<MintBroadcastStatus>;
  submitTransfer?: typeof submitGatewayTransfer;
  relayEvm?: typeof relayGatewayMintOnDestination;
  relaySolana?: typeof relayGatewayMintOnSolana;
  fetchBalances?: typeof fetchGatewayBalances;
}

// Missing receipts, even for old rows, do not prove that a broadcast was dropped.
export async function verifyGatewayMintBroadcast(
  p: Parameters<NonNullable<GatewayReconcileDeps["verifyBroadcast"]>>[0],
): Promise<MintBroadcastStatus> {
  const cfg = cctpChainsForMode(p.mode)[p.destChain];
  if (!cfg || !isValidTxHash(p.txHash) || p.receiveUnits <= 0n) return "pending";
  try {
    if (cfg.isSolana) {
      const tx = await solanaConnection(p.mode).getParsedTransaction(p.txHash, {
        commitment: "confirmed", maxSupportedTransactionVersion: 0,
      });
      if (!tx?.meta || tx.transaction.signatures[0] !== p.txHash) return "pending";
      if (tx.meta.err) return "failed";
      if (!tx.transaction.message.instructions.some(i => i.programId.equals(solanaGatewayMinterProgramIdForMode(p.mode)))) return "pending";
      const mint = solanaUsdcMintForMode(p.mode).toBase58();
      const { preTokenBalances, postTokenBalances } = tx.meta;
      if (!preTokenBalances || !postTokenBalances) return "pending";
      const total = (rows: typeof preTokenBalances) => rows.filter(b => b.owner === p.recipient && b.mint === mint)
        .reduce((sum, b) => sum + BigInt(b.uiTokenAmount.amount), 0n);
      return total(postTokenBalances) - total(preTokenBalances) >= p.receiveUnits ? "confirmed" : "pending";
    }
    if (!cfg.chain) return "pending";
    const receipt = await publicClientForViemChain(cfg.chain, undefined, p.mode).getTransactionReceipt({ hash: p.txHash as Hex });
    if (receipt.transactionHash.toLowerCase() !== p.txHash.toLowerCase()) return "pending";
    if (receipt.status === "reverted") return "failed";
    if (receipt.status !== "success" || receipt.to?.toLowerCase() !== gatewayMinterAddressForMode(p.mode).toLowerCase()) return "pending";
    const recipient = "0x" + p.recipient.slice(2).toLowerCase().padStart(64, "0");
    let delta = 0n;
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== cfg.usdcAddress.toLowerCase() ||
        log.topics[0] !== "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef") continue;
      if (log.topics[2]?.toLowerCase() === recipient) delta += BigInt(log.data);
      if (log.topics[1]?.toLowerCase() === recipient) delta -= BigInt(log.data);
    }
    return delta >= p.receiveUnits ? "confirmed" : "pending";
  } catch {
    return "pending";
  }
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
        lt(gatewayMints.updatedAt, signedCutoff),
        lt(gatewayMints.retryCount, MAX_GATEWAY_MINT_RETRIES),
      ),
    )
    .orderBy(asc(gatewayMints.updatedAt))
    .limit(10);

  for (const mint of staleSignedMints) {
    const extracted = extractPersistedGatewayBundle(mint.burnIntentJson);
    if (!extracted.ok || extracted.bundle.networkMode !== mode || extracted.bundle.enableForwarder !== mint.useForwarder) {
      await database
        .update(gatewayMints)
        .set({ retryCount: MAX_GATEWAY_MINT_RETRIES, errorMessage: extracted.ok ? "Bundle mismatch; requires manual reconciliation" : extracted.reason })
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
        .where(and(eq(gatewayMints.id, mint.id), eq(gatewayMints.status, "signed"), eq(gatewayMints.retryCount, mint.retryCount + 1)));
    } catch {
      const msg = "Signed mint reconciliation failed";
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
        or(isNotNull(gatewayMints.mintTxHash), and(lt(gatewayMints.updatedAt, signedCutoff), lt(gatewayMints.retryCount, MAX_GATEWAY_MINT_RETRIES))),
      ),
    )
    .orderBy(asc(gatewayMints.updatedAt))
    .limit(10);

  for (const mint of pendingMints) {
    if (!mint.attestation || !mint.attestationSig) continue;
    const destChain = mint.destChain as CctpChainId;
    // Never treat a broadcast hash as confirmed settlement: verify the destination receipt or
    // Solana signature status first. Pending stays attested; reverted/dropped clears the stale
    // hash for a safe retry; only verified success finalizes the row and notifies the user.
    if (mint.mintTxHash) {
      const broadcastState = await verifyBroadcast({
        destChain,
        txHash: mint.mintTxHash, recipient: mint.recipient, receiveUnits: mint.receiveUnits,
        createdAt: mint.createdAt,
        mode,
      });
      if (broadcastState === "confirmed") {
        const [won] = await database
          .update(gatewayMints)
          .set({ status: "finalized", finalizedAt: new Date(), errorMessage: null })
          .where(and(eq(gatewayMints.id, mint.id), eq(gatewayMints.status, "attested"), eq(gatewayMints.mintTxHash, mint.mintTxHash))).returning({id: gatewayMints.id});
        if (!won) continue;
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
        await database.update(gatewayMints).set({ updatedAt: new Date() }).where(eq(gatewayMints.id, mint.id));
        continue;
      }
      // Verified reverted or dropped: clear the stale broadcast hash before retrying below.
      await database
        .update(gatewayMints)
        .set({ mintTxHash: null, errorMessage: "Previous mint transaction reverted or dropped; retrying" })
        .where(and(eq(gatewayMints.id, mint.id), eq(gatewayMints.status, "attested"), eq(gatewayMints.mintTxHash, mint.mintTxHash)));
      if (mint.retryCount >= MAX_GATEWAY_MINT_RETRIES) continue;
    }
    // Atomically claim this retry slot so concurrent history/cron sweeps cannot double-relay.
    const [claimed] = await database
      .update(gatewayMints)
      .set({ retryCount: mint.retryCount + 1 })
      .where(
        and(
          eq(gatewayMints.id, mint.id),
          eq(gatewayMints.status, "attested"), isNull(gatewayMints.mintTxHash),
          eq(gatewayMints.retryCount, mint.retryCount),
        ),
      )
      .returning({ id: gatewayMints.id });
    if (!claimed) continue;

    retriedMints++;
    const persistBroadcastHash = async (mintTxHash: string) => {
      await database.update(gatewayMints).set({ mintTxHash })
        .where(and(eq(gatewayMints.id, mint.id), eq(gatewayMints.status, "attested"), eq(gatewayMints.retryCount, mint.retryCount + 1)));
    };
    const saved = extractPersistedGatewayBundle(mint.burnIntentJson);
    try {
      const { txHash } = chains[destChain]?.isSolana
        ? await relaySolanaFn({
            recipientSolanaOwner: mint.recipient,
            feeRecipientSolanaOwner: saved.ok ? saved.bundle.feeRecipientSolanaOwner : null,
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
      await persistBroadcastHash(txHash);
      if (await verifyBroadcast({ destChain, txHash, recipient: mint.recipient, receiveUnits: mint.receiveUnits, mode, createdAt: mint.createdAt }) !== "confirmed") continue;
      const [won] = await database
        .update(gatewayMints)
        .set({
          status: "finalized",
          mintTxHash: txHash,
          finalizedAt: new Date(),
          errorMessage: null,
        })
        .where(and(eq(gatewayMints.id, mint.id), eq(gatewayMints.status, "attested"), eq(gatewayMints.mintTxHash, txHash))).returning({id:gatewayMints.id});
      if (!won) continue;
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
    } catch {
      await database.update(gatewayMints).set({ errorMessage: "Mint confirmation unavailable" })
        .where(eq(gatewayMints.id, mint.id));
    }
  }

  return { finalizedDeposits, retriedMints, finalizedMints };
}
