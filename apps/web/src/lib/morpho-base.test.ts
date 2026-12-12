import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  multicall: vi.fn(),
}));

vi.mock("@/lib/cdp", () => ({
  getBaseMainnetClient: () => ({ multicall: mocks.multicall }),
}));

vi.mock("@/lib/tokenized-stock-feed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tokenized-stock-feed")>();
  return {
    ...actual,
    coinbaseTokenizedStocks: async () => [],
  };
});

function usdcUnits(amount: number): bigint {
  return BigInt(amount) * 1_000_000n;
}

function marketTuple(supplyUsdc: number, borrowUsdc: number): bigint[] {
  return [usdcUnits(supplyUsdc), 0n, usdcUnits(borrowUsdc), 0n, 0n, 0n];
}

function mockPositiveMulticall(zeroLiquidityMarketId?: string) {
  mocks.multicall.mockImplementation(async ({ contracts }: { contracts: Array<{ functionName: string; args?: readonly unknown[] }> }) =>
    contracts.map((contract) => {
      if (contract.functionName === "totalAssets") return { status: "success", result: usdcUnits(100_000) };
      if (contract.functionName === "maxDeposit") return { status: "success", result: usdcUnits(50_000) };
      const zeroLiquidity = zeroLiquidityMarketId && contract.args?.[0] === zeroLiquidityMarketId;
      return { status: "success", result: zeroLiquidity ? marketTuple(2_000, 2_000) : marketTuple(2_000, 1_000) };
    }),
  );
}

async function importFreshMorphoBase() {
  vi.resetModules();
  return import("./morpho-base");
}

describe("Morpho Base live market resilience", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("falls back to on-chain Multicall3 reads when both GraphQL endpoints fail", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("Morpho GraphQL down"));
    vi.stubGlobal("fetch", fetchMock);
    mockPositiveMulticall();

    const mod = await importFreshMorphoBase();
    const result = await mod.fetchMorphoBaseMarkets();

    // Both GraphQL endpoints are tried before the on-chain fallback; unrelated upstream reads
    // (stock price feeds for borrow-market valuation) may fire their own fetches alongside.
    const graphQlCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes("graphql"));
    expect(graphQlCalls.length).toBe(2);
    expect(graphQlCalls[0]?.[0]).toBe("https://api.morpho.org/graphql");
    expect(graphQlCalls[1]?.[0]).toBe("https://blue-api.morpho.org/graphql");
    expect(mocks.multicall).toHaveBeenCalledTimes(2);
    expect(mocks.multicall.mock.calls[0]?.[0]).toMatchObject({
      multicallAddress: "0xcA11bde05977b3631167028862bE2a173976CA11",
      allowFailure: true,
    });
    expect(result.source).toBe("live");
    expect(result.vaults.length).toBe(6);
    expect(result.vaults.every((vault) => vault.tvl > 0 && /^0x[a-fA-F0-9]{40}$/.test(vault.id))).toBe(true);
    expect(result.borrowMarkets.length).toBeGreaterThan(0);
    expect(result.borrowMarkets.every((market) => market.live && market.liquidityUsd > 0.01)).toBe(true);
  }, 10_000);

  it("strictly excludes zero-liquidity markets and never emits NFLX or CRCL borrow rows", async () => {
    const graphqlBody = {
      data: {
        vaults: {
          items: [
            {
              address: "0xeE8F4eC5672F09119b96Ab6fB59C27E1b7e44b61",
              name: "Gauntlet USDC Prime",
              symbol: "gtUSDCp",
              metadata: { description: "Live vault" },
              state: { netApy: 0.04, apy: 0.04, totalAssetsUsd: 100_000, fee: 0, allocation: [] },
            },
          ],
        },
        markets: {
          items: [
            {
              marketId: "0xae1a30486234bf7e7ac166c7c03d9bc5f2cd8a39be2c48e73c665ac7148c3c28",
              lltv: "625000000000000000",
              collateralAsset: { symbol: "AAPLc", name: "Apple Inc." },
              state: { borrowApy: 0.05, utilization: 0.5, liquidityAssetsUsd: 25, supplyAssetsUsd: 100, borrowAssetsUsd: 75 },
            },
            {
              marketId: "0x0000000000000000000000000000000000000000000000000000000000000001",
              lltv: "625000000000000000",
              collateralAsset: { symbol: "NFLXc", name: "Netflix Inc" },
              state: { borrowApy: 0.05, utilization: 1, liquidityAssetsUsd: 0, supplyAssetsUsd: 10, borrowAssetsUsd: 10 },
            },
            {
              marketId: "0x0000000000000000000000000000000000000000000000000000000000000002",
              lltv: "625000000000000000",
              collateralAsset: { symbol: "CRCLc", name: "Circle Internet Group Inc." },
              state: { borrowApy: 0.05, utilization: 1, liquidityAssetsUsd: 0, supplyAssetsUsd: 10, borrowAssetsUsd: 10 },
            },
            {
              marketId: "0xb4b42dd66cef25614b94510a910d54b2c148e7621d22b4271566724beda63d13",
              lltv: "625000000000000000",
              collateralAsset: { symbol: "NVDAc", name: "NVIDIA Corporation" },
              state: { borrowApy: 0.05, utilization: 1, liquidityAssetsUsd: 0.01, supplyAssetsUsd: 10, borrowAssetsUsd: 10 },
            },
          ],
        },
      },
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(graphqlBody), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const mod = await importFreshMorphoBase();
    const result = await mod.fetchMorphoBaseMarkets();

    // The GraphQL path still makes exactly one on-chain read: the batched maxDeposit probe
    // that marks cap-full vaults so the UI never invites an impossible deposit.
    expect(mocks.multicall).toHaveBeenCalledTimes(1);
    expect(result.vaults.every((vault) => vault.maxDepositUsdc === 50_000)).toBe(true);
    expect(result.source).toBe("live");
    expect(result.borrowMarkets.map((market) => market.symbol)).toEqual(["AAPL"]);
    expect(result.borrowMarkets.some((market) => market.symbol === "NFLX")).toBe(false);
    expect(result.borrowMarkets.some((market) => market.symbol === "CRCL")).toBe(false);
    expect(result.borrowMarkets.every((market) => market.liquidityUsd > 0.01)).toBe(true);
  });

  it("on-chain fallback omits zero-liquidity canonical markets", async () => {
    mockPositiveMulticall("0xce983b9ee6344e16ebbcc66812f23caafc63ae83fcc14fa29b66c7e69e9cecf6");
    const mod = await importFreshMorphoBase();
    const result = await mod.fetchMorphoBaseOnChainFallback();

    expect(result.source).toBe("live");
    expect(result.borrowMarkets.length).toBeGreaterThan(0);
    expect(result.borrowMarkets.some((market) => market.symbol === "SPACEX")).toBe(false);
    expect(result.borrowMarkets.every((market) => market.liquidityUsd > 0.01)).toBe(true);
    expect(result.borrowMarkets.some((market) => market.symbol === "NFLX")).toBe(false);
    expect(result.borrowMarkets.some((market) => market.symbol === "CRCL")).toBe(false);
  });
});
