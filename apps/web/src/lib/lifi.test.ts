import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchLifiBaseExecutableSwap,
  fetchLifiBaseQuote,
  LifiQuoteError,
} from "./lifi";

const SELL = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
const BUY = "0xb20000000000000000000078ee7ce2fE4908108C" as const;
const FROM = "0x1111111111111111111111111111111111111111" as const;
const VENUE = "0x2222222222222222222222222222222222222222" as const;
const APPROVAL = "0x3333333333333333333333333333333333333333" as const;

const params = {
  sellToken: SELL,
  buyToken: BUY,
  sellSymbol: "USDC",
  buySymbol: "NVDA",
  sellUnits: 1_000_000n,
  fromAddress: FROM,
  slippageBps: 50,
};

function lifiBody(overrides: Record<string, unknown> = {}) {
  return {
    tool: "1inch",
    toolDetails: { name: "1inch" },
    includedSteps: [
      {
        tool: "1inch",
        toolDetails: { name: "1inch" },
        action: {
          fromToken: { symbol: "USDC" },
          toToken: { symbol: "NVDA" },
        },
      },
    ],
    estimate: {
      toAmount: "6500000",
      toAmountMin: "6450000",
      approvalAddress: APPROVAL,
      fromAmountUSD: "1.00",
      toAmountUSD: "0.99",
      gasCosts: [{ amountUSD: "0.012" }],
    },
    transactionRequest: {
      to: VENUE,
      data: "0xabcdef",
      value: "0x0",
      gasLimit: "250000",
    },
    ...overrides,
  };
}

function okResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

