import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BASE_ETH_ADDRESS, BASE_USDC_ADDRESS, baseSwapAssets, buildReferenceSwapQuote, decimalAmount, defaultSwapSlippageBps, routeDisplay, toZeroXTokenAddress, ZEROX_NATIVE_ETH_ADDRESS } from "./swap";
import { isSwapAssetSymbol, swapAssetMeta } from "./swap-asset-server";
import { signSwapQuotePayload, verifySwapQuoteToken } from "./swap-quote-token";

const TEST_QUOTE_SECRET = "test-swap-quote-secret-32chars!!";
const signTestQuote = (payload: Parameters<typeof signSwapQuotePayload>[0]) => signSwapQuotePayload(payload, { secret: TEST_QUOTE_SECRET });
import { fetchOdosBaseSwap } from "./odos";

const executeRouteSource = readFileSync(join(process.cwd(), "src/app/api/swap/execute/route.ts"), "utf8");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("swap asset registry", () => {
  it("supports USDC, ETH, primaries, secondary stocks and brand aliases across the live catalog", () => {
    for (const symbol of ["USDC", "ETH", "NFLX", "META", "AMZN", "NVDA", "AAPL", "MCD", "MSFT", "TSLA", "SPACEX", "GOOGL", "CRCL"]) {
      expect(isSwapAssetSymbol(symbol)).toBe(true);
    }
    expect(swapAssetMeta("ETH")).toMatchObject({
      symbol: "ETH",
      address: BASE_ETH_ADDRESS,
      decimals: 18,
      price: null,
    });
    expect(toZeroXTokenAddress(BASE_ETH_ADDRESS)).toBe(ZEROX_NATIVE_ETH_ADDRESS);
    expect(toZeroXTokenAddress(BASE_USDC_ADDRESS)).toBe(BASE_USDC_ADDRESS);
    // Secondary positive-supply stocks resolve too - the catalog is no longer seed-scoped.
    expect(isSwapAssetSymbol("RKT")).toBe(true);
    expect(isSwapAssetSymbol("RKTc")).toBe(true);
    expect(isSwapAssetSymbol("SOL")).toBe(false);
    // COIN was a placeholder seed with no deployed contract - it never resolves.
    expect(isSwapAssetSymbol("COIN")).toBe(false);
  });

  it("resolves a secondary B20 pair with exact chain identity and null-safe NAV", () => {
    const meta = swapAssetMeta("RKT");
    expect(meta).not.toBeNull();
    // The canonical B20 contract - an impostor sharing only the ticker can never resolve,
    // because resolution runs through the validated catalog itself.
    expect(meta!.address).toBe("0xb200000000000000000000000D3176ee4af1102d");
    expect(meta!.address!.toLowerCase().startsWith("0xb200000000000000000000")).toBe(true);
    expect(meta!.decimals).toBe(8);
    expect(meta!.symbol).toBe("RKT");
    // RKTc carries no issuer NAV: the price stays null and is never coerced to a fabricated 0.
    expect(meta!.price).toBeNull();
    // Every resolvable stock contract is prefix-pinned - the impostor rejection is structural.
    const tsla = swapAssetMeta("TSLA");
    expect(tsla!.address!.toLowerCase().startsWith("0xb200000000000000000000")).toBe(true);
    expect(typeof tsla!.price).toBe("number");
    expect(tsla!.price).toBeGreaterThan(0);
  });

  it("keeps USDC pinned and rejects unknown symbols without a contract", () => {
    expect(swapAssetMeta("USDC")).toMatchObject({ decimals: 6, price: 1 });
    expect(swapAssetMeta("DEFINITELY_NOT_A_TOKEN")).toBeNull();
  });
});

