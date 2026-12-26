import { and, eq, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  bridgeTransfers,
  circleWebhookEvents,
  fazerTransfers,
  gatewayDeposits,
  gatewayMints,
  payments,
  wallets,
} from "@/db/schema";
import { formatUsdc } from "./chain";
import {
  cctpChainListForMode,
  cctpChainsForMode,
  circleBlockchainForCctp,
  type CctpChainId,
} from "./cctp";
import { sweepPendingBridgeMints } from "./bridge-sweeper";
import { afterRequestScope, armChainSync } from "./chain-sync-jobs";
import { circleTransactionDetails, resolveUserIdForCircleWallet } from "./circle";
import { circlePublicKeyFetcher, createWebhookVerifier } from "./circle-webhooks";
import { getCircleEnvironmentConfig } from "./env";
import { sweepPendingGatewayRows } from "./gateway-reconcile";
import { apiError } from "./http";
import { isCircleBlockchainAllowed, parseNetworkMode, type NetworkMode } from "./network-mode";
import { MAX_WEBHOOK_BODY_BYTES, readBodyCapped } from "./request-body";
import { notifySafe } from "./notifications";
import { trackingDeps } from "./services";
import { CIRCLE_DONE, syncPayment } from "./tracking";
import { emitWalletBalanceEvent } from "./wallet-events";

export type CircleWebhookKind = "wallets" | "gateway";

const verifiers = new Map<NetworkMode, ReturnType<typeof createWebhookVerifier>>();

function verifierFor(mode: NetworkMode) {
  const cached = verifiers.get(mode);
  if (cached) return cached;
  const config = getCircleEnvironmentConfig(mode);
  const verifier = createWebhookVerifier(circlePublicKeyFetcher(config.apiKey, fetch, config.apiBaseUrl));
  verifiers.set(mode, verifier);
  return verifier;
}

/** Test hook: public keys are cached per isolated environment in production. */
export function resetCircleWebhookVerifiersForTests(): void {
  verifiers.clear();
}

interface CircleWebhookBody {
  notificationId?: unknown;
  notificationType?: unknown;
  notification?: {
    id?: unknown;
    walletId?: unknown;
    refId?: unknown;
    txHash?: unknown;
    transactionHash?: unknown;
    transferId?: unknown;
    blockchain?: unknown;
    chain?: unknown;
    sourceChain?: unknown;
    destinationChain?: unknown;
  };
}

function circleStyleBlockchain(value: unknown): string | null {
  return typeof value === "string" && /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(value) ? value : null;
}

function payloadBlockchainAllowed(mode: NetworkMode, body: CircleWebhookBody): boolean {
  const values = [
    body.notification?.blockchain,
    body.notification?.chain,
    body.notification?.sourceChain,
    body.notification?.destinationChain,
  ];
  for (const value of values) {
    const blockchain = circleStyleBlockchain(value);
    if (blockchain && !isCircleBlockchainAllowed(mode, blockchain)) return false;
  }
  return true;
}

async function claimWebhookDelivery(mode: NetworkMode, notificationId: string, kind: CircleWebhookKind): Promise<boolean> {
  const inserted = await db()
    .insert(circleWebhookEvents)
    .values({ networkMode: mode, notificationId, subscriptionType: kind })
    .onConflictDoNothing({ target: [circleWebhookEvents.networkMode, circleWebhookEvents.notificationId] })
    .returning({ notificationId: circleWebhookEvents.notificationId });
  return inserted.length > 0;
}

async function releaseWebhookDelivery(mode: NetworkMode, notificationId: string): Promise<void> {
  await db()
    .delete(circleWebhookEvents)
    .where(and(eq(circleWebhookEvents.networkMode, mode), eq(circleWebhookEvents.notificationId, notificationId)))
    .catch(() => {});
}

/**
 * Handles one verified Circle notification in exactly one network environment. The webhook payload is
 * never trusted as financial state: after signature, mode-chain and replay validation, the original
 * synchronization code re-reads Circle and chain state before mutating rows scoped to the same mode.
 */
