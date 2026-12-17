import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildCatalogEntry, B20_CONTRACT_PREFIX, type RawFeedToken } from "@/lib/tokenized-stock-catalog";

const requireUserMock = vi.fn();
const resolveBaseAddressMock = vi.fn();
const readStockBalancesMock = vi.fn();
const coinbaseTokensMock = vi.fn();
const catalogMock = vi.fn();
const marketPriceMock = vi.fn();
const logWarnMock = vi.fn();

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {}),
}));

vi.mock("@/db/client", () => ({
  db: () => ({}),
  ensureDbWarm: vi.fn(async () => {}),
}));

vi.mock("@/lib/api/mocks", () => ({
  mockMode: () => false,
}));

vi.mock("@/lib/app-lock", () => ({
  requireAppLockReadAccess: vi.fn(async () => null),
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: vi.fn(async () => null),
}));

vi.mock("@/lib/session", () => ({
  requireUser: () => requireUserMock(),
}));

vi.mock("@/lib/log", () => ({
  log: {
    error: vi.fn(),
    warn: (...args: unknown[]) => logWarnMock(...args),
    info: vi.fn(),
  },
}));

vi.mock("@/lib/base-balances", () => ({
  resolveUserBaseAddress: (...args: unknown[]) => resolveBaseAddressMock(...args),
  readBaseCatalogStockBalances: (...args: unknown[]) => readStockBalancesMock(...args),
}));

vi.mock("@/lib/tokenized-stock-feed", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/tokenized-stock-feed")>();
  return {
    ...original,
    coinbaseTokenizedStocks: () => coinbaseTokensMock(),
    tokenizedStockMarketPriceUsd: (...args: unknown[]) => marketPriceMock(...args),
  };
});

vi.mock("@/lib/tokenized-stock-catalog-server", () => ({
  getTokenizedStockCatalog: () => catalogMock(),
  transferPausedEntry: vi.fn(async () => null),
}));

import { GET } from "./route";

const NVDA_CONTRACT = `${B20_CONTRACT_PREFIX}78ee7ce2fE4908108C`;
const TSLA_CONTRACT = `${B20_CONTRACT_PREFIX}1e800a7f5189430cD0`;
const ZERO_CONTRACT = `${B20_CONTRACT_PREFIX}00000000000000000099`;

function rawToken(overrides: Partial<RawFeedToken>): RawFeedToken {
  return {
    contract_address: NVDA_CONTRACT,
    symbol: "NVDAc",
    name: "NVIDIA Corporation",
    decimals: 8,
    total_supply: 5000,
    multiplier: 1,
    nav_price: 200,
    ...overrides,
  };
}

function testCatalog() {
  return [
    buildCatalogEntry(rawToken({}))!,
    buildCatalogEntry(rawToken({ symbol: "TSLAc", name: "Tesla Inc.", contract_address: TSLA_CONTRACT, nav_price: 426.56 }))!,
    buildCatalogEntry(rawToken({ symbol: "ZZZc", name: "Zero Supply Co", contract_address: ZERO_CONTRACT, total_supply: 0, nav_price: undefined }))!,
  ];
}

const req = () => new Request("https://fazer.pro/api/tokenized-stocks");

describe("/api/tokenized-stocks route (catalog-driven)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue({ id: "user-1" });
    catalogMock.mockResolvedValue(testCatalog());
    coinbaseTokensMock.mockResolvedValue([
      { symbol: "NVDAc", contract_address: NVDA_CONTRACT, name: "NVIDIA Corporation", nav_price: 200, multiplier: 1 },
    ]);
    resolveBaseAddressMock.mockResolvedValue("0xabc0000000000000000000000000000000000001");
    readStockBalancesMock.mockResolvedValue({ NVDAc: 2 });
    marketPriceMock.mockResolvedValue(null);
  });

  it("hydrates the catalog canonically with multicall balances keyed by canonical symbol", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      stocks: { symbol: string; bareSymbol: string; price: number; balance: number; usdValue: number; live: boolean }[];
      totalUsdValue: number;
      asOf: string;
    };
    expect(body.stocks.length).toBe(3);
    const nvda = body.stocks.find((s) => s.symbol === "NVDAc")!;
    expect(nvda.bareSymbol).toBe("NVDA");
    expect(nvda.price).toBe(200);
    expect(nvda.balance).toBe(2);
    expect(nvda.usdValue).toBe(400);
    expect(nvda.live).toBe(true);
    expect(body.totalUsdValue).toBeCloseTo(400);
    // Enabled-only batching: the multicall receives exactly the visible catalog contract set
    // with canonical symbols and per-token decimals - never the seed-only subset.
    expect(readStockBalancesMock).toHaveBeenCalledWith(
      "0xabc0000000000000000000000000000000000001",
      expect.arrayContaining([
        expect.objectContaining({ contractAddress: NVDA_CONTRACT, symbol: "NVDAc", decimals: 8 }),
      ]),
    );
    const batched = readStockBalancesMock.mock.calls[0]?.[1] as { symbol: string }[];
    expect(batched.map((a) => a.symbol).sort()).toEqual(["NVDAc", "TSLAc", "ZZZc"]);
  });

  it("marks zero-supply rows without pricing them through the market fallback", async () => {
    const res = await GET(req());
    const body = (await res.json()) as {
      stocks: { symbol: string; zeroSupply: boolean; totalSupply: number }[];
    };
    const zero = body.stocks.find((s) => s.symbol === "ZZZc")!;
    expect(zero.zeroSupply).toBe(true);
    expect(zero.totalSupply).toBe(0);
  });

  it("never joins feed rows by symbol: an impostor feed row cannot inject pricing", async () => {
    // Feed row carries the right SYMBOL but a foreign contract - it must not hydrate NVDAc.
    coinbaseTokensMock.mockResolvedValue([
      { symbol: "NVDAc", contract_address: "0xdead000000000000000000000000000000000000", nav_price: 99999 },
    ]);
    const res = await GET(req());
    const body = (await res.json()) as {
      stocks: { symbol: string; price: number; live: boolean; navPrice: number | null }[];
    };
    const nvda = body.stocks.find((s) => s.symbol === "NVDAc")!;
    expect(nvda.live).toBe(false);
    // Falls back to the catalog nav (200), never the impostor 99999.
    expect(nvda.price).toBe(200);
  });

  it("the visibility filter normalizes legacy and bare inputs to canonical symbols", async () => {
    const res = await GET(new Request("https://fazer.pro/api/tokenized-stocks?symbols=NVDA,tslAc"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stocks: { symbol: string }[] };
    expect(body.stocks.map((s) => s.symbol).sort()).toEqual(["NVDAc", "TSLAc"]);
  });

  it("a present-but-empty symbols param skips every external read", async () => {
    const res = await GET(new Request("https://fazer.pro/api/tokenized-stocks?symbols="));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stocks: unknown[]; totalUsdValue: number };
    expect(body.stocks).toEqual([]);
    expect(body.totalUsdValue).toBe(0);
    expect(readStockBalancesMock).not.toHaveBeenCalled();
  });

  it("degrades to zero balances instead of failing when the portfolio read throws", async () => {
    readStockBalancesMock.mockRejectedValue(new Error("base rpc down"));
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      stocks: { symbol: string; balance: number; usdValue: number }[];
    };
    expect(body.stocks.length).toBe(3);
    for (const stock of body.stocks) {
      expect(stock.balance).toBe(0);
      expect(stock.usdValue).toBe(0);
    }
  });
});
