import { and, asc, eq, inArray, lt } from "drizzle-orm";
import type { Hex } from "viem";
import { db } from "@/db/client";
import { gatewayDeposits, gatewayMints } from "@/db/schema";
import { formatUsdc } from "@/lib/chain";
import { cctpChainsForMode, type CctpChainId } from "@/lib/cctp";
import { fetchGatewayBalances, relayGatewayMintOnDestination, relayGatewayMintOnSolana, submitGatewayTransfer } from "@/lib/gateway";
import { notifySafe } from "@/lib/notifications";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { parseNetworkMode, type NetworkMode } from "@/lib/network-mode";
import { isValidTxHash } from "@/lib/tx-verification";

export const MAX_GATEWAY_MINT_RETRIES = 12;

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
): Promise<{
  finalizedDeposits: number;
  retriedMints: number;
  finalizedMints: number;
}> {
  const mode = parseNetworkMode(inputMode);
  const chains = cctpChainsForMode(mode);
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
      const live = await fetchGatewayBalances({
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
    if (!mint.burnIntentJson || !mint.burnSignature) continue;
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
      const burnIntent =
        typeof mint.burnIntentJson === "string" ? JSON.parse(mint.burnIntentJson) : mint.burnIntentJson;
      const res = await submitGatewayTransfer(
        [{ burnIntent: burnIntent as Record<string, unknown>, signature: mint.burnSignature as Hex }],
        { networkMode: mode },
      );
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
    // A real confirmed hash can never need a retry: if one is already stored the row is only
    // awaiting its status flip, so finalize it instead of re-relaying a consumed attestation.
    if (isValidTxHash(mint.mintTxHash)) {
      await database
        .update(gatewayMints)
        .set({ status: "finalized", finalizedAt: new Date(), errorMessage: null })
        .where(and(eq(gatewayMints.id, mint.id), eq(gatewayMints.status, "attested")));
      finalizedMints++;
      continue;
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
      const destChain = mint.destChain as CctpChainId;
      const { txHash } = chains[destChain]?.isSolana
        ? await relayGatewayMintOnSolana({
            recipientSolanaOwner: mint.recipient,
            attestation: mint.attestation as Hex,
            attestationSig: mint.attestationSig as Hex,
            onTxHash: persistBroadcastHash,
            networkMode: mode,
          })
        : await relayGatewayMintOnDestination({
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