export async function handleCircleWebhookPost(
  request: Request,
  inputMode: unknown,
  kind: CircleWebhookKind,
): Promise<Response> {
  const mode = parseNetworkMode(inputMode);
  const signature = request.headers.get("x-circle-signature");
  const keyId = request.headers.get("x-circle-key-id");
  if (!signature || !keyId) return apiError(401, "UNAUTHORIZED", "Invalid signature");

  const capped = await readBodyCapped(request, MAX_WEBHOOK_BODY_BYTES);
  if (!capped.ok) return apiError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
  const rawBody = capped.text;
  if (!(await verifierFor(mode)({ rawBody, signature, keyId }))) {
    return apiError(401, "UNAUTHORIZED", "Invalid signature");
  }
  if (!rawBody.trim()) return new Response(null, { status: 200 });

  let body: CircleWebhookBody;
  try {
    body = JSON.parse(rawBody) as CircleWebhookBody;
  } catch {
    return apiError(400, "BAD_REQUEST", "Invalid JSON payload");
  }

  if (!payloadBlockchainAllowed(mode, body)) {
    return apiError(400, "NETWORK_MODE_MISMATCH", "Event blockchain does not belong to this network mode");
  }

  const notificationId = typeof body.notificationId === "string" ? body.notificationId : null;
  if (!notificationId) return apiError(400, "BAD_REQUEST", "Missing notification ID");
  const firstDelivery = await claimWebhookDelivery(mode, notificationId, kind);
  if (!firstDelivery) return new Response(null, { status: 200 });

  try {
    return await processClaimedCircleWebhook(mode, kind, body);
  } catch (err) {
    // Roll back the seen marker so Circle's retry is not dropped as a duplicate after a transient failure.
    await releaseWebhookDelivery(mode, notificationId);
    throw err;
  }
}

