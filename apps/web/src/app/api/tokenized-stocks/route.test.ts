import { beforeEach, describe, expect, it, vi } from "vitest";

const requireUserMock = vi.fn();
const resolveBaseAddressMock = vi.fn();
const readStockBalancesMock = vi.fn();
const coinbaseTokensMock = vi.fn();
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
  readBaseTokenizedStockBalances: (...args: unknown[]) => readStockBalancesMock(...args),
}));

vi.mock("@/lib/tokenized-stock-feed", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/tokenized-stock-feed")>();
  return {
    ...original,
    coinbaseTokenizedStocks: () => coinbaseTokensMock(),
  };
});

import { GET } from "./route";

const req = () => new Request("https://fazer.pro/api/tokenized-stocks");

describe("/api/tokenized-stocks route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue({ id: "user-1" });
    coinbaseTokensMock.mockResolvedValue([
      { symbol: "NVDAc", name: "NVIDIA Corporation", nav_price: 200, multiplier: 1 },
    ]);
    resolveBaseAddressMock.mockResolvedValue("0xabc0000000000000000000000000000000000001");
    readStockBalancesMock.mockResolvedValue({ NVDA: 2 });
  });

  it("excludes the unlaunched COIN seed and hydrates live prices plus balances", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      stocks: { symbol: string; price: number; balance: number; usdValue: number; live: boolean }[];
      totalUsdValue: number;
      asOf: string;
    };
    // 13 seeds minus COIN (contractAddress: null) = 12 live B20 rows.
    expect(body.stocks.length).toBe(12);
    expect(body.stocks.find((s) => s.symbol === "COIN")).toBeUndefined();
    const nvda = body.stocks.find((s) => s.symbol === "NVDA")!;
    expect(nvda.price).toBe(200);
    expect(nvda.balance).toBe(2);
    expect(nvda.usdValue).toBe(400);
    expect(nvda.live).toBe(true);
    expect(body.totalUsdValue).toBeCloseTo(400);
    expect(readStockBalancesMock).toHaveBeenCalledWith("0xabc0000000000000000000000000000000000001");
  });

  it("degrades to zero balances instead of failing when the portfolio read throws", async () => {
    readStockBalancesMock.mockRejectedValue(new Error("base rpc down"));
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      stocks: { symbol: string; balance: number; usdValue: number }[];
    };
    expect(body.stocks.length).toBe(12);
    for (const stock of body.stocks) {
      expect(stock.balance).toBe(0);
      expect(stock.usdValue).toBe(0);
    }
    expect(logWarnMock).toHaveBeenCalled();
  });

  it("serves zero balances when the user has no resolvable Base address", async () => {
    resolveBaseAddressMock.mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stocks: { balance: number }[] };
    expect(readStockBalancesMock).not.toHaveBeenCalled();
    for (const stock of body.stocks) expect(stock.balance).toBe(0);
  });

  it("rejects unauthenticated requests", async () => {
    requireUserMock.mockResolvedValue(
      Response.json({ error: { code: "UNAUTHORIZED", message: "Sign in" } }, { status: 401 }),
    );
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(readStockBalancesMock).not.toHaveBeenCalled();
  });
});