describe("fetchLifiBaseQuote", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    delete process.env.LIFI_API_KEY;
    delete process.env.JUMPER_INTEGRATOR;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends Base-to-Base params with CHEAPEST order and the fazerpay integrator", async () => {
    fetchMock.mockResolvedValue(okResponse(lifiBody()));
    await fetchLifiBaseQuote(params);
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.origin + url.pathname).toBe("https://li.quest/v1/quote");
    expect(url.searchParams.get("fromChain")).toBe("8453");
    expect(url.searchParams.get("toChain")).toBe("8453");
    expect(url.searchParams.get("fromToken")).toBe(SELL);
    expect(url.searchParams.get("toToken")).toBe(BUY);
    expect(url.searchParams.get("fromAmount")).toBe("1000000");
    expect(url.searchParams.get("fromAddress")).toBe(FROM);
    expect(url.searchParams.get("toAddress")).toBe(FROM);
    expect(url.searchParams.get("slippage")).toBe("0.005");
    expect(url.searchParams.get("order")).toBe("CHEAPEST");
    expect(url.searchParams.get("integrator")).toBe("fazerpay");
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.accept).toBe("application/json");
    expect(headers["x-lifi-api-key"]).toBeUndefined();
  });

  it("sends the x-lifi-api-key header and JUMPER_INTEGRATOR override when configured", async () => {
    process.env.LIFI_API_KEY = "  test-key  ";
    process.env.JUMPER_INTEGRATOR = "custom-int";
    fetchMock.mockResolvedValue(okResponse(lifiBody()));
    await fetchLifiBaseQuote(params);
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get("integrator")).toBe("custom-int");
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers["x-lifi-api-key"]).toBe("test-key");
  });

  it("parses estimate, sources, path, price impact, gas, and transactionRequest", async () => {
    fetchMock.mockResolvedValue(okResponse(lifiBody()));
    const quote = await fetchLifiBaseQuote(params);
    expect(quote.provider).toBe("lifi");
    expect(quote.providerLabel).toBe("Jumper / LI.FI");
    expect(quote.buyAmountRaw).toBe(6500000n);
    expect(quote.minBuyAmountRaw).toBe(6450000n);
    expect(quote.approvalAddress).toBe(APPROVAL);
    expect(quote.estimatedGasUsd).toBe("0.01");
    expect(quote.priceImpactPct).toBe("1.00");
    expect(quote.sources).toEqual(["1inch"]);
    expect(quote.path).toEqual(["USDC", "NVDA"]);
    expect(quote.routeDisplay).toBe("USDC → NVDA via 1inch (Jumper)");
    expect(quote.transactionRequest).toEqual({
      to: VENUE,
      data: "0xabcdef",
      value: 0n,
      gas: 250000n,
    });
  });

  it("parses decimal value strings and tolerates missing optional fields", async () => {
    fetchMock.mockResolvedValue(
      okResponse(
        lifiBody({
          includedSteps: [],
          estimate: { toAmount: "123" },
          transactionRequest: { to: VENUE, data: "0x00", value: "42", gas: "100000" },
        }),
      ),
    );
    const quote = await fetchLifiBaseQuote(params);
    expect(quote.minBuyAmountRaw).toBe(123n);
    expect(quote.approvalAddress).toBeNull();
    expect(quote.estimatedGasUsd).toBeNull();
    expect(quote.priceImpactPct).toBeNull();
    expect(quote.sources).toEqual(["1inch"]);
    expect(quote.path).toEqual(["USDC", "NVDA"]);
    expect(quote.transactionRequest?.value).toBe(42n);
    expect(quote.transactionRequest?.gas).toBe(100000n);
  });

  it("rejects invalid approval addresses and malformed transactionRequest", async () => {
    fetchMock.mockResolvedValue(
      okResponse(
        lifiBody({
          estimate: { toAmount: "123", approvalAddress: "not-an-address" },
          transactionRequest: { to: "bad", data: "0x00" },
        }),
      ),
    );
    const quote = await fetchLifiBaseQuote(params);
    expect(quote.approvalAddress).toBeNull();
    expect(quote.transactionRequest).toBeNull();
  });

  it.each([400, 404, 422])("maps HTTP %i to NO_ROUTE", async (status) => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ message: "no route" }), { status }));
    const err = await fetchLifiBaseQuote(params).catch((e) => e);
    expect(err).toBeInstanceOf(LifiQuoteError);
    expect(err.code).toBe("NO_ROUTE");
    expect(err.status).toBe(status);
    expect(err.detail).toBe("no route");
  });

  it("maps 5xx to UPSTREAM", async () => {
    fetchMock.mockResolvedValue(new Response("oops", { status: 502 }));
    const err = await fetchLifiBaseQuote(params).catch((e) => e);
    expect(err).toBeInstanceOf(LifiQuoteError);
    expect(err.code).toBe("UPSTREAM");
    expect(err.status).toBe(502);
  });

  it("maps aborts to TIMEOUT", async () => {
    const abortError = new Error("The operation timed out");
    abortError.name = "TimeoutError";
    fetchMock.mockRejectedValue(abortError);
    const err = await fetchLifiBaseQuote(params).catch((e) => e);
    expect(err).toBeInstanceOf(LifiQuoteError);
    expect(err.code).toBe("TIMEOUT");
    expect(err.status).toBe(504);
  });

  it("sets denyExchanges on the request URL when provided", async () => {
    fetchMock.mockResolvedValue(okResponse(lifiBody()));
    await fetchLifiBaseQuote({ ...params, denyExchanges: ["fly"] });
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get("denyExchanges")).toBe("fly");
  });

  it("throws NO_ROUTE when toAmount is zero or missing", async () => {
    fetchMock.mockResolvedValue(okResponse(lifiBody({ estimate: { toAmount: "0" } })));
    const err = await fetchLifiBaseQuote(params).catch((e) => e);
    expect(err).toBeInstanceOf(LifiQuoteError);
    expect(err.code).toBe("NO_ROUTE");
  });

  it("strips protocol Integrator Fee steps and deduplicates repeated symbols", async () => {
    fetchMock.mockResolvedValue(
      okResponse(
        lifiBody({
          includedSteps: [
            {
              type: "protocol",
              tool: "feeCollection",
              toolDetails: { name: "Integrator Fee" },
              action: {
                fromToken: { symbol: "TSLAc" },
                toToken: { symbol: "TSLAc" },
              },
            },
            {
              type: "swap",
              tool: "fly",
              toolDetails: { name: "Fly" },
              action: {
                fromToken: { symbol: "TSLAc" },
                toToken: { symbol: "USDC" },
              },
            },
          ],
        }),
      ),
    );
    const quote = await fetchLifiBaseQuote({ ...params, sellSymbol: "TSLA", buySymbol: "USDC" });
    expect(quote.path).toEqual(["TSLAc", "USDC"]);
    expect(quote.sources).toEqual(["Fly"]);
    expect(quote.routeDisplay).toBe("TSLAc → USDC via Fly (Jumper)");
  });

  it("collapses parallel split steps over the same pair while keeping both sources", async () => {
    fetchMock.mockResolvedValue(
      okResponse(
        lifiBody({
          includedSteps: [
            {
              type: "swap",
              tool: "fly",
              toolDetails: { name: "Fly" },
              action: { fromToken: { symbol: "TSLAc" }, toToken: { symbol: "USDC" } },
            },
            {
              type: "swap",
              tool: "aerodrome",
              toolDetails: { name: "Aerodrome" },
              action: { fromToken: { symbol: "TSLAc" }, toToken: { symbol: "USDC" } },
            },
          ],
        }),
      ),
    );
    const quote = await fetchLifiBaseQuote({ ...params, sellSymbol: "TSLA", buySymbol: "USDC" });
    expect(quote.path).toEqual(["TSLAc", "USDC"]);
    expect(quote.sources).toEqual(["Fly", "Aerodrome"]);
    expect(quote.routeDisplay).toBe("TSLAc → USDC via Fly + Aerodrome (Jumper)");
  });

  it("preserves real multi-hop paths after stripping protocol fee steps", async () => {
    fetchMock.mockResolvedValue(
      okResponse(
        lifiBody({
          includedSteps: [
            {
              type: "protocol",
              tool: "feeForwarder",
              toolDetails: { name: "Integrator Fee" },
              action: { fromToken: { symbol: "TSLAc" }, toToken: { symbol: "TSLAc" } },
            },
            {
              type: "swap",
              tool: "uniswap",
              toolDetails: { name: "Uniswap" },
              action: { fromToken: { symbol: "TSLAc" }, toToken: { symbol: "WETH" } },
            },
            {
              type: "swap",
              tool: "aerodrome",
              toolDetails: { name: "Aerodrome" },
              action: { fromToken: { symbol: "WETH" }, toToken: { symbol: "USDC" } },
            },
          ],
        }),
      ),
    );
    const quote = await fetchLifiBaseQuote({ ...params, sellSymbol: "TSLA", buySymbol: "USDC" });
    expect(quote.path).toEqual(["TSLAc", "WETH", "USDC"]);
    expect(quote.sources).toEqual(["Uniswap", "Aerodrome"]);
  });

  it("normalizes zeroAddress approvalAddress to null for native ETH sells and falls back to tx.to", async () => {
    fetchMock.mockResolvedValue(
      okResponse(
        lifiBody({
          estimate: {
            toAmount: "33000000",
            toAmountMin: "32800000",
            approvalAddress: "0x0000000000000000000000000000000000000000",
          },
          transactionRequest: {
            to: VENUE,
            data: "0xabcdef",
            value: "0x2386f26fc10000",
          },
        }),
      ),
    );
    const exec = await fetchLifiBaseExecutableSwap({
      ...params,
      sellToken: "0x0000000000000000000000000000000000000000",
      buyToken: SELL,
      sellSymbol: "ETH",
      buySymbol: "USDC",
      sellUnits: 10_000_000_000_000_000n,
    });
    expect(exec.allowanceSpender).toBe(VENUE);
    expect(exec.value).toBe(10_000_000_000_000_000n);
  });
});

