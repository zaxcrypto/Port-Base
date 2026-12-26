import { BASE_MAINNET_USDC_ADDRESS } from "@/lib/chain";

export const BASE_USDC_ADDRESS = BASE_MAINNET_USDC_ADDRESS;
export const BASE_ETH_ADDRESS = "0x0000000000000000000000000000000000000000" as const;
export const ZEROX_NATIVE_ETH_ADDRESS = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" as const;

export function toZeroXTokenAddress(address: string): string {
  return address.toLowerCase() === BASE_ETH_ADDRESS ? ZEROX_NATIVE_ETH_ADDRESS : address;
}
export const SWAP_FAZER_FEE_BPS = 5;
export const SWAP_DEFAULT_SLIPPAGE_BPS = 50;

/**
 * Pair-aware default slippage: stock-to-stock swaps route through two hops (stock -> USDC ->
 * stock), compounding price movement across both legs, so they need a wider default than any
 * pair with a stable USDC leg. Users can override in Additional Options.
 */
export function defaultSwapSlippageBps(sellToken: string | null | undefined, buyToken: string | null | undefined): number {
  const sell = sellToken?.trim().toUpperCase();
  const buy = buyToken?.trim().toUpperCase();
  if (sell && buy && sell !== "USDC" && buy !== "USDC") return 100;
  return 50;
}
export const MIN_SWAP_AMOUNT_USD = 0.10;

/** Deviation vs reference NAV at which the review screen warns (amber) or escalates (red). */
export const NAV_DEVIATION_WARN_PCT = 3;
export const NAV_DEVIATION_HIGH_PCT = 5;
/** Verified loss at which quoting and executing are refused outright - never a mere warning. */
export const SWAP_HARD_BLOCK_LOSS_PCT = 20;

/**
 * Percent deviation of the quoted buy amount from NAV-implied parity:
 * (actual - expected) / expected * 100. Returns null when either leg's NAV or amounts are
 * missing or non-positive - never fabricated.
 */
export function computeNavDeviationPct(params: {
  sellAmount: number;
  buyAmount: number;
  sellNavPrice: number | null;
  buyNavPrice: number | null;
}): number | null {
  const { sellAmount, buyAmount, sellNavPrice, buyNavPrice } = params;
  if (
    !Number.isFinite(sellAmount) || sellAmount <= 0 ||
    !Number.isFinite(buyAmount) || buyAmount <= 0 ||
    sellNavPrice == null || buyNavPrice == null ||
    !Number.isFinite(sellNavPrice) || sellNavPrice <= 0 ||
    !Number.isFinite(buyNavPrice) || buyNavPrice <= 0
  ) {
    return null;
  }
  const expectedBuy = (sellAmount * sellNavPrice) / buyNavPrice;
  return Number((((buyAmount - expectedBuy) / expectedBuy) * 100).toFixed(2));
}

/**
 * One shared loss computation for quote, execute and review UI: when both legs carry a live or
 * snapshot reference price, NAV deviation is the source of truth and venue-published USD (which
 * venues occasionally report as garbage like `toAmountUSD: 0.0001` on a perfectly fair fill) is
 * ignored entirely. Only when a leg is genuinely unpriced does the venue's own USD or impact
 * number answer, and when nothing is verifiable the impact is null - never a fabricated figure.
 */
export function computeSwapLossPct(params: {
  sellAmount: number;
  buyAmount: number;
  sellRefPrice: number | null;
  buyRefPrice: number | null;
  venueFromUsd?: number | null;
  venueToUsd?: number | null;
  venuePriceImpactPct?: number | null;
}): {
  navDeviationPct: number | null;
  lossPct: number | null;
  priceImpactPct: string | null;
  blockedReason: string | null;
} {
  const { sellAmount, buyAmount, sellRefPrice, buyRefPrice, venueFromUsd, venueToUsd, venuePriceImpactPct } = params;
  const navDeviationPct = computeNavDeviationPct({
    sellAmount,
    buyAmount,
    sellNavPrice: sellRefPrice,
    buyNavPrice: buyRefPrice,
  });
  let lossPct: number | null;
  let priceImpactPct: string | null;
  if (navDeviationPct !== null) {
    // A favorable (positive) deviation is a gain for the user and yields zero loss, never a warning.
    lossPct = navDeviationPct < 0 ? Number(Math.abs(navDeviationPct).toFixed(2)) : 0;
    priceImpactPct = lossPct.toFixed(2);
  } else if (venueFromUsd != null && venueFromUsd > 0 && venueToUsd != null && venueToUsd > 0) {
    lossPct = Number((Math.max(0, ((venueFromUsd - venueToUsd) / venueFromUsd) * 100)).toFixed(2));
    priceImpactPct = lossPct.toFixed(2);
  } else if (venuePriceImpactPct != null && Number.isFinite(venuePriceImpactPct) && venuePriceImpactPct >= 0) {
    lossPct = Number(venuePriceImpactPct.toFixed(2));
    priceImpactPct = lossPct.toFixed(2);
  } else {
    lossPct = null;
    priceImpactPct = null;
  }
  let blockedReason: string | null = null;
  if (!Number.isFinite(buyAmount) || buyAmount <= 0) {
    blockedReason = "No executable output amount for this swap.";
  } else if (lossPct !== null && lossPct >= SWAP_HARD_BLOCK_LOSS_PCT) {
    blockedReason = `Price impact is too high (${lossPct.toFixed(1)}% loss). Swap blocked for your protection.`;
  }
  return { navDeviationPct, lossPct, priceImpactPct, blockedReason };
}

