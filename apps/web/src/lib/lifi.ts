import type { Address, Hex } from "viem";

export const LIFI_API_BASE_URL = "https://li.quest/v1";
export const BASE_CHAIN_ID = 8453;
export const DEFAULT_JUMPER_INTEGRATOR = "fazerpay";
export const INDICATIVE_FROM_ADDRESS = "0x000000000000000000000000000000000000dEaD" as Address;

export type LifiQuoteErrorCode = "NO_ROUTE" | "TIMEOUT" | "UPSTREAM";

export class LifiQuoteError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: LifiQuoteErrorCode,
    readonly detail: string | null = null,
  ) {
    super(message);
    this.name = "LifiQuoteError";
  }
}

export interface LifiBaseQuoteResult {
  provider: "lifi";
  providerLabel: "Jumper / LI.FI";
  tool: string;
  toolName: string;
  buyAmountRaw: bigint;
  minBuyAmountRaw: bigint;
  approvalAddress: Address | null;
  estimatedGasUsd: string | null;
  priceImpactPct: string | null;
  /** USD valuation of the sell leg as published by LI.FI, or null when unavailable. */
  fromAmountUsd: number | null;
  /** USD valuation of the buy leg as published by LI.FI, or null when unavailable. */
  toAmountUsd: number | null;
  sources: string[];
  path: string[];
  routeDisplay: string;
  transactionRequest: {
    to: Address;
    data: Hex;
    value: bigint;
    gas?: bigint;
  } | null;
}

export interface LifiExecutableSwap {
  provider: "lifi";
  providerLabel: "Jumper / LI.FI";
  tool: string;
  to: Address;
  data: Hex;
  value: bigint;
  buyAmount: string;
  minBuyAmount: string;
  allowanceSpender: Address;
  routeDisplay: string;
  sources: string[];
  gas?: bigint;
}

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

function bigintFromUnknown(value: unknown): bigint {
  try {
    if (typeof value === "bigint") return value;
    if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
    if (typeof value === "string" && value.length > 0) return BigInt(value);
  } catch {
    return 0n;
  }
  return 0n;
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError" || error.message.toLowerCase().includes("timed out"))
  );
}

interface LifiStep {
  type?: string;
  tool?: string;
  toolDetails?: { name?: string };
  action?: {
    fromToken?: { symbol?: string };
    toToken?: { symbol?: string };
  };
}

function isProtocolFeeStep(step: LifiStep): boolean {
  const stepType = step.type?.trim().toLowerCase() ?? "";
  if (stepType === "protocol") return true;
  const tool = step.tool?.trim().toLowerCase() ?? "";
  if (tool === "feecollection" || tool === "feeforwarder") return true;
  const toolName = step.toolDetails?.name?.trim().toLowerCase() ?? "";
  return toolName === "integrator fee";
}

interface LifiQuoteBody {
  tool?: string;
  toolDetails?: { name?: string };
  includedSteps?: LifiStep[];
  estimate?: {
    toAmount?: string;
    toAmountMin?: string;
    approvalAddress?: string;
    fromAmountUSD?: string | number;
    toAmountUSD?: string | number;
    gasCosts?: Array<{ amountUSD?: string | number }>;
  };
  transactionRequest?: {
    to?: string;
    data?: string;
    value?: string;
    gasLimit?: string;
    gas?: string;
  };
}

/**
 * Fetches an executable Jumper / LI.FI quote for a same-chain Base Mainnet swap. Routing is
 * order=CHEAPEST and the integrator tags Fazer analytics; a missing API key still quotes since
 * li.quest serves unauthenticated traffic at a lower rate limit.
 */
