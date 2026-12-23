import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  multicall: vi.fn(),
}));

vi.mock("@/lib/cdp", () => ({
  getBaseMainnetClient: () => ({ multicall: mocks.multicall }),
  isCdpConfigured: () => false,
}));

vi.mock("@/db/client", () => ({
  db: () => null,
}));

/**
 * Enabled-only Multicall3 batching: the catalog balance read must batch strictly the requested
 * (visible) asset set into as few RPC calls as possible - never one call per token, never the
 * full 529-entry catalog, and never the hidden assets the user chose not to see.
 */

const WALLET = "0x1111111111111111111111111111111111111111";
const PREFIX = "0xb200000000000000000000";

function asset(index: number, symbol?: string): { contractAddress: string; symbol: string; decimals: number } {
  const hex = index.toString(16).padStart(24, "0");
  return {
    contractAddress: `${PREFIX}${hex}`,
    symbol: symbol ?? `T${index}c`,
    decimals: 8,
  };
}

function mockBalances(unitsByIndex: bigint[]): void {
  mocks.multicall.mockImplementation(async ({ contracts }: { contracts: Array<{ functionName: string }> }) =>
    contracts.map((_, i) => ({ status: "success", result: unitsByIndex[i] ?? 0n })),
  );
}

async function importFresh() {
  vi.resetModules();
  return import("./base-balances");
}

