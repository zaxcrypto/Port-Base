import { requestBridgeRefresh } from "@/lib/bridge-refresh";
import { PublicKey } from "@solana/web3.js";
import { and, asc, eq, gte, isNull, like, lt, lte, notLike, or, sql } from "drizzle-orm";
import { hexToBytes, type Address, type Hex } from "viem";
import { db } from "@/db/client";
import { bridgeTransfers } from "@/db/schema";
import { sendAlerts } from "@/lib/alerts";
import {
  deferMintAttempt,
  markBridgeMintedByUser,
  recordMintAttemptError,
  recordSponsoredMint,
  reservedRelayerGasWei,
  unreservedRelayerGasForRow,
} from "@/lib/bridge-policy";
import {
  addressToBytes32,
  attestationLikelyExpired,
  cctpChainsForMode,
  fetchIrisV2Message,
  getBridgeGasQuote,
  isAttestationExpiredError,
  nativeGasToUsdCents,

  type CctpChainId,
} from "@/lib/cctp";
import { irisMintTxHash, reconcileBridgeTransfer } from "@/lib/bridge-reconcile";
import { relayMintOnDestination } from "@/lib/bridge-relay";
import { log } from "@/lib/log";
import { parseNetworkMode, type NetworkMode } from "@/lib/network-mode";
import { relayMintOnSolanaDestination } from "@/lib/solana-cctp";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";

const inFlightBurns = new Set<string>();

/** Retry deferral for unresolved/pending Iris attestations so delayed rows never starve newer ready rows. */
export const UNRESOLVED_RETRY_DELAY_MS = 60_000;
/** Abandoned `pending:` burn placeholders older than 15 minutes are cleaned up separately. */
export const ABANDONED_PENDING_PLACEHOLDER_MS = 15 * 60_000;

/**
 * Sweeps pending auto-mint `bridge_transfers` (`status = 'burned'`, `isManualClaim = false`),
 * polls Circle Iris attestation, and automatically relays destination mints on the backend.
 *
 * These transfers were already accepted as auto-mints and their destination gas was reserved at
 * burn time, so the sweeper never re-applies admin caps, it only retries with backoff and checks
 * the relayer still has the actual gas. A transfer only fails after MAX_MINT_ATTEMPTS retries.
 */
