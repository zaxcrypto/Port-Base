import { randomBytes } from "node:crypto";
import { connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { formatUnits, type Address } from "viem";
import { parseAssetUnits } from "@/lib/parse-asset-units";
import { z } from "zod";
import { checkRwaGeoCompliance } from "@/lib/geo-compliance";
import { apiError, badRequest, guarded } from "@/lib/http";
import { fetchLifiBaseQuote, INDICATIVE_FROM_ADDRESS, LifiQuoteError } from "@/lib/lifi";
import { networkModeFromRequest } from "@/lib/network-mode";
import { limitRequest, clientIp } from "@/lib/rate-limit";
import { db } from "@/db/client";
import { wallets } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { buildReferenceSwapQuote, computeSwapLossPct, defaultSwapSlippageBps, MIN_SWAP_AMOUNT_USD, splitSwapPlatformFee, toZeroXTokenAddress } from "@/lib/swap";
import { isSwapAssetSymbol, resolveLiveSwapReferencePrices, swapAssetMeta } from "@/lib/swap-asset-server";
import { catalogEntryFor } from "@/lib/tokenized-stock-catalog-server";
import { signSwapQuotePayload } from "@/lib/swap-quote-token";
import { coinbaseTokenizedStocks, getCachedEthUsdPrice, tokenizedStockMarketPrices } from "@/lib/tokenized-stock-feed";
import { mockMode } from "@/lib/api/mocks";
import { TOKENIZED_STOCK_SEEDS } from "@/lib/tokenized-stocks";

export const maxDuration = 15;

const querySchema = z.object({
  sellToken: z.string().trim().min(1),
  buyToken: z.string().trim().min(1),
  sellAmount: z.string().regex(/^\d+(\.\d{1,18})?$/),
  slippageBps: z.coerce.number().int().min(1).max(500).optional(),
});

function zeroXRouteDisplay(body: Record<string, unknown>, sellToken: string, buyToken: string) {
  const route = body.route as { fills?: Array<{ source?: string }>; tokens?: Array<{ symbol?: string }> } | undefined;
  const sources = [...new Set((route?.fills ?? []).map((fill) => fill.source).filter((v): v is string => Boolean(v)))];
  const rawPath = (route?.tokens ?? []).map((token) => token.symbol?.trim()).filter((v): v is string => Boolean(v));
  const path: string[] = [];
  for (const sym of rawPath) {
    if (path.length === 0 || path[path.length - 1]!.toUpperCase() !== sym.toUpperCase()) {
      path.push(sym);
    }
  }
  const finalPath = path.length >= 2 ? path : [sellToken, buyToken];
  if (rawPath.length > 0 && sources.length > 0) {
    return { display: `${finalPath.join(" → ")} via ${sources.join(" + ")}`, sources, path: finalPath };
  }
  return {
    display: sellToken === "USDC" || buyToken === "USDC"
      ? `${sellToken} → Aerodrome Slipstream → ${buyToken}`
      : `${sellToken} → USDC → ${buyToken} via 0x`,
    sources: sources.length ? sources : ["0x Aggregator"],
    path: finalPath,
  };
}

async function zeroXQuote(params: {
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  slippageBps: number;
  sellRefPrice: number | null;
  buyRefPrice: number | null;
  taker?: string;
  userId: string;
  jti: string;
}) {
  const key = process.env.ZEROX_API_KEY;
  if (!key) return null;
  const sell = swapAssetMeta(params.sellToken);
  const buy = swapAssetMeta(params.buyToken);
  if (!sell?.address || !buy?.address) return null;
  // 0x v2 indicative quoting: /price needs no taker and never 400s for missing one,
  // unlike /quote which is exactly what turned every quote into a 503.
  const url = new URL("https://api.0x.org/swap/allowance-holder/price");
  url.searchParams.set("chainId", "8453");
  url.searchParams.set("sellToken", toZeroXTokenAddress(sell.address));
  url.searchParams.set("buyToken", toZeroXTokenAddress(buy.address));
  const { netSellUnits } = splitSwapPlatformFee(parseAssetUnits(params.sellAmount, sell.decimals));
  url.searchParams.set("sellAmount", netSellUnits.toString());
  url.searchParams.set("slippageBps", String(params.slippageBps));
  if (params.taker) url.searchParams.set("taker", params.taker);
  const res = await fetch(url, {
    headers: { "0x-api-key": key, "0x-version": "v2" },
    signal: AbortSignal.timeout(6_000),
    cache: "no-store",
  });
  if (!res.ok) {
    const error = new Error(`0x price failed with ${res.status}`) as Error & { status: number };
    error.status = res.status;
    throw error;
  }
  const body = await res.json() as Record<string, unknown>;
  const buyAmountRaw = typeof body.buyAmount === "string" ? BigInt(body.buyAmount) : 0n;
  const minBuyAmountRaw = typeof body.minBuyAmount === "string" ? BigInt(body.minBuyAmount) : buyAmountRaw;
  const buyAmount = formatUnits(buyAmountRaw, buy.decimals);
  const sellAmountNumber = Number(params.sellAmount);
  const buyAmountNumber = Number(buyAmount);
  const sellUsd = params.sellRefPrice != null ? (sellAmountNumber * params.sellRefPrice).toFixed(2) : null;
  const buyUsd = params.buyRefPrice != null ? (buyAmountNumber * params.buyRefPrice).toFixed(2) : null;
  const venueImpact = typeof body.priceImpactPct === "string" && Number.isFinite(Number(body.priceImpactPct)) ? Number(body.priceImpactPct) : null;
  const loss = computeSwapLossPct({
    sellAmount: sellAmountNumber,
    buyAmount: buyAmountNumber,
    sellRefPrice: params.sellRefPrice,
    buyRefPrice: params.buyRefPrice,
    venuePriceImpactPct: venueImpact,
  });
  const route = zeroXRouteDisplay(body, sell.symbol, buy.symbol);
  const now = Date.now();
  const payload = {
    v: 1,
    userId: params.userId,
    jti: params.jti,
    sellToken: sell.symbol,
    buyToken: buy.symbol,
    sellAmount: params.sellAmount,
    buyAmount,
    slippageBps: params.slippageBps,
    exp: now + 60_000,
  };
  return {
    sellToken: sell.symbol,
    buyToken: buy.symbol,
    sellAmount: params.sellAmount,
    buyAmount,
    minBuyAmount: formatUnits(minBuyAmountRaw, buy.decimals),
    rate: sellAmountNumber > 0 ? String(Number((buyAmountNumber / sellAmountNumber).toFixed(8))) : "0",
    priceImpactPct: loss.priceImpactPct,
    fazerFeeBps: 5,
    fazerFeeUsd: sellUsd != null ? (Number(sellUsd) * 0.0005).toFixed(4) : "0.0000",
    networkFeeUsd: "0",
    sponsored: true,
    sellUsd,
    buyUsd,
    navDeviationPct: loss.navDeviationPct,
    lossPct: loss.lossPct,
    blockedReason: loss.blockedReason,
    route,
    quoteToken: signSwapQuotePayload(payload),
    expiresAt: new Date(payload.exp).toISOString(),
    liquidityAvailable: body.liquidityAvailable !== false,
    transaction: body.transaction ?? null,
    buyAmountRaw,
    provider: "0x",
  };
}

type LiveQuoteCandidate = {
  buyAmountRaw: bigint;
  provider: "Jumper / LI.FI" | "0x";
  estimatedGasUsd: string | null;
  quote: Record<string, unknown>;
};

async function lifiQuoteCandidate(params: {
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  slippageBps: number;
  sellRefPrice: number | null;
  buyRefPrice: number | null;
  fromAddress: Address;
  userId: string;
  jti: string;
}): Promise<LiveQuoteCandidate> {
  const sell = swapAssetMeta(params.sellToken);
  const buy = swapAssetMeta(params.buyToken);
  if (!sell?.address || !buy?.address) {
    throw new LifiQuoteError("No liquidity route is available for this token pair on Base.", 422, "NO_ROUTE");
  }
  const { netSellUnits: sellUnits } = splitSwapPlatformFee(parseAssetUnits(params.sellAmount, sell.decimals));
  const lifi = await fetchLifiBaseQuote({
    sellToken: sell.address as Address,
    buyToken: buy.address as Address,
    sellSymbol: sell.symbol,
    buySymbol: buy.symbol,
    sellUnits,
    fromAddress: params.fromAddress,
    slippageBps: params.slippageBps,
  });
  const buyAmount = formatUnits(lifi.buyAmountRaw, buy.decimals);
  const sellAmountNumber = Number(params.sellAmount);
  const buyAmountNumber = Number(buyAmount);
  // Live reference prices win over venue USD (which LI.FI occasionally reports as garbage like
  // toAmountUSD 0.0001 on a fair fill), so YOU RECEIVE and lossPct never contradict each other.
  const sellUsd = params.sellRefPrice != null ? (sellAmountNumber * params.sellRefPrice).toFixed(2) : lifi.fromAmountUsd != null ? lifi.fromAmountUsd.toFixed(2) : null;
  const buyUsd = params.buyRefPrice != null ? (buyAmountNumber * params.buyRefPrice).toFixed(2) : lifi.toAmountUsd != null ? lifi.toAmountUsd.toFixed(2) : null;
  const venueImpact = lifi.priceImpactPct != null && Number.isFinite(Number(lifi.priceImpactPct)) ? Number(lifi.priceImpactPct) : null;
  const loss = computeSwapLossPct({
    sellAmount: sellAmountNumber,
    buyAmount: buyAmountNumber,
    sellRefPrice: params.sellRefPrice,
    buyRefPrice: params.buyRefPrice,
    venueFromUsd: lifi.fromAmountUsd,
    venueToUsd: lifi.toAmountUsd,
    venuePriceImpactPct: venueImpact,
  });
  const fazerFeeBase = sellUsd != null ? Number(sellUsd) : params.sellRefPrice != null ? sellAmountNumber * params.sellRefPrice : 0;
  const now = Date.now();
  const payload = {
    v: 1,
    userId: params.userId,
    jti: params.jti,
    sellToken: sell.symbol,
    buyToken: buy.symbol,
    sellAmount: params.sellAmount,
    buyAmount,
    slippageBps: params.slippageBps,
    provider: "lifi",
    exp: now + 60_000,
  };
  return {
    buyAmountRaw: lifi.buyAmountRaw,
    provider: "Jumper / LI.FI",
    estimatedGasUsd: lifi.estimatedGasUsd,
    quote: {
      sellToken: sell.symbol,
      buyToken: buy.symbol,
      sellAmount: params.sellAmount,
      buyAmount,
      minBuyAmount: formatUnits(lifi.minBuyAmountRaw, buy.decimals),
      rate: sellAmountNumber > 0 ? String(Number((buyAmountNumber / sellAmountNumber).toFixed(8))) : "0",
      priceImpactPct: loss.priceImpactPct,
      fazerFeeBps: 5,
      fazerFeeUsd: (fazerFeeBase * 0.0005).toFixed(4),
      networkFeeUsd: "0",
      sponsored: true,
      sellUsd,
      buyUsd,
      navDeviationPct: loss.navDeviationPct,
      lossPct: loss.lossPct,
      blockedReason: loss.blockedReason,
      provider: "Jumper / LI.FI",
      ...(lifi.estimatedGasUsd ? { estimatedGasUsd: lifi.estimatedGasUsd } : {}),
      route: { display: lifi.routeDisplay, sources: lifi.sources, path: lifi.path },
      quoteToken: signSwapQuotePayload(payload),
      expiresAt: new Date(payload.exp).toISOString(),
    },
  };
}

export async function GET(request: Request) {
  return guarded("swap/quote", async () => {
    await connection();
    const geoBlock = checkRwaGeoCompliance(request);
    if (geoBlock) return geoBlock;
    const user = await requireUser();
    if (user instanceof Response) return user;
    if (!mockMode()) {
      const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
      if (lockBlock) return lockBlock;
    }
    const limited = await limitRequest(`swap-quote:${user.id}:${clientIp(request.headers)}`, 60);
    if (limited) return limited;
    const url = new URL(request.url);
    const parsed = querySchema.safeParse({
      sellToken: url.searchParams.get("sellToken") ?? undefined,
      buyToken: url.searchParams.get("buyToken") ?? undefined,
      sellAmount: url.searchParams.get("sellAmount") ?? undefined,
      slippageBps: url.searchParams.get("slippageBps") ?? undefined,
    });
    if (!parsed.success) return badRequest(parsed.error);
    const sellToken = parsed.data.sellToken.toUpperCase();
    const buyToken = parsed.data.buyToken.toUpperCase();
    if (!isSwapAssetSymbol(sellToken) || !isSwapAssetSymbol(buyToken)) {
      return apiError(400, "BAD_REQUEST", "Unsupported swap asset");
    }
    if (sellToken === buyToken) return apiError(400, "BAD_REQUEST", "Choose two different assets");
    // The query schema allows up to 8 decimals for every asset; anything past the asset's own
    // precision is a reject, never a silent round (viem parseUnits would round it away).
    const sellDecimals = swapAssetMeta(sellToken)?.decimals;
    if (sellDecimals !== undefined && (parsed.data.sellAmount.split(".")[1] ?? "").length > sellDecimals) {
      return apiError(400, "BAD_REQUEST", `Amount supports at most ${sellDecimals} decimal places.`);
    }
    const slippageBps = parsed.data.slippageBps ?? defaultSwapSlippageBps(sellToken, buyToken);
    const mode = networkModeFromRequest(request);

    if (mode === "mainnet" && !mockMode()) {
      // Below the minimum the answer is a structured 422 the client renders as a clean CTA
      // state, never a 503 and never even an upstream call.
      const sellMeta = swapAssetMeta(sellToken);
      // The dust floor only applies when the NAV is actually known: most secondary stocks carry
      // no published NAV and coercing that to zero would block them entirely. Venue liquidity is
      // the real gate for an unpriced asset.
      if (sellMeta?.price != null) {
        const sellUsd = Number(parsed.data.sellAmount) * sellMeta.price;
        if (sellUsd < MIN_SWAP_AMOUNT_USD) {
          return Response.json(
            { error: { code: "BELOW_MIN_SWAP", message: "Minimum swap is $0.10" }, minAmountUsd: MIN_SWAP_AMOUNT_USD },
            { status: 422 },
          );
        }
      }
      const buyMeta = swapAssetMeta(buyToken);
      if (!sellMeta?.address || !buyMeta?.address) {
        return apiError(422, "NO_ROUTE", "This asset has no live Base contract to swap yet.");
      }
      // Indicative quotes still want a plausible taker so Jumper can simulate approvals; fall
      // back to a burn address when the mainnet wallet row is not readable fast enough.
      const walletRows = await db()
        .select({ address: wallets.address })
        .from(wallets)
        .where(and(eq(wallets.userId, user.id), eq(wallets.networkMode, "mainnet")))
        .limit(1)
        .catch(() => [] as Array<{ address: string }>);
      const fromAddress = (walletRows[0]?.address as Address | undefined) ?? INDICATIVE_FROM_ADDRESS;

      // One shared live reference price read for both legs: quote, loss math and USD display
      // all consume the same snapshot so nothing can contradict itself.
      const refPrices = await resolveLiveSwapReferencePrices([sellToken, buyToken]);
      const sellRefPrice = refPrices.get(sellToken) ?? null;
      const buyRefPrice = refPrices.get(buyToken) ?? null;
      if (sellMeta.price == null && sellRefPrice != null && Number(parsed.data.sellAmount) * sellRefPrice < MIN_SWAP_AMOUNT_USD) {
        return Response.json(
          { error: { code: "BELOW_MIN_SWAP", message: "Minimum swap is $0.10" }, minAmountUsd: MIN_SWAP_AMOUNT_USD },
          { status: 422 },
        );
      }

      const jti = randomBytes(16).toString("base64url");
      const attempts: Array<Promise<LiveQuoteCandidate>> = [
        lifiQuoteCandidate({ sellToken, buyToken, sellAmount: parsed.data.sellAmount, slippageBps, sellRefPrice, buyRefPrice, fromAddress, userId: user.id, jti }),
      ];
      if (process.env.ZEROX_API_KEY) {
        attempts.push(
          (async (): Promise<LiveQuoteCandidate> => {
            const quote = await zeroXQuote({ sellToken, buyToken, sellAmount: parsed.data.sellAmount, slippageBps, sellRefPrice, buyRefPrice, userId: user.id, jti });
            if (!quote || !quote.liquidityAvailable || quote.buyAmountRaw <= 0n) {
              const error = new Error("0x reports no liquidity for this pair") as Error & { status: number };
              error.status = 422;
              throw error;
            }
            const { buyAmountRaw, ...publicQuote } = quote;
            return { buyAmountRaw, provider: "0x", estimatedGasUsd: null, quote: publicQuote };
          })(),
        );
      }
      const settled = await Promise.allSettled(attempts);
      const candidates = settled
        .filter((r): r is PromiseFulfilledResult<LiveQuoteCandidate> => r.status === "fulfilled")
        .map((r) => r.value);
      if (candidates.length > 0) {
        candidates.sort((a, b) => {
          if (a.buyAmountRaw !== b.buyAmountRaw) return a.buyAmountRaw > b.buyAmountRaw ? -1 : 1;
          return a.provider === "Jumper / LI.FI" ? -1 : 1;
        });
        const best = candidates[0];
        return Response.json({ quote: { ...best.quote, minAmountUsd: MIN_SWAP_AMOUNT_USD } });
      }
      const failures = settled
        .filter((r): r is PromiseRejectedResult => r.status === "rejected")
        .map((r) => r.reason);
      const sawNoRoute = failures.some((error) => {
        if (error instanceof LifiQuoteError) return error.code === "NO_ROUTE";
        const status = (error as { status?: number })?.status;
        return typeof status === "number" && status >= 400 && status < 500;
      });
      if (sawNoRoute) {
        return apiError(422, "NO_ROUTE", "No liquidity route is available for this token pair on Base right now. Try a different amount or pair.");
      }
      return apiError(503, "SERVICE_UNAVAILABLE", "Swap routing is temporarily unavailable. Try again in a moment.");
    }

    const sell = swapAssetMeta(sellToken);
    const buy = swapAssetMeta(buyToken);
    if (!sell || !buy) return apiError(400, "BAD_REQUEST", "Unsupported swap asset");
    const needsStockFeed = (sellToken !== "USDC" && sellToken !== "ETH") || (buyToken !== "USDC" && buyToken !== "ETH");
    const needsEthPrice = sellToken === "ETH" || buyToken === "ETH";
    const feedTokens = needsStockFeed ? await coinbaseTokenizedStocks() : [];
    const marketPrices = needsStockFeed ? await tokenizedStockMarketPrices(TOKENIZED_STOCK_SEEDS, feedTokens) : new Map<string, number>();
    const ethPrice = needsEthPrice
      ? ((await getCachedEthUsdPrice().catch(() => null)) ?? (mockMode() ? 3312.5 : null))
      : null;
    // Catalog-driven pricing for the reference quote: live feed NAV first, then the stored
    // snapshot NAV. A genuinely unpriced asset stays null - never a fabricated zero.
    const priceFor = (symbol: string): number | null => {
      if (symbol === "USDC") return 1;
      if (symbol === "ETH") return typeof ethPrice === "number" && Number.isFinite(ethPrice) && ethPrice > 0 ? ethPrice : null;
      const entry = catalogEntryFor(symbol);
      if (!entry) return null;
      const apiToken = feedTokens.find((token) => token.symbol?.toUpperCase() === entry.symbol.toUpperCase());
      const liveNav = apiToken && typeof apiToken.nav_price === "number" && apiToken.nav_price > 0 ? apiToken.nav_price : null;
      return marketPrices.get(entry.bareSymbol) ?? liveNav ?? entry.navPrice;
    };
    const sellPrice = priceFor(sellToken);
    const buyPrice = priceFor(buyToken);
    if (sellPrice == null || buyPrice == null) {
      return apiError(422, "NO_ROUTE", "Pricing is unavailable for this pair right now. Try again later.");
    }
    const quote = buildReferenceSwapQuote({
      sellToken,
      buyToken,
      sellAmount: parsed.data.sellAmount,
      sellPrice,
      buyPrice,
      slippageBps,
      userId: user.id,
      jti: randomBytes(16).toString("base64url"),
    }, signSwapQuotePayload);
    if (!quote) return apiError(400, "BAD_REQUEST", "Enter a valid swap amount");
    return Response.json({ quote });
  });
}
