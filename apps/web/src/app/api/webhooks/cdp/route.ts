import { connection } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { formatUnits } from "viem";
import { db } from "@/db/client";
import { wallets } from "@/db/schema";
import { apiError, guarded } from "@/lib/http";
import { alreadySeen, isReplayedDelivery, markDeliveryProcessed, normalizeEvent, verifySignature, type CdpTransferEvent } from "@/lib/cdp-webhook";
import { log } from "@/lib/log";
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

    const capped = await readBodyCapped(request, MAX_WEBHOOK_BODY_BYTES);
    if (!capped.ok) return apiError(413, "PAYLOAD_TOO_LARGE", "Webhook body too large");

    const signature =
      request.headers.get("x-webhook-signature") ?? request.headers.get("x-hook0-signature") ?? request.headers.get("x-cdp-signature") ?? "";
    if (!signature || !verifySignature(capped.text, signature, secret, request.headers)) {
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
    const database = db();
    let matched = 0;

    for (const raw of events) {
      const event = normalizeEvent(raw);
      const contract = event.contract;
      if (!TRACKED_CONTRACTS.has(contract)) continue;
      const recipient = event.to;
      if (!/^0x[0-9a-f]{40}$/.test(recipient)) continue;
      if (!database) continue;

      const [row] = await database
        .select({ userId: wallets.userId })
        .from(wallets)
        .where(and(eq(wallets.networkMode, "mainnet"), sql`lower(${wallets.address}) = ${recipient}`))
        .limit(1)
        .catch(() => [] as Array<{ userId: string }>);
      if (!row) continue;
      if (alreadySeen(event)) continue;

      matched += 1;
      void emitWalletBalanceEvent(row.userId).catch(() => {});

      // Registry-driven identity: any live B20 contract resolves to its canonical bare ticker
      // and exact decimals, never the seed-era fixed 8.
      const stock = registryEntryByContract(contract);
      const tokenSymbol = contract === BASE_USDC_ADDRESS.toLowerCase() ? "USDC" : (stock?.bareTicker ?? "TOKEN");
      const decimals = contract === BASE_USDC_ADDRESS.toLowerCase() ? 6 : (stock?.decimals ?? 8);
      const rawAmount = event.amount;
      let displayAmount = rawAmount;
      if (/^\d+$/.test(rawAmount)) {
        try {
          displayAmount = formatUnits(BigInt(rawAmount), decimals);
        } catch { /* keep raw */ }
      }
      if (!displayAmount || !/^\d/.test(displayAmount)) displayAmount = "0";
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

    // Marked only after processing finished, so a retried failed delivery is still handled.
    markDeliveryProcessed(signature);
    return Response.json({ ok: true, matched });
  });
}