/** The smallest buy output still acceptable under the signed quote's slippage, in base units. */
export function minAcceptableBuyUnits(quotedBuyUnits: bigint, slippageBps: number): bigint {
  if (quotedBuyUnits <= 0n) return 0n;
  const bps = Math.min(5_000, Math.max(0, Math.trunc(slippageBps)));
  return (quotedBuyUnits * BigInt(10_000 - bps)) / 10_000n;
}

/**
 * Splits a gross swap sell amount into Fazer's 0.05% (5 bps) platform fee and the net amount
 * routed into the DEX aggregator. Floor division guarantees `netSellUnits + platformFeeUnits === sellUnits`
 * so the swap never exceeds the user's balance (even on MAX swaps).
 */
export function splitSwapPlatformFee(
  sellUnits: bigint,
  feeBps: number = SWAP_FAZER_FEE_BPS,
): { netSellUnits: bigint; platformFeeUnits: bigint } {
  if (sellUnits <= 0n || !Number.isFinite(feeBps) || feeBps <= 0) {
    return { netSellUnits: sellUnits, platformFeeUnits: 0n };
  }
  const bps = BigInt(Math.min(1_000, Math.max(0, Math.trunc(feeBps))));
  const platformFeeUnits = (sellUnits * bps) / 10_000n;
  if (platformFeeUnits <= 0n || platformFeeUnits >= sellUnits) {
    return { netSellUnits: sellUnits, platformFeeUnits: 0n };
  }
  return { netSellUnits: sellUnits - platformFeeUnits, platformFeeUnits };
}

export interface SwapAsset {
  symbol: string;
  name: string;
  icon: string;
  address: string | null;
  decimals: number;
  price: number;
  balance: number;
}

export interface SwapQuote {
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  buyAmount: string;
  minBuyAmount: string;
  rate: string;
  priceImpactPct: string | null;
  /** Verified percent loss vs reference/venue pricing (0 for favorable deviation), or null. */
  lossPct?: number | null;
  /** Set when the quote must not be executable at all (hard safety block). */
  blockedReason?: string | null;
  fazerFeeBps: number;
  fazerFeeUsd: string;
  networkFeeUsd: string;
  sponsored: boolean;
  provider?: string;
  estimatedGasUsd?: string;
  /** Live USD valuation of the sell leg when a venue publishes it (fallback: NAV-derived). */
  sellUsd?: string | null;
  /** Live USD valuation of the buy leg when a venue publishes it (fallback: NAV-derived). */
  buyUsd?: string | null;
  /** Signed percent deviation of the quoted buy amount vs NAV-implied parity, or null. */
  navDeviationPct?: number | null;
  route: {
    display: string;
    sources: string[];
    path: string[];
  };
  quoteToken: string;
  expiresAt: string;
}

