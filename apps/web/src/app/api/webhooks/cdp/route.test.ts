import { createHmac } from "node:crypto";
import { getTableName } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const emitWalletBalanceEventMock = vi.fn().mockResolvedValue(undefined);
const notifyUserEmailMock = vi.fn();
const notifySafeMock = vi.fn().mockResolvedValue(undefined);
const syncBaseUsdcWatermarkSilentMock = vi.fn().mockResolvedValue(undefined);

const { coveredTables, STOCK_CONTRACT } = vi.hoisted(() => ({
  coveredTables: new Set<string>(),
  STOCK_CONTRACT: "0x3333333333333333333333333333333333333333",
}));

vi.mock("next/server", () => ({ connection: async () => {} }));

const { warm, lookup } = vi.hoisted(() => ({
  warm: vi.fn(async () => true),
  lookup: vi.fn(async () => [{ userId: "user-1" }]),
}));
vi.mock("@/db/client", () => ({
  ensureDbWarm: warm,
  db: () => ({
    select: () => ({
      from: (table: Parameters<typeof getTableName>[0]) => ({
        where: () => ({
          limit: async () => {
            const name = getTableName(table);
            if (name === "wallets") return lookup();
            return coveredTables.has(name) ? [{ id: "existing-row" }] : [];
          },
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/wallet-events", () => ({
  emitWalletBalanceEvent: (...args: unknown[]) => emitWalletBalanceEventMock(...args),
}));

vi.mock("@/lib/notifications", () => ({
  notifySafe: (...args: unknown[]) => notifySafeMock(...args),
}));

vi.mock("@/lib/incoming-deposit", () => ({
  syncBaseUsdcWatermarkSilent: (...args: unknown[]) => syncBaseUsdcWatermarkSilentMock(...args),
}));

vi.mock("@/lib/tokenized-stock-catalog-server", () => ({
  getTokenizedStockCatalogSync: () => [{ contractAddress: STOCK_CONTRACT, bareTicker: "NVDA", decimals: 8 }],
}));

vi.mock("@/lib/tokenized-stock-registry", () => ({
  registryEntryByContract: (contract: string) =>
    contract.toLowerCase() === STOCK_CONTRACT.toLowerCase() ? { bareTicker: "NVDA", decimals: 8 } : null,
}));

vi.mock("@/lib/transactional-emails", () => ({
  notifyUserEmail: (...args: unknown[]) => notifyUserEmailMock(...args),
  renderIncomingDepositEmail: () => ({}),
}));

vi.mock("@/lib/log", () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST } from "./route";

const SECRET = "cdp-route-test-secret";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const body = JSON.stringify({
  contract_address: USDC,
  parameters: { from: "0x1111111111111111111111111111111111111111", to: "0x2222222222222222222222222222222222222222", value: "1000000" },
  transaction_hash: "0x" + "ab".repeat(32),
  log_index: 0,
});

const v0Header = (text: string, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v0=${createHmac("sha256", SECRET).update(`${t}.${text}`).digest("hex")}`;

const request = (text: string, signature?: string) =>
  new Request("https://fazer.pro/api/webhooks/cdp", {
    method: "POST",
    headers: { "content-type": "application/json", ...(signature ? { "x-webhook-signature": signature } : {}) },
    body: text,
  });

describe("/api/webhooks/cdp POST", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    coveredTables.clear();
    vi.stubEnv("CDP_WEBHOOK_SECRET", SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("accepts a properly signed v0 delivery, notifies immediately, and advances watermark", async () => {
    const res = await POST(request(body, v0Header(body)));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, matched: 1 });
    expect(emitWalletBalanceEventMock).toHaveBeenCalledWith("user-1");
    expect(notifySafeMock).toHaveBeenCalledTimes(1);
    expect(notifySafeMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "user-1",
        networkMode: "mainnet",
        type: "payment",
        title: "Deposit Received",
        body: "+1 USDC received on Base",
        dedupeKey: `cdp-deposit:0x${"ab".repeat(32)}:0:user-1`,
        metadata: expect.objectContaining({
          assetSymbol: "USDC",
          chain: "Base",
          amountUsdc: "1",
          txHash: "0x" + "ab".repeat(32),
        }),
      }),
    );
    expect(syncBaseUsdcWatermarkSilentMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "user-1",
        walletAddress: "0x2222222222222222222222222222222222222222",
        expectedDeltaUnits: 1000000n,
      }),
    );
  });

  it("skips duplicate deposit notification for an already-covered internal transfer", async () => {
    coveredTables.add("payments");
    const internalBody = JSON.stringify({
      contract_address: USDC,
      parameters: { from: "0x1111111111111111111111111111111111111111", to: "0x2222222222222222222222222222222222222222", value: "2500000" },
      transaction_hash: "0x" + "cd".repeat(32),
      log_index: 1,
    });
    const res = await POST(request(internalBody, v0Header(internalBody)));
    expect(res.status).toBe(200);
    expect(emitWalletBalanceEventMock).toHaveBeenCalledWith("user-1");
    expect(notifySafeMock).not.toHaveBeenCalled();
    expect(syncBaseUsdcWatermarkSilentMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "user-1",
        expectedDeltaUnits: 2500000n,
      }),
    );
  });

  it("notifies for tokenized stock deposits without moving the USDC watermark", async () => {
    const stockBody = JSON.stringify({
      contract_address: STOCK_CONTRACT,
      parameters: { from: "0x1111111111111111111111111111111111111111", to: "0x2222222222222222222222222222222222222222", value: "150000000" },
      transaction_hash: "0x" + "ef".repeat(32),
      log_index: 2,
    });
    const res = await POST(request(stockBody, v0Header(stockBody)));
    expect(res.status).toBe(200);
    expect(notifySafeMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "user-1",
        networkMode: "mainnet",
        type: "payment",
        title: "NVDA Received",
        body: "+1.5 NVDA received on Base",
        dedupeKey: `cdp-deposit:0x${"ef".repeat(32)}:2:user-1`,
        metadata: expect.objectContaining({
          assetSymbol: "NVDA",
          chain: "Base",
          txHash: "0x" + "ef".repeat(32),
        }),
      }),
    );
    expect(syncBaseUsdcWatermarkSilentMock).not.toHaveBeenCalled();
  });

  it("rejects unsigned requests without consuming the stream or warming storage", async () => {
    const unsigned = request(body);
    expect((await POST(unsigned)).status).toBe(401);
    expect(unsigned.bodyUsed).toBe(false);
    expect(warm).not.toHaveBeenCalled();
  });

  it("allows retry after a failed wallet lookup and acknowledges subsequent replays", async () => {
    const text = body.replace("ab".repeat(32), "77".repeat(32));
    const signature = v0Header(text);
    lookup.mockRejectedValueOnce(new Error("temporary lookup failure"));
    expect((await POST(request(text, signature))).status).toBe(503);
    expect(notifySafeMock).not.toHaveBeenCalled();
    expect((await POST(request(text, signature))).status).toBe(200);
    expect(await (await POST(request(text, signature))).json()).toMatchObject({ replay: true });
    expect(notifySafeMock).toHaveBeenCalledTimes(1);
    expect(warm).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed signed batches before storage access", async () => {
    const text = JSON.stringify({ events: [null] });
    expect((await POST(request(text, v0Header(text)))).status).toBe(400);
    expect(warm).not.toHaveBeenCalled();
  });

  it("rejects an unsigned or forged delivery with 401", async () => {
    expect((await POST(request(body))).status).toBe(401);
    expect((await POST(request(body, "t=1,v0=deadbeef"))).status).toBe(401);
    expect((await POST(request(body + "tampered", v0Header(body)))).status).toBe(401);
    expect(warm).not.toHaveBeenCalled();
    expect(emitWalletBalanceEventMock).not.toHaveBeenCalled();
    expect(notifySafeMock).not.toHaveBeenCalled();
  });
});