describe("fetchLifiBaseExecutableSwap", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the executable venue with the approval spender", async () => {
    fetchMock.mockResolvedValue(okResponse(lifiBody()));
    const exec = await fetchLifiBaseExecutableSwap(params);
    expect(exec.provider).toBe("lifi");
    expect(exec.to).toBe(VENUE);
    expect(exec.data).toBe("0xabcdef");
    expect(exec.value).toBe(0n);
    expect(exec.buyAmount).toBe("6500000");
    expect(exec.minBuyAmount).toBe("6450000");
    expect(exec.allowanceSpender).toBe(APPROVAL);
    expect(exec.gas).toBe(250000n);
    expect(exec.tool).toBe("1inch");
  });

  it("falls back to the transaction to address as spender", async () => {
    fetchMock.mockResolvedValue(okResponse(lifiBody({ estimate: { toAmount: "10" } })));
    const exec = await fetchLifiBaseExecutableSwap(params);
    expect(exec.allowanceSpender).toBe(VENUE);
  });

  it("throws UPSTREAM when transactionRequest is missing", async () => {
    fetchMock.mockResolvedValue(okResponse(lifiBody({ transactionRequest: undefined })));
    const err = await fetchLifiBaseExecutableSwap(params).catch((e) => e);
    expect(err).toBeInstanceOf(LifiQuoteError);
    expect(err.code).toBe("UPSTREAM");
  });
});