describe("reference swap quotes", () => {
  it("computes deterministic output, fee, minimum receive and route", () => {
    const quote = buildReferenceSwapQuote({
      sellToken: "USDC",
      buyToken: "NVDA",
      sellAmount: "100",
      sellPrice: 1,
      buyPrice: 180,
      slippageBps: 50,
      userId: "user-1",
      jti: "jti-1",
    }, signTestQuote);
    expect(quote).not.toBeNull();
    if (!quote) return;
    expect(quote.route.sources).toContain("Aerodrome Slipstream");
    expect(Number(quote.buyAmount)).toBeGreaterThan(0.5);
    expect(Number(quote.minBuyAmount)).toBeLessThan(Number(quote.buyAmount));
    expect(quote.fazerFeeBps).toBe(5);
    expect(quote.sponsored).toBe(true);
  });

  it("round-trips quote tokens for execute validation", () => {
    const quote = buildReferenceSwapQuote({
      sellToken: "NVDA",
      buyToken: "AAPL",
      sellAmount: "0.05",
      sellPrice: 180,
      buyPrice: 250,
      slippageBps: 50,
      userId: "user-1",
      jti: "jti-2",
    }, signTestQuote);
    expect(quote).not.toBeNull();
    if (!quote) return;
    const decoded = verifySwapQuoteToken(quote.quoteToken, { secret: TEST_QUOTE_SECRET });
    expect(decoded?.sellToken).toBe("NVDA");
    expect(decoded?.buyToken).toBe("AAPL");
    expect(decoded?.buyAmount).toBe(quote.buyAmount);
  });
});

describe("defaultSwapSlippageBps", () => {
  it("uses 50 bps when either leg is USDC and 100 bps for stock-to-stock 2-hop routes", () => {
    expect(defaultSwapSlippageBps("USDC", "NFLX")).toBe(50);
    expect(defaultSwapSlippageBps("NFLX", "USDC")).toBe(50);
    expect(defaultSwapSlippageBps("NFLX", "META")).toBe(100);
  });
});

describe("fetchOdosBaseSwap", () => {
  const params = {
    sellToken: "0x1111111111111111111111111111111111111111",
    buyToken: "0x2222222222222222222222222222222222222222",
    sellUnits: 1000000n,
    taker: "0x3333333333333333333333333333333333333333",
    slippageBps: 100,
  } as const;

  it("returns null cleanly on upstream errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 530 }));
    await expect(fetchOdosBaseSwap(params)).resolves.toBeNull();

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    await expect(fetchOdosBaseSwap(params)).resolves.toBeNull();
  });

  it("parses a successful quote and assembled transaction", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ pathId: "path-1", outAmounts: ["123456"] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          transaction: {
            to: "0x4444444444444444444444444444444444444444",
            data: "0xabcdef",
            value: "0",
            gas: "300000",
          },
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchOdosBaseSwap(params);
    expect(result).toEqual({
      to: "0x4444444444444444444444444444444444444444",
      data: "0xabcdef",
      value: 0n,
      buyAmount: "123456",
      routerAddress: "0x4444444444444444444444444444444444444444",
      gas: 300000n,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/sor/quote/v2");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/sor/assemble");
  });
});