export function baseSwapAssets(
  stocks: Array<{ symbol: string; name: string; icon: string; price: number; balance: number; decimals?: number; contractAddress?: string | null }>,
  usdcBalance: number,
  eth?: { balance?: number; price?: number },
): SwapAsset[] {
  return [
    {
      symbol: "USDC",
      name: "USD Coin",
      icon: "/brand/usdc-token.svg",
      address: BASE_USDC_ADDRESS,
      decimals: 6,
      price: 1,
      balance: usdcBalance,
    },
    {
      symbol: "ETH",
      name: "Ethereum",
      icon: "/tokens/eth.svg",
      address: BASE_ETH_ADDRESS,
      decimals: 18,
      price: eth?.price != null && Number.isFinite(eth.price) && eth.price > 0 ? eth.price : 0,
      balance: eth?.balance != null && Number.isFinite(eth.balance) && eth.balance > 0 ? eth.balance : 0,
    },
    ...stocks.map((stock) => ({
      symbol: stock.symbol,
      name: stock.name,
      icon: stock.icon,
      address: stock.contractAddress ?? null,
      decimals: stock.decimals ?? 8,
      price: stock.price,
      balance: stock.balance,
    })),
  ];
}

export function decimalAmount(symbol: string, amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "0";
  const maxDecimals = symbol.toUpperCase() === "USDC" ? 6 : 8;
  return amount.toFixed(maxDecimals).replace(/\.?0+$/, "");
}

export function routeDisplay(sellToken: string, buyToken: string): { display: string; sources: string[]; path: string[] } {
  const sell = sellToken.toUpperCase();
  const buy = buyToken.toUpperCase();
  if (sell === "USDC") {
    return {
      display: `USDC → Aerodrome Slipstream → ${buy}`,
      sources: ["Aerodrome Slipstream", "0x RFQ"],
      path: ["USDC", buy],
    };
  }
  if (buy === "USDC") {
    return {
      display: `${sell} → Aerodrome Slipstream → USDC`,
      sources: ["Aerodrome Slipstream", "0x RFQ"],
      path: [sell, "USDC"],
    };
  }
  return {
    display: `${sell} → USDC → ${buy} via 0x`,
    sources: ["Aerodrome", "Uniswap v3", "0x RFQ"],
    path: [sell, "USDC", buy],
  };
}

export interface SwapQuoteTokenPayloadInput {
  v: number;
  userId: string;
  jti: string;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  buyAmount: string;
  slippageBps: number;
  exp: number;
  provider?: string;
}

export function buildReferenceSwapQuote(params: {
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  sellPrice: number;
  buyPrice: number;
  slippageBps?: number;
  now?: Date;
  userId: string;
  jti: string;
}, signPayload: (payload: SwapQuoteTokenPayloadInput) => string): SwapQuote | null {
  const sellAmount = Number(params.sellAmount);
  if (!Number.isFinite(sellAmount) || sellAmount <= 0 || params.sellToken.toUpperCase() === params.buyToken.toUpperCase()) return null;
  if (!Number.isFinite(params.sellPrice) || !Number.isFinite(params.buyPrice) || params.sellPrice <= 0 || params.buyPrice <= 0) return null;
  const slippageBps = params.slippageBps ?? SWAP_DEFAULT_SLIPPAGE_BPS;
  const grossUsd = sellAmount * params.sellPrice;
  const fazerFeeUsd = grossUsd * (SWAP_FAZER_FEE_BPS / 10_000);
  const executionUsd = Math.max(0, (grossUsd - fazerFeeUsd) * 0.9985);
  const buyAmount = executionUsd / params.buyPrice;
  const minBuyAmount = buyAmount * (1 - slippageBps / 10_000);
  const now = params.now ?? new Date();
  const payload: SwapQuoteTokenPayloadInput = {
    v: 1,
    userId: params.userId,
    jti: params.jti,
    sellToken: params.sellToken.toUpperCase(),
    buyToken: params.buyToken.toUpperCase(),
    sellAmount: decimalAmount(params.sellToken, sellAmount),
    buyAmount: decimalAmount(params.buyToken, buyAmount),
    slippageBps,
    exp: now.getTime() + 60_000,
  };
  return {
    sellToken: payload.sellToken,
    buyToken: payload.buyToken,
    sellAmount: payload.sellAmount,
    buyAmount: payload.buyAmount,
    minBuyAmount: decimalAmount(params.buyToken, minBuyAmount),
    rate: decimalAmount(params.buyToken, params.sellPrice / params.buyPrice),
    priceImpactPct: "0.15",
    fazerFeeBps: SWAP_FAZER_FEE_BPS,
    fazerFeeUsd: fazerFeeUsd.toFixed(fazerFeeUsd >= 1 ? 2 : 4),
    networkFeeUsd: "0",
    sponsored: true,
    route: routeDisplay(payload.sellToken, payload.buyToken),
    quoteToken: signPayload(payload),
    expiresAt: new Date(payload.exp).toISOString(),
  };
}