describe("readBaseCatalogStockBalances", () => {
  beforeEach(() => {
    mocks.multicall.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("batches the enabled set into exactly ONE multicall - never per-token fan-out", async () => {
    const { readBaseCatalogStockBalances } = await importFresh();
    const assets = [asset(1, "TSLAc"), asset(2, "NVDAc"), asset(3, "IVVc")];
    mockBalances([500_000_000n, 125_000_000n, 212_000_000_000n]);
    const result = await readBaseCatalogStockBalances(WALLET as never, assets);
    expect(mocks.multicall).toHaveBeenCalledTimes(1);
    const call = mocks.multicall.mock.calls[0]?.[0];
    expect(call.multicallAddress).toBe("0xcA11bde05977b3631167028862bE2a173976CA11");
    // Strictly the requested contracts - nothing more, nothing less.
    expect(call.contracts).toHaveLength(3);
    expect(call.contracts.map((c: { address: string }) => c.address)).toEqual(assets.map((a) => a.contractAddress));
    // Raw balanceOf units converted once with the token's own decimals, keyed canonically.
    expect(result.TSLAc).toBeCloseTo(5);
    expect(result.NVDAc).toBeCloseTo(1.25);
    expect(result.IVVc).toBeCloseTo(2120);
  });

  it("never makes any RPC call when the enabled set is empty", async () => {
    const { readBaseCatalogStockBalances } = await importFresh();
    const result = await readBaseCatalogStockBalances(WALLET as never, []);
    expect(result).toEqual({});
    expect(mocks.multicall).not.toHaveBeenCalled();
  });

  it("chunks very large enabled sets into a few batched calls, never 1-per-token", async () => {
    const { readBaseCatalogStockBalances } = await importFresh();
    const assets = Array.from({ length: 250 }, (_, i) => asset(i + 1));
    mockBalances([]);
    await readBaseCatalogStockBalances(WALLET as never, assets);
    // 250 assets at chunk size 100: exactly 3 batched multicalls - not 250 individual reads.
    expect(mocks.multicall).toHaveBeenCalledTimes(3);
    const sizes = mocks.multicall.mock.calls.map((call) => call[0].contracts.length);
    expect(sizes).toEqual([100, 100, 50]);
  });

  it("a failed leg degrades only its own token to zero - never blanks the batch", async () => {
    const { readBaseCatalogStockBalances } = await importFresh();
    const assets = [asset(1, "TSLAc"), asset(2, "NVDAc")];
    mocks.multicall.mockImplementation(async () => [
      { status: "failure", result: undefined },
      { status: "success", result: 300_000_000n },
    ]);
    const result = await readBaseCatalogStockBalances(WALLET as never, assets);
    expect(result.TSLAc).toBe(0);
    expect(result.NVDAc).toBeCloseTo(3);
  });

  it("serves the cached answer inside the TTL instead of re-hitting the node", async () => {
    const { readBaseCatalogStockBalances } = await importFresh();
    const assets = [asset(1, "TSLAc")];
    mockBalances([100_000_000n]);
    const first = await readBaseCatalogStockBalances(WALLET as never, assets);
    const second = await readBaseCatalogStockBalances(WALLET as never, assets);
    expect(first).toEqual(second);
    expect(mocks.multicall).toHaveBeenCalledTimes(1);
  });

  it("different enabled sets never serve each other cached answers", async () => {
    const { readBaseCatalogStockBalances } = await importFresh();
    mockBalances([100_000_000n]);
    await readBaseCatalogStockBalances(WALLET as never, [asset(1, "TSLAc")]);
    await readBaseCatalogStockBalances(WALLET as never, [asset(2, "NVDAc")]);
    expect(mocks.multicall).toHaveBeenCalledTimes(2);
  });

  it("preserves previous cached token balance on partial failure and retries next read immediately", async () => {
    const { readBaseCatalogStockBalances } = await importFresh();
    const assets = [asset(1, "TSLAc"), asset(2, "NVDAc")];
    mockBalances([500_000_000n, 300_000_000n]);
    const initial = await readBaseCatalogStockBalances(WALLET as never, assets);
    expect(initial.TSLAc).toBeCloseTo(5);

    // Expire TTL, then fail only TSLAc leg.
    const realNow = Date.now;
    Date.now = () => realNow() + 20_000;
    try {
      mocks.multicall.mockImplementationOnce(async () => [
        { status: "failure", result: undefined },
        { status: "success", result: 400_000_000n },
      ]);
      const degraded = await readBaseCatalogStockBalances(WALLET as never, assets);
      expect(degraded.TSLAc).toBeCloseTo(5);
      expect(degraded.NVDAc).toBeCloseTo(4);

      // Next read must retry immediately (partial failure was not pinned for full TTL).
      mocks.multicall.mockImplementationOnce(async () => [
        { status: "success", result: 600_000_000n },
        { status: "success", result: 400_000_000n },
      ]);
      const recovered = await readBaseCatalogStockBalances(WALLET as never, assets);
      expect(recovered.TSLAc).toBeCloseTo(6);
      expect(mocks.multicall).toHaveBeenCalledTimes(3);
    } finally {
      Date.now = realNow;
    }
  });

  it("throws instead of caching all zeros when every catalog leg fails", async () => {
    const { readBaseCatalogStockBalances } = await importFresh();
    const assets = [asset(1, "TSLAc"), asset(2, "NVDAc")];
    mocks.multicall.mockImplementationOnce(async () => [
      { status: "failure", result: undefined },
      { status: "failure", result: undefined },
    ]);
    await expect(readBaseCatalogStockBalances(WALLET as never, assets)).rejects.toThrow(
      /no successful legs/i,
    );
  });
});

describe("detectBaseTokenHoldings", () => {
  it("returns only contracts with a positive raw balance", async () => {
    const { detectBaseTokenHoldings } = await importFresh();
    const assets = [asset(1, "TSLAc"), asset(2, "NVDAc"), asset(3, "IVVc")];
    mockBalances([500_000_000n, 0n, 100_000_000n]);
    const hits = await detectBaseTokenHoldings(WALLET as never, assets);
    expect(hits.map((a) => a.symbol)).toEqual(["TSLAc", "IVVc"]);
    // Still batched - one multicall even for a discovery scan.
    expect(mocks.multicall).toHaveBeenCalledTimes(1);
  });
});

it("wallet summaries batch just USDC and ETH and never fill the full portfolio cache", async () => {
  const { readBasePortfolioBalances } = await importFresh();
  mocks.multicall.mockClear();
  mockBalances([1250000n, 500000000000000000n]);
  const read = () => readBasePortfolioBalances(WALLET, { walletOnly: true });
  const [summary] = await Promise.all([read(), read()]);
  expect(summary).toMatchObject({ usdc: "1.25", eth: "0.5", stocks: {} });
  expect(mocks.multicall).toHaveBeenCalledTimes(1);
  expect(mocks.multicall.mock.calls[0][0].contracts).toHaveLength(2);
  await readBasePortfolioBalances(WALLET);
  expect(mocks.multicall.mock.calls[1][0].contracts.length).toBeGreaterThan(2);
});

it("wallet invalidation detaches old batches while fresh SSE subscribers share one read", async () => {
  const { readBasePortfolioBalances, invalidateBaseBalanceCache } = await importFresh();
  const stale = Promise.withResolvers<unknown[]>();
  mocks.multicall.mockClear().mockReturnValueOnce(stale.promise);
  mockBalances([9000000n, 0n]);
  const read = (fresh = false) => readBasePortfolioBalances(WALLET, { walletOnly: true, fresh });
  const old = read();
  invalidateBaseBalanceCache(WALLET);
  const [next] = await Promise.all([read(true), read(true)]);
  expect(next.usdc).toBe("9");
  stale.resolve([{ status: "success", result: 1000000n }, { status: "success", result: 0n }]);
  await old;
  expect((await read()).usdc).toBe("9");
  expect(mocks.multicall).toHaveBeenCalledTimes(2);
});
