import type { Address, Hex } from "viem";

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

/**
 * Fetches an executable Odos Base Mainnet swap. Every upstream, timeout, or malformed-response
 * branch returns null so callers can cleanly fall back without masking the primary venue error.
 */
export async function fetchOdosBaseSwap(params: {
  sellToken: Address;
  buyToken: Address;
  sellUnits: bigint;
  taker: Address;
  slippageBps: number;
}): Promise<{ to: Address; data: Hex; value: bigint; buyAmount: string; routerAddress: Address; gas?: bigint } | null> {
  try {
    const quoteRes = await fetch("https://api.odos.xyz/sor/quote/v2", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chainId: 8453,
        inputTokens: [{ tokenAddress: params.sellToken, amount: params.sellUnits.toString() }],
        outputTokens: [{ tokenAddress: params.buyToken, proportion: 1 }],
        userAddr: params.taker,
        slippageLimitPercent: Math.max(0.5, params.slippageBps / 100),
        disableRFQs: true,
        compact: true,
      }),
      signal: AbortSignal.timeout(4_000),
      cache: "no-store",
    });
    if (!quoteRes.ok) return null;
    const quote = (await quoteRes.json().catch(() => null)) as {
      pathId?: unknown;
      outAmounts?: unknown;
    } | null;
    const pathId = typeof quote?.pathId === "string" ? quote.pathId : null;
    if (!pathId) return null;

    const assembleRes = await fetch("https://api.odos.xyz/sor/assemble", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        userAddr: params.taker,
        pathId,
        simulate: false,
      }),
      signal: AbortSignal.timeout(4_000),
      cache: "no-store",
    });
    if (!assembleRes.ok) return null;
    const assembled = (await assembleRes.json().catch(() => null)) as {
      transaction?: {
        to?: unknown;
        data?: unknown;
        value?: unknown;
        gas?: unknown;
      };
      outputTokens?: Array<{ amount?: unknown }>;
    } | null;
    const to = assembled?.transaction?.to;
    const data = assembled?.transaction?.data;
    if (typeof to !== "string" || !to.startsWith("0x") || typeof data !== "string" || !data.startsWith("0x")) return null;
    const outAmount = Array.isArray(quote?.outAmounts) && typeof quote.outAmounts[0] === "string" ? quote.outAmounts[0] : null;
    const assembledOutAmount = assembled?.outputTokens?.[0]?.amount;
    const buyAmount =
      outAmount ??
      (typeof assembledOutAmount === "string" ? assembledOutAmount : typeof assembledOutAmount === "number" ? String(Math.trunc(assembledOutAmount)) : "0");
    const gas = bigintFromUnknown(assembled?.transaction?.gas);
    return {
      to: to as Address,
      data: data as Hex,
      value: bigintFromUnknown(assembled?.transaction?.value),
      buyAmount,
      routerAddress: to as Address,
      ...(gas > 0n ? { gas } : {}),
    };
  } catch {
    return null;
  }
}
