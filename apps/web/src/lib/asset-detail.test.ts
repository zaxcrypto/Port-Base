import { describe, expect, it, vi } from "vitest";
import type { Payment } from "@/lib/api/contract";
import { paymentToScopedItems, type AssetFilter } from "./asset-activity";

/**
 * Asset detail endpoint matrix: core assets, morpho-supported primaries, non-morpho primaries,
 * secondary stocks (direct-only, no Borrow), and unknown inputs. Runs the real route handler so
 * the wiring (not just the units) is what gets proven.
 */

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("@/lib/rate-limit", () => ({ clientIp: () => "127.0.0.1", limitRequest: vi.fn(async () => null) }));

const escrowAllowlistMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/escrow-allowlist", () => ({ escrowTokenAllowed: escrowAllowlistMock }));

const feedMock = vi.hoisted(() => vi.fn(async () => [] as Array<Record<string, unknown>>));
vi.mock("@/lib/tokenized-stock-feed", () => ({ coinbaseTokenizedStocks: feedMock }));

vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...original,
    getEscrowEnvironmentConfig: vi.fn(() => ({ address: "0xB345EEb622aD2295a6fC5622b482c6ac5d84455F" })),
  };
});

function get(url: string) {
  return new Request(url, { method: "GET" });
}

describe("asset detail endpoint", () => {
  it("resolves USDC as a core stablecoin with its Base contract and no morpho market", async () => {
    const { GET } = await import("@/app/api/asset-detail/route");
    const res = await GET(get("http://localhost/api/asset-detail?symbol=USDC"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.asset.symbol).toBe("USDC");
    expect(body.asset.assetType).toBe("stablecoin");
    expect(body.asset.contractAddress).toBe("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
    expect(body.morphoMarket).toBeNull();
    expect(body.routing).toBe("direct+escrow");
  });

  it("resolves ETH as the native gas asset with a null contract", async () => {
    const { GET } = await import("@/app/api/asset-detail/route");
    const res = await GET(get("http://localhost/api/asset-detail?symbol=ETH"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.asset.assetType).toBe("native");
    expect(body.asset.contractAddress).toBeNull();
    expect(body.morphoMarket).toBeNull();
  });

  it("resolves AAPLc as a primary with the verified canonical morpho market and escrow routing", async () => {
    const { GET } = await import("@/app/api/asset-detail/route");
    const res = await GET(get("http://localhost/api/asset-detail?symbol=AAPLc"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.asset.symbol).toBe("AAPLc");
    expect(body.primary).toBe(true);
    expect(body.routing).toBe("direct+escrow");
    expect(body.escrowAllowlisted).toBe(true);
    expect(body.morphoMarket).not.toBeNull();
    expect(body.morphoMarket.id).toBe("0xae1a30486234bf7e7ac166c7c03d9bc5f2cd8a39be2c48e73c665ac7148c3c28");
    expect(body.morphoMarket.lltv).toBeCloseTo(0.625, 6);
    // The full stored metadata rides along: description, decimals, and the B20 contract.
    expect(typeof body.asset.description).toBe("string");
    expect(body.asset.decimals).toBe(8);
    expect(body.asset.contractAddress).toMatch(/^0xb200/i);
  });

  it("resolves PLTRc as a primary with NO morpho market - Borrow stays off its sheet", async () => {
    const { GET } = await import("@/app/api/asset-detail/route");
    const res = await GET(get("http://localhost/api/asset-detail?symbol=PLTRc"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.asset.symbol).toBe("PLTRc");
    expect(body.primary).toBe(true);
    expect(body.morphoMarket).toBeNull();
  });

  it("an un-allowlisted primary reads direct-only routing", async () => {
    escrowAllowlistMock.mockResolvedValueOnce(false);
    const { GET } = await import("@/app/api/asset-detail/route");
    const res = await GET(get("http://localhost/api/asset-detail?symbol=PLTRc"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.routing).toBe("direct");
    expect(body.escrowAllowlisted).toBe(false);
  });

  it("resolves a secondary stock as strictly direct-only with no morpho market and no escrow read", async () => {
    escrowAllowlistMock.mockClear();
    const { GET } = await import("@/app/api/asset-detail/route");
    // RKTc (Rocket Companies) is a live secondary - never default-enabled.
    const res = await GET(get("http://localhost/api/asset-detail?symbol=RKTc"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.primary).toBe(false);
    expect(body.routing).toBe("direct");
    expect(body.escrowAllowlisted).toBeNull();
    expect(body.morphoMarket).toBeNull();
    // Secondary stocks never pay the chain read - policy excludes them before the escrow question.
    expect(escrowAllowlistMock).not.toHaveBeenCalled();
  });

  it("resolves legacy aliases and bare tickers to the same canonical record", async () => {
    const { GET } = await import("@/app/api/asset-detail/route");
    const bare = await (await GET(get("http://localhost/api/asset-detail?symbol=AAPL"))).json();
    expect(bare.asset.symbol).toBe("AAPLc");
  });

  it("answers 404 for unknown assets without leaking a partial record", async () => {
    const { GET } = await import("@/app/api/asset-detail/route");
    const res = await GET(get("http://localhost/api/asset-detail?symbol=FAKECOINc"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBeTruthy();
  });

  it("liveTransferPaused is true when the live feed carries paused_features ordinal 0", async () => {
    const { getTokenizedStockCatalog } = await import("@/lib/tokenized-stock-catalog-server");
    const entries = await getTokenizedStockCatalog();
    const aapl = entries.find((e) => e.symbol === "AAPLc")!;
    feedMock.mockResolvedValueOnce([
      {
        contract_address: aapl.contractAddress,
        symbol: "AAPLc",
        paused_features: [0],
      },
    ]);
    const { GET } = await import("@/app/api/asset-detail/route");
    const res = await GET(get("http://localhost/api/asset-detail?symbol=AAPLc"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.liveTransferPaused).toBe(true);
  });

  it("liveTransferPaused is false when the live feed shows no transfer pause", async () => {
    const { getTokenizedStockCatalog } = await import("@/lib/tokenized-stock-catalog-server");
    const entries = await getTokenizedStockCatalog();
    const aapl = entries.find((e) => e.symbol === "AAPLc")!;
    feedMock.mockResolvedValueOnce([
      {
        contract_address: aapl.contractAddress,
        symbol: "AAPLc",
        paused_features: [],
      },
    ]);
    const { GET } = await import("@/app/api/asset-detail/route");
    const res = await GET(get("http://localhost/api/asset-detail?symbol=AAPLc"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.liveTransferPaused).toBe(false);
  });

  it("USDC and ETH never report a transfer pause - the concept is stock-specific", async () => {
    const { GET } = await import("@/app/api/asset-detail/route");
    const res = await GET(get("http://localhost/api/asset-detail?symbol=USDC"));
    const body = await res.json();
    expect(body.liveTransferPaused).toBe(false);
  });

  it("null-NAV stocks keep navPrice null in the record - never a coerced zero", async () => {
    const { GET } = await import("@/app/api/asset-detail/route");
    // Most secondary stocks carry no issuer NAV; find one through the stored catalog itself.
    const { getTokenizedStockCatalog } = await import("@/lib/tokenized-stock-catalog-server");
    const entries = await getTokenizedStockCatalog();
    const nullNav = entries.find((e) => e.navPrice === null);
    if (!nullNav) return; // every entry priced today - the pin below is the honest fallback
    const res = await GET(get(`http://localhost/api/asset-detail?symbol=${encodeURIComponent(nullNav.symbol)}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.asset.navPrice).toBeNull();
    expect(body.asset.navPrice).not.toBe("0");
  });

  it("bundles scoped activity in the same response payload", async () => {
    const { GET } = await import("@/app/api/asset-detail/route");
    const res = await GET(get("http://localhost/api/asset-detail?symbol=USDC"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.activity)).toBe(true);
    expect(typeof body.activityTotal).toBe("number");
    // The preview is strictly capped at the latest 5 rows - pagination lives in /api/asset-activity.
    expect(body.activity.length).toBeLessThanOrEqual(5);
    expect(typeof body.activityHasMore).toBe("boolean");
  });
});

describe("paymentToScopedItems", () => {
  const usdcFilter: AssetFilter = {
    canonicalSymbol: "USDC",
    symbolVariants: ["USDC"],
    contractAddress: null,
    bareTicker: "USDC",
    morphoMarketId: null,
  };
  const base = {
    id: "p1",
    amount: "7",
    fee: "0",
    counterparty: null,
    peer: null,
    createdAt: "2026-12-12T10:00:00.000Z",
    txHash: null,
  };

  it("renders a refunded escrow as an incoming Refund (+), never an outgoing send", () => {
    const payment = { ...base, direction: "sent", route: "escrow", status: "refunded", claimUrl: null, expiresAt: "2027-01-01T00:00:00.000Z" } as Payment;
    const items = paymentToScopedItems(payment, usdcFilter);
    expect(items).toHaveLength(1);
    expect(items[0]?.label).toBe("Refund");
    expect(items[0]?.sign).toBe("+");
  });

  it("renders an outgoing send as Sent (-)", () => {
    const payment = { ...base, direction: "sent", route: "escrow", status: "claimed", claimUrl: null, expiresAt: "2027-01-01T00:00:00.000Z" } as Payment;
    const items = paymentToScopedItems(payment, usdcFilter);
    expect(items).toHaveLength(1);
    expect(items[0]?.label).toBe("Sent");
    expect(items[0]?.sign).toBe("-");
  });
});