describe("live swap execution reliability invariants", () => {
  it("validates the on-chain sell balance before preflight, quotes, or approvals", () => {
    const balanceCheck = executeRouteSource.indexOf("onChainSellBalance = await getBaseMainnetClient().readContract");
    const preflightCheck = executeRouteSource.indexOf("const preflight = await computeLiveGasPreflight");
    const quoteFetch = executeRouteSource.indexOf("executeSingleHopSwap({", preflightCheck);
    expect(balanceCheck).toBeGreaterThan(-1);
    expect(preflightCheck).toBeGreaterThan(balanceCheck);
    expect(quoteFetch).toBeGreaterThan(preflightCheck);
    expect(executeRouteSource).toContain("Insufficient ${quote.sellToken} balance for this swap.");
  });

  it("caps same-token gas fees, uses Odos fallback, retries once, and re-tops-up before leg 2", () => {
    expect(executeRouteSource).toContain("const headroom = onChainSellBalance > sellUnits ? onChainSellBalance - sellUnits : 0n");
    expect(executeRouteSource).toContain("feeUnits = feeUnits > headroom ? headroom : feeUnits");
    expect(executeRouteSource).toContain("fetchOdosBaseSwap({");
    expect(executeRouteSource).toContain("const retrySlippageBps = Math.min(300, params.slippageBps + 100)");
    // Both sponsorship points now carry the exact reimbursement evidence and per-user identity.
    expect((executeRouteSource.match(/sponsorSmartAccountGasFromRelayer\(\{/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((executeRouteSource.match(/reimbursementUnits:/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("routes through Jumper / LI.FI first with 0x and Odos fallbacks, no max approval, no 0x key gate", () => {
    expect(executeRouteSource).toContain("fetchBestExecutableSwap");
    expect(executeRouteSource).toContain("fetchLifiBaseExecutableSwap({");
    expect(executeRouteSource).toContain("encodeErc20Approve(venue.allowanceSpender, params.sellUnits)");
    expect(executeRouteSource).not.toContain("maxUint256");
    expect(executeRouteSource).not.toContain("executeSingleHopZeroXSwap");
    expect(executeRouteSource).not.toContain("!process.env.ZEROX_API_KEY");
    expect(executeRouteSource).not.toContain("ensureStandaloneAllowance");
    expect(executeRouteSource).toContain('provider: "odos"');
    expect(executeRouteSource).toContain("routeDisplay");
  });

  it("sizes every batch call with a uniform overrideGasLimit and denies the failed exchange on retry", () => {
    expect(executeRouteSource).toContain("ERC20_CALL_GAS_LIMIT = 100_000n");
    expect(executeRouteSource).toContain("MIN_SWAP_CALL_GAS_LIMIT = 1_100_000n");
    expect(executeRouteSource).toContain("MAX_SWAP_CALL_GAS_LIMIT = 2_500_000n");
    expect(executeRouteSource).toContain("resolveSwapCallGasLimit(venue.gas)");
    expect((executeRouteSource.match(/overrideGasLimit:/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(executeRouteSource).toContain("denyExchanges");
    expect(executeRouteSource).toContain("lastVenueTool");
  });

  it("maps the IG revert reason to a clean retryable conflict", () => {
    expect(executeRouteSource).toContain("(revert:");
    expect(executeRouteSource).toContain('revertReason.toLowerCase() === "ig"');
    expect(executeRouteSource).toContain("Swap ran out of execution gas on-chain (IG).");
  });

  it("reads native ETH balance with getBalance and skips ERC-20 approve when selling native ETH", () => {
    expect(executeRouteSource).toContain("getBaseMainnetClient().getBalance({ address: smartAccountAddress })");
    expect(executeRouteSource).toContain("if (!sellingNative && currentAllowance < params.sellUnits)");
    expect(executeRouteSource).toContain("tokenAddress.toLowerCase() !== zeroAddress");
  });
});

describe("baseSwapAssets / decimalAmount / routeDisplay", () => {
  it("lists USDC first (6 dec), ETH second (18 dec), then stocks (8 dec)", () => {
    const assets = baseSwapAssets(
      [{ symbol: "NVDA", name: "NVIDIA", icon: "x", price: 180, balance: 1, contractAddress: "0xabc" }],
      42,
      { balance: 0.0234, price: 3312.5 },
    );
    expect(assets[0]?.symbol).toBe("USDC");
    expect(assets[0]?.decimals).toBe(6);
    expect(assets[0]?.address).toBe(BASE_USDC_ADDRESS);
    expect(assets[0]?.balance).toBe(42);
    expect(assets[1]?.symbol).toBe("ETH");
    expect(assets[1]?.decimals).toBe(18);
    expect(assets[1]?.address).toBe(BASE_ETH_ADDRESS);
    expect(assets[1]?.balance).toBe(0.0234);
    expect(assets[1]?.price).toBe(3312.5);
    expect(assets[2]?.symbol).toBe("NVDA");
    expect(assets[2]?.decimals).toBe(8);
  });

  it("formats decimal amounts per-asset", () => {
    expect(decimalAmount("USDC", 1.5)).toBe("1.5");
    expect(decimalAmount("NVDA", 0.25000000)).toBe("0.25");
    expect(decimalAmount("NVDA", 0)).toBe("0");
    expect(decimalAmount("NVDA", -1)).toBe("0");
  });

  it("builds the expected route display per pair", () => {
    expect(routeDisplay("USDC", "NVDA").path).toEqual(["USDC", "NVDA"]);
    expect(routeDisplay("NVDA", "USDC").path).toEqual(["NVDA", "USDC"]);
    expect(routeDisplay("NVDA", "AAPL").path).toEqual(["NVDA", "USDC", "AAPL"]);
  });
});