export async function fetchLifiBaseQuote(params: {
  sellToken: Address;
  buyToken: Address;
  sellSymbol: string;
  buySymbol: string;
  sellUnits: bigint;
  fromAddress: Address;
  slippageBps: number;
  timeoutMs?: number;
  denyExchanges?: string[];
}): Promise<LifiBaseQuoteResult> {
  const url = new URL(`${LIFI_API_BASE_URL}/quote`);
  url.searchParams.set("fromChain", String(BASE_CHAIN_ID));
  url.searchParams.set("toChain", String(BASE_CHAIN_ID));
  url.searchParams.set("fromToken", params.sellToken);
  url.searchParams.set("toToken", params.buyToken);
  url.searchParams.set("fromAmount", params.sellUnits.toString());
  url.searchParams.set("fromAddress", params.fromAddress);
  url.searchParams.set("toAddress", params.fromAddress);
  url.searchParams.set("slippage", String(Math.max(0.0001, Math.min(0.5, params.slippageBps / 10_000))));
  url.searchParams.set("order", "CHEAPEST");
  url.searchParams.set("integrator", process.env.JUMPER_INTEGRATOR?.trim() || DEFAULT_JUMPER_INTEGRATOR);
  if (params.denyExchanges && params.denyExchanges.length > 0) {
    url.searchParams.set("denyExchanges", params.denyExchanges.join(","));
  }

  const apiKey = process.env.LIFI_API_KEY?.trim();
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { accept: "application/json", ...(apiKey ? { "x-lifi-api-key": apiKey } : {}) },
      signal: AbortSignal.timeout(params.timeoutMs ?? 6_500),
      cache: "no-store",
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw new LifiQuoteError("Jumper / LI.FI quote timed out.", 504, "TIMEOUT");
    }
    throw new LifiQuoteError("Jumper / LI.FI routing is temporarily unavailable.", 0, "UPSTREAM");
  }

  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as { message?: string; code?: number } | null;
    const detail = typeof errBody?.message === "string" ? errBody.message : null;
    if (res.status === 400 || res.status === 404 || res.status === 422) {
      throw new LifiQuoteError(
        "No liquidity route is available for this token pair on Base.",
        res.status,
        "NO_ROUTE",
        detail,
      );
    }
    throw new LifiQuoteError("Jumper / LI.FI routing is temporarily unavailable.", res.status, "UPSTREAM", detail);
  }

  const body = (await res.json().catch(() => null)) as LifiQuoteBody | null;
  const estimate = body?.estimate;

  const buyAmountRaw = bigintFromUnknown(estimate?.toAmount);
  if (buyAmountRaw <= 0n) {
    throw new LifiQuoteError("No liquidity route is available for this token pair on Base.", 422, "NO_ROUTE");
  }
  const minBuyAmountRaw = (() => {
    const min = bigintFromUnknown(estimate?.toAmountMin);
    return min > 0n ? min : buyAmountRaw;
  })();

  const approvalAddress =
    typeof estimate?.approvalAddress === "string" &&
    ADDRESS_PATTERN.test(estimate.approvalAddress) &&
    estimate.approvalAddress.toLowerCase() !== "0x0000000000000000000000000000000000000000"
      ? (estimate.approvalAddress as Address)
      : null;

  const gasCosts = Array.isArray(estimate?.gasCosts) ? estimate.gasCosts : [];
  const gasUsdTotal = gasCosts.reduce((sum, cost) => {
    const value = Number(cost?.amountUSD);
    return Number.isFinite(value) && value > 0 ? sum + value : sum;
  }, 0);
  const estimatedGasUsd = gasUsdTotal > 0 ? (gasUsdTotal >= 0.01 ? gasUsdTotal.toFixed(2) : gasUsdTotal.toFixed(4)) : null;

  const fromUsd = Number(estimate?.fromAmountUSD);
  const toUsd = Number(estimate?.toAmountUSD);
  const priceImpactPct =
    Number.isFinite(fromUsd) && fromUsd > 0 && Number.isFinite(toUsd) && toUsd > 0
      ? Math.max(0, ((fromUsd - toUsd) / fromUsd) * 100).toFixed(2)
      : null;

  const steps = Array.isArray(body?.includedSteps) ? body.includedSteps : [];
  const swapSteps = steps.filter((step) => !isProtocolFeeStep(step));
  const sources = [
    ...new Set(
      swapSteps
        .map((step) => step.toolDetails?.name || step.tool)
        .filter((v): v is string => typeof v === "string" && v.length > 0),
    ),
  ];
  if (sources.length === 0) {
    sources.push(body?.toolDetails?.name || body?.tool || "LI.FI");
  }

  let path: string[] = [];
  for (const step of swapSteps) {
    const from = step.action?.fromToken?.symbol?.trim();
    const to = step.action?.toToken?.symbol?.trim();
    if (!from || !to || from.toUpperCase() === to.toUpperCase()) continue;
    if (path.length === 0) {
      path.push(from, to);
      continue;
    }
    const last = path[path.length - 1]!;
    if (from.toUpperCase() === last.toUpperCase()) {
      if (to.toUpperCase() !== last.toUpperCase()) path.push(to);
    } else if (from.toUpperCase() === path[0]!.toUpperCase() && to.toUpperCase() === last.toUpperCase()) {
      // Parallel split over the same pair; its tool is already captured in `sources`.
      continue;
    } else {
      if (from.toUpperCase() !== last.toUpperCase()) path.push(from);
      if (to.toUpperCase() !== path[path.length - 1]!.toUpperCase()) path.push(to);
    }
  }
  if (path.length < 2) path = [params.sellSymbol, params.buySymbol];

  const routeDisplay = `${path.join(" → ")} via ${sources.join(" + ")} (Jumper)`;

  const tx = body?.transactionRequest;
  const transactionRequest =
    typeof tx?.to === "string" &&
    ADDRESS_PATTERN.test(tx.to) &&
    typeof tx?.data === "string" &&
    /^0x[0-9a-fA-F]+$/.test(tx.data)
      ? (() => {
          const gas = bigintFromUnknown(tx.gasLimit ?? tx.gas);
          return {
            to: tx.to as Address,
            data: tx.data as Hex,
            value: bigintFromUnknown(tx.value),
            ...(gas > 0n ? { gas } : {}),
          };
        })()
      : null;

  return {
    provider: "lifi",
    providerLabel: "Jumper / LI.FI",
    tool: body?.tool ?? "lifi",
    toolName: body?.toolDetails?.name ?? sources[0] ?? "LI.FI",
    buyAmountRaw,
    minBuyAmountRaw,
    approvalAddress,
    estimatedGasUsd,
    priceImpactPct,
    fromAmountUsd: Number.isFinite(fromUsd) && fromUsd > 0 ? fromUsd : null,
    toAmountUsd: Number.isFinite(toUsd) && toUsd > 0 ? toUsd : null,
    sources,
    path,
    routeDisplay,
    transactionRequest,
  };
}