async function processClaimedCircleWebhook(
  mode: NetworkMode,
  kind: CircleWebhookKind,
  body: CircleWebhookBody,
): Promise<Response> {
  const notificationType = typeof body.notificationType === "string" ? body.notificationType : "";
  const txId = body.notification?.id;
  if (kind === "wallets" && notificationType.startsWith("transactions.") && typeof txId === "string") {
    const details = await circleTransactionDetails(txId, mode).catch(() => null);
    if (details && !isCircleBlockchainAllowed(mode, details.blockchain)) {
      return apiError(400, "NETWORK_MODE_MISMATCH", "Event blockchain does not belong to this network mode");
    }

    // Terminal transactions are the event source that finalizes everything else: nudge the
    // idempotent bridge/gateway sweeps right away (fast path) and re-arm the QStash hop chain
    // (slow path), so no interval or hot polling ever runs. The sweeps are cheap no-ops when
    // nothing is pending, and the chain stops itself once every row is terminal.
    if (details && CIRCLE_DONE.has(details.state)) {
      const site = process.env.BETTER_AUTH_URL?.trim() ?? "";
      afterRequestScope(async () => {
        await Promise.all([
          sweepPendingBridgeMints(mode).catch(() => null),
          sweepPendingGatewayRows(db(), mode).catch(() => null),
        ]);
        if (site) await armChainSync({ site, mode });
      });
    }

    const [row] = await db()
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.networkMode, mode),
          or(eq(payments.circleTxId, txId), eq(payments.circleApproveTxId, txId)),
        ),
      );
    if (row) await syncPayment(db(), row.id, trackingDeps(mode));

    const directRefId = typeof body.notification?.refId === "string" ? body.notification.refId : null;
    const walletId = typeof body.notification?.walletId === "string" ? body.notification.walletId : null;
    let affectedUserId = directRefId;
    if (!affectedUserId && walletId) {
      const [walletRow] = await db()
        .select({ userId: wallets.userId })
        .from(wallets)
        .where(and(eq(wallets.circleWalletId, walletId), eq(wallets.networkMode, mode)));
      affectedUserId = walletRow?.userId ?? (await resolveUserIdForCircleWallet(walletId, mode).catch(() => null));
    }
    if (affectedUserId) {
      // Awaited so the cross-instance pg_notify fan-out finishes before the serverless
      // response completes - otherwise the instance could freeze with the publish in flight
      // and streams on sibling instances would never learn of the deposit.
      await emitWalletBalanceEvent(affectedUserId);
      if (details && details.transactionType === "INBOUND" && CIRCLE_DONE.has(details.state)) {
        const rawHash = details.txHash?.trim() ?? "";
        const lowerHash = rawHash.toLowerCase();
        let alreadyCovered = Boolean(row);
        if (!alreadyCovered && rawHash) {
          const [fazerHit, paymentHit, bridgeHit, gatewayHit] = await Promise.all([
            db()
              .select({ id: fazerTransfers.id })
              .from(fazerTransfers)
              .where(and(eq(fazerTransfers.networkMode, mode), sql`lower(${fazerTransfers.txHash}) = ${lowerHash}`))
              .limit(1),
            db()
              .select({ id: payments.id })
              .from(payments)
              .where(
                and(
                  eq(payments.networkMode, mode),
                  or(
                    eq(payments.txHash, lowerHash),
                    eq(payments.claimTxHash, lowerHash),
                    eq(payments.refundTxHash, lowerHash),
                  ),
                ),
              )
              .limit(1),
            db()
              .select({ id: bridgeTransfers.id })
              .from(bridgeTransfers)
              .where(and(eq(bridgeTransfers.networkMode, mode), sql`lower(${bridgeTransfers.mintTxHash}) = ${lowerHash}`))
              .limit(1),
            db()
              .select({ id: gatewayMints.id })
              .from(gatewayMints)
              .where(and(eq(gatewayMints.networkMode, mode), sql`lower(${gatewayMints.mintTxHash}) = ${lowerHash}`))
              .limit(1),
          ]);
          alreadyCovered = fazerHit.length > 0 || paymentHit.length > 0 || bridgeHit.length > 0 || gatewayHit.length > 0;
        }
        if (!alreadyCovered) {
          const matchedChain = cctpChainListForMode(mode).find((c) => circleBlockchainForCctp(c.id, mode) === details.blockchain);
          const networkName = matchedChain?.name ?? details.blockchain;
          const rawAmount = details.amounts[0];
          const parsedAmount = rawAmount ? Number(rawAmount) : Number.NaN;
          const amountLabel = Number.isFinite(parsedAmount) && parsedAmount > 0 ? `${parsedAmount.toFixed(2)} USDC` : "USDC";
          await notifySafe(db(), {
            userId: affectedUserId,
            networkMode: mode,
            type: "payment",
            title: "USDC Received",
            body: `Received ${amountLabel} on ${networkName}.`,
            dedupeKey: `circle-deposit:${txId}`,
          });
        }
      }
    }
  } else if (kind === "gateway" && notificationType === "gateway.deposit.finalized") {
    // Re-verify against Circle Gateway's authoritative state instead of blindly trusting the webhook payload.
    await sweepPendingGatewayRows(db(), mode);
    const txHash =
      typeof body.notification?.txHash === "string"
        ? body.notification.txHash
        : typeof body.notification?.transactionHash === "string"
          ? body.notification.transactionHash
          : null;
    if (txHash) {
      const [dep] = await db()
        .select()
        .from(gatewayDeposits)
        .where(and(eq(gatewayDeposits.txHash, txHash), eq(gatewayDeposits.networkMode, mode)))
        .limit(1);
      if (dep?.userId) {
        await emitWalletBalanceEvent(dep.userId);
        if (dep.status === "finalized") {
          await notifySafe(db(), {
            userId: dep.userId,
            networkMode: mode,
            type: "payment",
            title: "Gateway Deposit Indexed",
            body: `${formatUsdc(dep.amountUnits)} ${dep.token} is now available in your Unified Gateway balance.`,
            dedupeKey: `gateway-deposit:${dep.id}`,
          });
        }
      }
    }
  } else if (
    kind === "gateway" &&
    (notificationType === "gateway.mint.finalized" || notificationType === "gateway.mint.forwarded")
  ) {
    // Re-verify against Circle Gateway / destination chain rather than trusting raw webhook status alone.
    await sweepPendingGatewayRows(db(), mode);
    const transferId = typeof body.notification?.transferId === "string" ? body.notification.transferId : null;
    const txHash =
      typeof body.notification?.txHash === "string"
        ? body.notification.txHash
        : typeof body.notification?.transactionHash === "string"
          ? body.notification.transactionHash
          : null;
    if (transferId || txHash) {
      const condition = transferId
        ? eq(gatewayMints.transferId, transferId)
        : eq(gatewayMints.mintTxHash, txHash!);
      const [mint] = await db()
        .select()
        .from(gatewayMints)
        .where(and(condition, eq(gatewayMints.networkMode, mode)))
        .limit(1);
      if (mint?.userId) {
        await emitWalletBalanceEvent(mint.userId);
        if (mint.status === "finalized") {
          const destName = cctpChainsForMode(mode)[mint.destChain as CctpChainId]?.name ?? mint.destChain;
          await notifySafe(db(), {
            userId: mint.userId,
            networkMode: mode,
            type: "payment",
            title: "Gateway Mint Completed",
            body: `Minted ${formatUsdc(mint.receiveUnits)} ${mint.token} on ${destName}.`,
            dedupeKey: `gateway-mint:${mint.id}`,
          });
        }
      }
    }
  }
  return new Response(null, { status: 200 });
}
