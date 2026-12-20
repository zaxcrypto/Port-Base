import { connection } from "next/server";
import { z } from "zod";
import { formatUnits, type Address } from "viem";
import { db } from "@/db/client";
import { and, eq } from "drizzle-orm";
import { wallets } from "@/db/schema";
import { evaluateSendQuote } from "@/lib/send-quote";
import { sendDeps } from "@/lib/send-deps";
import { fazerFee } from "@/lib/fees";
import { badRequest, apiError, guarded } from "@/lib/http";
import { parseAssetUnits } from "@/lib/parse-asset-units";
import { primaryChainIdForMode, parseUsdc } from "@/lib/chain";
import { isPlatformClaimConfigured } from "@/lib/platform-services";
import { cleanUsername, isPlatformTemporarilyDisabled, PLATFORM_NAMES, PLATFORMS } from "@/lib/platforms";
import { limitRequest } from "@/lib/rate-limit";
import { sendAssetForSymbol } from "@/lib/send-asset-options";
import { requireUser } from "@/lib/session";
import { networkModeFromRequest } from "@/lib/network-mode";
import { isReplyClaimAmountEligible } from "@/lib/reply-claim-policy";
import { envelopeUnitPriceUsd } from "@/lib/spend-pricing";
import { createVerificationIntent } from "@/lib/verification-intents";

const bodySchema = z.object({
  channel: z.enum(["extension", "telegram", "mcp"]),
  recipientPlatform: z.enum(PLATFORMS),
  recipientHandleOrAddress: z.string().min(1).max(120),
  // Up to 18 decimals (native ETH); the per-asset decimals check happens after resolution.
  amount: z.string().regex(/^\d+(\.\d{1,18})?$/),
  asset: z.string().regex(/^[A-Z0-9]{2,12}$/).default("USDC"),
  chain: z.enum(["arc", "base"]).default("arc"),
  refundDays: z.number().int().min(1).max(30).default(7),
  replyClaim: z.boolean().default(false),
  isPrivate: z.boolean().default(false),
  idempotencyKey: z.string().min(8).max(120).optional(),
});