/**
 * Like fetchLifiBaseQuote but requires an executable transactionRequest - used at execution
 * time where an indicative-only quote is useless.
 */
export async function fetchLifiBaseExecutableSwap(params: {
  sellToken: Address;
  buyToken: Address;
  sellSymbol: string;
  buySymbol: string;
  sellUnits: bigint;
  fromAddress: Address;
  slippageBps: number;
  timeoutMs?: number;
  denyExchanges?: string[];
}): Promise<LifiExecutableSwap> {
  const quote = await fetchLifiBaseQuote({ ...params, timeoutMs: params.timeoutMs ?? 8_000 });
  const tx = quote.transactionRequest;
  if (!tx) {
    throw new LifiQuoteError("Jumper / LI.FI returned an incomplete executable quote.", 0, "UPSTREAM");
  }
  return {
    provider: "lifi",
    providerLabel: "Jumper / LI.FI",
    tool: quote.tool,
    to: tx.to,
    data: tx.data,
    value: tx.value,
    buyAmount: quote.buyAmountRaw.toString(),
    minBuyAmount: quote.minBuyAmountRaw.toString(),
    allowanceSpender: quote.approvalAddress ?? tx.to,
    routeDisplay: quote.routeDisplay,
    sources: quote.sources,
    ...(tx.gas ? { gas: tx.gas } : {}),
  };
}
