import { connection } from "next/server";
import { and, eq, or, sql } from "drizzle-orm";
import { formatUnits } from "viem";
import { db, ensureDbWarm } from "@/db/client";
import { bridgeTransfers, fazerTransfers, gatewayMints, notifications, payments, wallets } from "@/db/schema";
import { apiError, guarded } from "@/lib/http";
import {
  alreadySeen,
  claimCdpDeliveryDb,
  isReplayedDelivery,
  markDeliveryProcessed,
  normalizeEvent,
  releaseCdpDeliveryDb,
  verifySignature,
  type CdpTransferEvent,
} from "@/lib/cdp-webhook";
import { syncBaseUsdcWatermarkSilent } from "@/lib/incoming-deposit";
import { log } from "@/lib/log";
import { compactNotificationAmount } from "@/lib/notification-assets";
import { notifySafe } from "@/lib/notifications";
import { MAX_WEBHOOK_BODY_BYTES, readBodyCapped } from "@/lib/request-body";
import { BASE_USDC_ADDRESS } from "@/lib/swap";
import { notifyUserEmail, renderIncomingDepositEmail } from "@/lib/transactional-emails";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { getTokenizedStockCatalogSync } from "@/lib/tokenized-stock-catalog-server";
import { registryEntryByContract } from "@/lib/tokenized-stock-registry";

export const maxDuration = 15;

type CdpWebhookPayload = CdpTransferEvent & { events?: CdpTransferEvent[]; eventType?: string; data?: CdpTransferEvent };

// Every live positive-supply B20 contract is tracked, not just the legacy seeds - an incoming
// secondary-stock transfer must wake the recipient's stream exactly like a primary one does.
const TRACKED_CONTRACTS = new Set(
  [
    BASE_USDC_ADDRESS,
    ...getTokenizedStockCatalogSync().map((entry) => entry.contractAddress),
  ].map((address) => address.toLowerCase()),
);

/**
 * CDP webhook: verified Base Mainnet ERC20 transfer events for USDC and the live B20 tokenized
 * stocks wake the recipient's wallet stream. Signature verification fails closed: no secret
 * configured means the endpoint stays dark, a bad signature is a 401, and the raw body is read
 * byte-capped before anything else happens.
 */