export async function POST(request: Request) {
  return guarded("verify/intents:create", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`verify-intent-create:${user.id}`, 30);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);
    if (isPlatformTemporarilyDisabled(parsed.data.recipientPlatform)) {
      return apiError(400, "BAD_REQUEST", `${PLATFORM_NAMES[parsed.data.recipientPlatform]} payments are temporarily disabled.`);
    }
    if (!isPlatformClaimConfigured(parsed.data.recipientPlatform)) {
      return apiError(503, "SERVICE_UNAVAILABLE", `${PLATFORM_NAMES[parsed.data.recipientPlatform]} claiming isn't configured yet, so payments are paused to keep funds safe.`);
    }

    const database = db();
    const mode = networkModeFromRequest(request);
    // Same asset rules as POST /api/send: USDC on every mode, ETH and live B20 stocks on
    // Base mainnet only; the chain must be the mode's primary chain.
    const asset = sendAssetForSymbol(parsed.data.asset);
    if (parsed.data.asset !== "USDC" && !asset) {
      return apiError(400, "BAD_REQUEST", mode === "mainnet" ? "Unsupported token" : "Only USDC is available here.");
    }
    if (asset && mode !== "mainnet") {
      return apiError(400, "BAD_REQUEST", "Only USDC is available here.");
    }
    if (parsed.data.chain !== primaryChainIdForMode(mode)) {
      return apiError(400, "BAD_REQUEST", "Payment belongs to a different network mode");
    }
    const assetDecimals = asset?.decimals ?? 6;
    let amountUnits: bigint;
    try {
      amountUnits = parseAssetUnits(parsed.data.amount, assetDecimals);
    } catch {
      return apiError(400, "BAD_REQUEST", "Invalid amount");
    }
    if (amountUnits <= 0n) return apiError(400, "BAD_REQUEST", "amount must be greater than zero");

    // Reply claiming polls X search, which bills per read: enforce the $5 floor at intent
    // creation too, before anything reaches the iframe verifier.
    if (parsed.data.replyClaim) {
      const assetSymbol = asset?.symbol ?? "USDC";
      let unitPriceUsd: number;
      try {
        unitPriceUsd = asset ? await envelopeUnitPriceUsd(assetSymbol) : 1;
      } catch {
        return apiError(503, "SERVICE_UNAVAILABLE", `Couldn't check the ${assetSymbol} price right now. Try again in a moment.`);
      }
      const usdValue = Number(formatUnits(amountUnits, assetDecimals)) * unitPriceUsd;
      if (!isReplyClaimAmountEligible(usdValue)) {
        return apiError(400, "REPLY_CLAIM_MIN_AMOUNT", "Claim with X reply is available for payments worth $5 or more");
      }
    }

    const [wallet] = await database.select({ address: wallets.address }).from(wallets).where(and(eq(wallets.userId, user.id), eq(wallets.networkMode, mode)));
    if (!wallet) return apiError(409, "NO_WALLET", "Set up your wallet first.");
    const deps = sendDeps(mode);
    // One shared normalization (no leading @ on an email, lowercase where the platform is) for lookup, storage and display.
    const recipientHandle = cleanUsername(parsed.data.recipientPlatform, parsed.data.recipientHandleOrAddress);
    const recipient = await deps.lookup(parsed.data.recipientPlatform, recipientHandle, { fresh: true });
    if (!recipient.ok) return apiError(400, "RECIPIENT_UNAVAILABLE", "Recipient is unavailable.");

    // USDC keeps the existing live gas/fee quote; a non-USDC asset pays the 0% Fazer fee in
    // its own units (mainnet deposits are signed by Circle, no Arc relayer), so the quote is
    // deterministic - the same arithmetic createPayment applies at execution.
    let quotedFeeUnits: string;
    let quotedDebitUnits: string;
    let quotedReceiveUnits: string;
    let quotedSponsored: boolean;
    if (!asset) {
      const quote = await evaluateSendQuote({
        userId: user.id, mode: "social", chain: primaryChainIdForMode(mode), senderAddress: wallet.address,
        inputAmountUnits: parseUsdc(parsed.data.amount),
        networkMode: mode,
      });
      if (!quote.canExecute) {
        return apiError(409, "QUOTE_UNAVAILABLE", quote.blockMessage ?? "Payment quote is unavailable. Check your balance and try again.");
      }
      quotedFeeUnits = quote.totalFeeUnits;
      quotedDebitUnits = quote.walletDebitUnits;
      quotedReceiveUnits = quote.recipientReceiveUnits;
      quotedSponsored = quote.arcSponsoredFree;
    } else {
      const balance = await deps.balanceOfAsset?.(wallet.address as Address, asset.tokenAddress).catch(() => null);
      if (balance === null || balance === undefined || balance < amountUnits) {
        return apiError(409, "QUOTE_UNAVAILABLE", `Insufficient ${asset.symbol} balance. Check your balance and try again.`);
      }
      const fee = fazerFee(amountUnits, mode);
      quotedFeeUnits = fee.toString();
      quotedDebitUnits = amountUnits.toString();
      quotedReceiveUnits = (amountUnits - fee).toString();
      quotedSponsored = false;
    }

    const created = await createVerificationIntent(database, {
      recipientAccountId: recipient.user.userId,
      quotedFeeUnits,
      quotedDebitUnits,
      quotedReceiveUnits,
      quotedSponsored,
      userId: user.id,
      channel: parsed.data.channel,
      networkMode: mode,
      recipientPlatform: parsed.data.recipientPlatform,
      recipientHandleOrAddress: recipientHandle,
      amount: parsed.data.amount,
      asset: parsed.data.asset,
      chain: parsed.data.chain,
      refundDays: parsed.data.refundDays,
      replyClaim: parsed.data.replyClaim,
      isPrivate: parsed.data.isPrivate,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    return Response.json(created);
  });
}
