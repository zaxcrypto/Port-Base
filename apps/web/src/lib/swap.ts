import { TOKENIZED_STOCK_SEEDS, tokenizedStockSeed } from "@/lib/tokenized-stocks";
import { BASE_MAINNET_USDC_ADDRESS } from "@/lib/chain";

export const BASE_USDC_ADDRESS = BASE_MAINNET_USDC_ADDRESS;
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
  priceImpactPct: string;
  fazerFeeBps: number;
  fazerFeeUsd: string;
  networkFeeUsd: string;
  sponsored: boolean;
  provider?: string;
  estimatedGasUsd?: string;
  route: {
    display: string;
    sources: string[];
    path: string[];
  };
  quoteToken: string;
  expiresAt: string;
}

export function baseSwapAssets(stocks: Array<{ symbol: string; name: string; icon: string; price: number; balance: number; decimals?: number; contractAddress?: string | null }>, usdcBalance: number): SwapAsset[] {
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

export function seedSwapAssets(): SwapAsset[] {
  return baseSwapAssets(
    TOKENIZED_STOCK_SEEDS.map((stock) => ({
      symbol: stock.symbol,
      name: stock.name,
      icon: stock.icon,
      price: stock.fallbackPrice,
      balance: 0,
      decimals: stock.decimals,
      contractAddress: stock.contractAddress,
    })),
    0,
  );
}

export function swapAssetMeta(symbol: string) {
  const clean = symbol.trim().toUpperCase();
  if (clean === "USDC") {
    return { symbol: "USDC", name: "USD Coin", address: BASE_USDC_ADDRESS, decimals: 6, price: 1, icon: "/brand/usdc-token.svg" };
  }
  const stock = tokenizedStockSeed(clean);
  if (!stock) return null;
  return {
    symbol: stock.symbol,
    name: stock.name,
    address: stock.contractAddress,
    decimals: stock.decimals,
    price: stock.fallbackPrice,
    icon: stock.icon,
  };
}

export function isSwapAssetSymbol(symbol: string): boolean {
  return Boolean(swapAssetMeta(symbol));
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