export async function POST(request: Request) {
  return guarded("webhooks/cdp", async () => {
    await connection();
    const secret = process.env.CDP_WEBHOOK_SECRET;
    if (!secret) {
      log.error("cdp webhook received but CDP_WEBHOOK_SECRET is not configured");
      return apiError(503, "SERVICE_UNAVAILABLE", "Webhook not configured");
    }

    const signature =
      request.headers.get("x-webhook-signature") ?? request.headers.get("x-hook0-signature") ?? request.headers.get("x-cdp-signature") ?? "";
    if (!signature.trim()) return apiError(401, "UNAUTHORIZED", "Invalid webhook signature");
    const capped = await readBodyCapped(request, MAX_WEBHOOK_BODY_BYTES);
    if (!capped.ok) return apiError(413, "PAYLOAD_TOO_LARGE", "Webhook body too large");
    if (!verifySignature(capped.text, signature, secret, request.headers)) {
      return apiError(401, "UNAUTHORIZED", "Invalid webhook signature");
    }
    // Verbatim replay inside the verify window: acknowledge without re-processing.
    if (isReplayedDelivery(signature)) return Response.json({ ok: true, replay: true });

    let payload: CdpWebhookPayload | null = null;
    try {
      payload = JSON.parse(capped.text) as CdpWebhookPayload | null;
    } catch {
      return apiError(400, "BAD_REQUEST", "Malformed webhook payload");
    }

    const events: CdpTransferEvent[] = payload?.events ?? (payload?.data ? [payload.data] : payload ? [payload] : []);
    if (!Array.isArray(events) || events.some((event) => !event || typeof event !== "object" || Array.isArray(event))) {
      return apiError(400, "BAD_REQUEST", "Malformed webhook events");
    }
    await ensureDbWarm();
    const database = db();
    if (!database) return apiError(503, "SERVICE_UNAVAILABLE", "Webhook storage unavailable");
    // Cross-instance replay protection backed by Postgres (with in-memory fast path).
    const freshDelivery = await claimCdpDeliveryDb(database, signature);
    if (!freshDelivery) return Response.json({ ok: true, replay: true });

    let matched = 0;
    try {
      for (const raw of events) {
      const event = normalizeEvent(raw);
      const contract = event.contract;
      if (!TRACKED_CONTRACTS.has(contract)) continue;
      const recipient = event.to;
      if (!/^0x[0-9a-f]{40}$/.test(recipient)) continue;

      const [row] = await database
        .select({ userId: wallets.userId })
        .from(wallets)
        .where(and(eq(wallets.networkMode, "mainnet"), sql`lower(${wallets.address}) = ${recipient}`))
        .limit(1);
      if (!row) continue;
      if (alreadySeen(event)) continue;

      matched += 1;
      // Awaited so the cross-instance pg_notify fan-out completes before serverless freezes.
      await emitWalletBalanceEvent(row.userId).catch(() => {});

      // Registry-driven identity: any live B20 contract resolves to its canonical bare ticker
      // and exact decimals, never the seed-era fixed 8.
      const isUsdc = contract === BASE_USDC_ADDRESS.toLowerCase();
      const stock = registryEntryByContract(contract);
      const tokenSymbol = isUsdc ? "USDC" : (stock?.bareTicker ?? "TOKEN");
      const decimals = isUsdc ? 6 : (stock?.decimals ?? 8);
      const rawAmount = event.amount;
      let displayAmount = rawAmount;
      if (/^\d+$/.test(rawAmount)) {
        try {
          displayAmount = formatUnits(BigInt(rawAmount), decimals);
        } catch { /* keep raw */ }
      }
      if (!displayAmount || !/^\d/.test(displayAmount)) displayAmount = "0";
      const compactAmount = compactNotificationAmount(displayAmount) ?? displayAmount;

      // Skip instant deposit alerts for internal Fazer flows (P2P sends, escrow claims/refunds,
      // swaps, vault actions, CCTP bridge mints, gateway mints) that already notify on their own.
      let alreadyCovered = false;
      const rawHash = event.transactionHash?.trim() ?? "";
      const lowerHash = rawHash.toLowerCase();
      if (lowerHash) {
        const [fazerHit, paymentHit, bridgeHit, gatewayHit, notificationHit] = await Promise.all([
          database
            .select({ id: fazerTransfers.id })
            .from(fazerTransfers)
            .where(and(eq(fazerTransfers.networkMode, "mainnet"), sql`lower(${fazerTransfers.txHash}) = ${lowerHash}`))
            .limit(1)
            .catch(() => [] as Array<{ id: string }>),
          database
            .select({ id: payments.id })
            .from(payments)
            .where(
              and(
                eq(payments.networkMode, "mainnet"),
                or(
                  eq(payments.txHash, lowerHash),
                  eq(payments.claimTxHash, lowerHash),
                  eq(payments.refundTxHash, lowerHash),
                ),
              ),
            )
            .limit(1)
            .catch(() => [] as Array<{ id: string }>),
          database
            .select({ id: bridgeTransfers.id })
            .from(bridgeTransfers)
            .where(and(eq(bridgeTransfers.networkMode, "mainnet"), sql`lower(${bridgeTransfers.mintTxHash}) = ${lowerHash}`))
            .limit(1)
            .catch(() => [] as Array<{ id: string }>),
          database
            .select({ id: gatewayMints.id })
            .from(gatewayMints)
            .where(and(eq(gatewayMints.networkMode, "mainnet"), sql`lower(${gatewayMints.mintTxHash}) = ${lowerHash}`))
            .limit(1)
            .catch(() => [] as Array<{ id: string }>),
          database
            .select({ id: notifications.id })
            .from(notifications)
            .where(
              and(
                eq(notifications.userId, row.userId),
                eq(notifications.networkMode, "mainnet"),
                sql`lower(${notifications.metadata}->>'txHash') = ${lowerHash}`,
              ),
            )
            .limit(1)
            .catch(() => [] as Array<{ id: string }>),
        ]);
        alreadyCovered =
          fazerHit.length > 0 ||
          paymentHit.length > 0 ||
          bridgeHit.length > 0 ||
          gatewayHit.length > 0 ||
          notificationHit.length > 0;
      }

      if (!alreadyCovered && Number(displayAmount) > 0) {
        await notifySafe(database, {
          userId: row.userId,
          networkMode: "mainnet",
          type: "payment",
          title: isUsdc ? "Deposit Received" : `${tokenSymbol} Received`,
          body: `+${compactAmount} ${tokenSymbol} received on Base`,
          dedupeKey: lowerHash
            ? `cdp-deposit:${lowerHash}:${event.logIndex ?? 0}:${row.userId}`
            : `cdp-deposit:${row.userId}:${contract}:${rawAmount}`,
          metadata: {
            category: "payment",
            actionUrl: "/activity",
            actionLabel: "View Activity",
            ...(isUsdc ? { amountUsdc: compactAmount } : {}),
            assetSymbol: tokenSymbol,
            chain: "Base",
            status: "Completed",
            ...(rawHash ? { txHash: rawHash } : {}),
          },
        });
      }

      // Advance the DB watermark silently so the next /api/wallet call never double-notifies.
      if (isUsdc && /^\d+$/.test(rawAmount)) {
        try {
          const deltaUnits = BigInt(rawAmount);
          if (deltaUnits > 0n) {
            await syncBaseUsdcWatermarkSilent(database, {
              userId: row.userId,
              walletAddress: recipient,
              expectedDeltaUnits: deltaUnits,
            });
          }
        } catch {
          // Best-effort watermark sync must never fail the webhook response.
        }
      }

      if (event.transactionHash) {
        notifyUserEmail(database, row.userId, renderIncomingDepositEmail({
          amount: displayAmount,
          token: tokenSymbol,
          fromAddress: event.from,
          txHash: event.transactionHash,
        }));
      }
      log.info("cdp deposit event matched", {
        userId: row.userId,
        contract,
        txHash: event.transactionHash ?? null,
      });
      }

      // Marked in-memory only after processing finished; DB claim is released on error so retries run.
      markDeliveryProcessed(signature);
      return Response.json({ ok: true, matched });
    } catch (err) {
      await releaseCdpDeliveryDb(database, signature);
      throw err;
    }
  }, { deferDbWarm: true });
}