export async function sweepPendingBridgeMints(inputMode: NetworkMode = "mainnet"): Promise<{
  checked: number;
  minted: number;
  pending: number;
  failed: number;
}> {
  const mode = parseNetworkMode(inputMode);
  const chains = cctpChainsForMode(mode);
  const now = new Date();

  // Recover abandoned `pending:` burn placeholders separately so they never consume the sweep
  // window or linger indefinitely after a mid-burn crash.
  const abandonedCutoff = new Date(now.getTime() - ABANDONED_PENDING_PLACEHOLDER_MS);
  await db()
    .update(bridgeTransfers)
    .set({ status: "failed", errorMessage: "Bridge burn did not complete before timeout" })
    .where(
      and(
        eq(bridgeTransfers.networkMode, mode),
        eq(bridgeTransfers.status, "burned"),
        like(bridgeTransfers.burnTxHash, "pending:%"),
        lt(bridgeTransfers.createdAt, abandonedCutoff),
      ),
    )
    .catch(() => {});

  // Exclude `pending:` placeholders BEFORE `.limit(10)` and order by effective readiness time
  // (`COALESCE(next_attempt_at, created_at)`) so deferred rows rotate behind newer ready mints.
  const rows = await db()
    .select()
    .from(bridgeTransfers)
    .where(
      and(
        eq(bridgeTransfers.networkMode, mode),
        eq(bridgeTransfers.status, "burned"),
        eq(bridgeTransfers.isManualClaim, false),
        notLike(bridgeTransfers.burnTxHash, "pending:%"),
        or(isNull(bridgeTransfers.nextAttemptAt), lte(bridgeTransfers.nextAttemptAt, now)),
      ),
    )
    .orderBy(asc(sql`COALESCE(${bridgeTransfers.nextAttemptAt}, ${bridgeTransfers.createdAt})`))
    .limit(10);

  let minted = 0;
  let pending = 0;
  let failed = 0;

  for (const transfer of rows) {
    if (transfer.burnTxHash.startsWith("pending:")) continue;
    const flightKey = `${mode}:${transfer.burnTxHash}`;
    if (inFlightBurns.has(flightKey)) continue;
    inFlightBurns.add(flightKey);

    try {
      const sourceChain = transfer.sourceChain as CctpChainId;
      const destChain = transfer.destChain as CctpChainId;
      const sourceCfg = chains[sourceChain];
      const destCfg = chains[destChain];
      if (!sourceCfg || !destCfg) {
        await deferMintAttempt(transfer.burnTxHash, UNRESOLVED_RETRY_DELAY_MS, mode);
        continue;
      }

      const msg = await fetchIrisV2Message(sourceCfg.domainId, transfer.burnTxHash, mode).catch(
        () => null,
      );

      // Only re-attest when the transfer is >23h old AND Iris does not already have a complete
      // attestation ready to mint - an unconditional early return on immutable `createdAt` would
      // trap >23h transfers in an infinite re-attest loop. Actual on-chain expiry errors during
      // relay still trigger re-attestation in the catch block below.
      if (!(transfer.forwarded && irisMintTxHash(msg)) && (!msg || msg.status !== "complete" || !msg.attestation) && attestationLikelyExpired(transfer.createdAt)) {
        const refresh = await requestBridgeRefresh(msg?.eventNonce, mode, transfer.errorMessage);
        await deferMintAttempt(transfer.burnTxHash, refresh.delayMs, mode, refresh.accepted ? null : refresh.message);
        pending += 1;
        continue;
      }

      // Forwarded transfers: Circle performs the destination mint itself. forwardTxHash /
      // destinationMintTxHash signal a delivered mint; FAILED (or an attested burn with no forward
      // tx after 30min) falls back to our relayer when it has gas, otherwise the user self-claims.
      if (transfer.forwarded) {
        const mintedHash = irisMintTxHash(msg);
        if (mintedHash) {
          await markBridgeMintedByUser(transfer.burnTxHash, mintedHash, mode);
          emitWalletBalanceEvent(transfer.userId);
          minted += 1;
          continue;
        }
        const forwardFailed = msg?.forwardState?.toUpperCase().startsWith("FAIL") ?? false;
        const forwardTimedOut =
          msg?.status === "complete" &&
          Date.now() - transfer.createdAt.getTime() > 30 * 60_000;
        if (!forwardFailed && !forwardTimedOut) {
          await deferMintAttempt(transfer.burnTxHash, UNRESOLVED_RETRY_DELAY_MS, mode);
          pending += 1;
          continue;
        }
        if (!msg || msg.status !== "complete" || !msg.message || !msg.attestation) {
          await deferMintAttempt(transfer.burnTxHash, UNRESOLVED_RETRY_DELAY_MS, mode);
          pending += 1;
          continue;
        }
        log.error("bridge forwarding fallback", {
          burn: transfer.burnTxHash,
          forwardState: msg.forwardState ?? null,
        });
        void sendAlerts(
          db(),
          [
            {
              key: `bridge-forward-fallback:${destChain}`,
              text: `forwarding fallback on ${destCfg.name}: Circle forward ${msg.forwardState ?? "timed out"} for burn ${transfer.burnTxHash}`,
            },
          ],
          { webhookUrl: process.env.ALERT_WEBHOOK_URL },
        ).catch(() => {});
        // Fall through to the normal relayer mint below (destinationCaller is bytes32(0)).
      } else if (!msg || msg.status !== "complete" || !msg.message || !msg.attestation) {
        await deferMintAttempt(transfer.burnTxHash, UNRESOLVED_RETRY_DELAY_MS, mode);
        pending += 1;
        continue;
      }

      // Admin caps were already enforced when the burn was accepted, the sweeper only checks the
      // relayer still holds the gas this row reserved, then backs off (never fails) if it does not.
      const quote = await getBridgeGasQuote(destChain, transfer.recipient, mode);
      const relayerWei = BigInt(quote.relayerBalanceWei ?? "0");
      const reservedWei = await reservedRelayerGasWei(destChain, db(), mode);
      const neededWei =
        BigInt(transfer.reservedGasWei || "0") ||
        BigInt(quote.estimatedGasWei ?? "0") * 120n / 100n;
      // `reservedWei` includes this row, so remove this row once before comparing the relayer's
      // unreserved balance with this mint's requirement.
      const rowReservedWei = BigInt(transfer.reservedGasWei || "0");
      const unreservedRelayerWei = unreservedRelayerGasForRow({ relayerWei, reservedWei, rowReservedWei });
      if (!quote.relayerHasGas || unreservedRelayerWei < neededWei) {
        await deferMintAttempt(transfer.burnTxHash, 10 * 60_000, mode);
        void sendAlerts(
          db(),
          [
            {
              key: `bridge-relayer-gas:${mode}:${destChain}`,
              text: `bridge relayer gas low on ${destCfg.name} (${mode}): ${(quote.relayerBalanceUsd ?? 0).toFixed(2)} USD left, ${reservedWei} base units reserved by in-flight mints`,
            },
          ],
          { webhookUrl: process.env.ALERT_WEBHOOK_URL },
        ).catch(() => {});
        pending += 1;
        continue;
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

      // Circle's forwarder can mint concurrently with our fallback: "Nonce already used" means
      // the funds arrived, the transfer is done even without a hash we produced.
      if (!mintTxHash && alreadyMinted) {
        await markBridgeMintedByUser(transfer.burnTxHash, null, mode);
        emitWalletBalanceEvent(transfer.userId);
        minted += 1;
        continue;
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
        emitWalletBalanceEvent(transfer.userId);
        minted += 1;
      } else {
        await deferMintAttempt(transfer.burnTxHash, UNRESOLVED_RETRY_DELAY_MS, mode);
        pending += 1;
      }
    } catch (err) {
      failed += 1;
      const msg = err instanceof Error ? err.message : "Background auto-mint failed";
      // An expired attestation is not a failure: re-attest, then let the next attempt refetch.
      if (isAttestationExpiredError(msg)) {
        const old = await fetchIrisV2Message(
          chains[transfer.sourceChain as CctpChainId]?.domainId ?? 0,
          transfer.burnTxHash,
          mode,
        ).catch(() => null);
        const refresh = await requestBridgeRefresh(old?.eventNonce, mode, transfer.errorMessage);
        await deferMintAttempt(transfer.burnTxHash, refresh.delayMs, mode, refresh.accepted ? null : refresh.message);
        continue;
      }
      log.error("bridge auto-mint attempt failed", { burn: transfer.burnTxHash, error: msg });
      await recordMintAttemptError(transfer, msg).catch(() => {});
    } finally {
      inFlightBurns.delete(flightKey);
    }
  }

  // Reconcile rows marked 'failed' in the last week: a poll-loop error should never have failed
  // them, so a destination mint (forward hash or an already-used nonce) upgrades them back to
  // minted. Bounded per run; reconcile never writes failures.
  const failedRows = await db()
    .select()
    .from(bridgeTransfers)
    .where(
      and(
        eq(bridgeTransfers.networkMode, mode),
        eq(bridgeTransfers.status, "failed"),
        notLike(bridgeTransfers.burnTxHash, "pending:%"),
        eq(bridgeTransfers.isManualClaim, false),
        gte(bridgeTransfers.createdAt, new Date(Date.now() - 7 * 24 * 60 * 60_000)),
      ),
    )
    .orderBy(asc(bridgeTransfers.createdAt))
    .limit(5);

  for (const row of failedRows) {
    const rec = await reconcileBridgeTransfer(row).catch(() => ({ minted: false }));
    if (rec.minted) minted += 1;
  }

  return { checked: rows.length, minted, pending, failed };
}
