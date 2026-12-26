import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, parseAbi, type Hex } from "viem";

/**
 * Phase 3 pins: catalog-driven Morpho integration scoped strictly to the 8 verified canonical
 * stock-collateral markets. Covers strict scoping, unsupported-stock rejections, liquidity caps,
 * issuer pause enforcement, raw-unit precision and null-NAV honesty.
 */

const sendCallsMock = vi.fn<(p: { userId: string; calls: Array<{ to: string; data: Hex }> }) => Promise<{ txHash: Hex }>>(
  async () => ({ txHash: `0x${"ab".repeat(32)}` as Hex }),
);
const authorizeMock = vi.fn();
const multicallMock = vi.fn();
const readContractMock = vi.fn();
const feedMock = vi.hoisted(() => ({ tokens: vi.fn(async () => [] as unknown[]) }));

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("@/db/client", () => ({ db: () => ({
  insert: () => ({ values: () => ({ onConflictDoNothing: () => ({ returning: async () => [{ id: "gate" }] }) }) }),
  update: () => ({ set: () => ({ where: async () => {} }) }),
}), ensureDbWarm: vi.fn(async () => {}) }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(async () => ({ id: "user-1" })) }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/app-lock", () => ({ requireAppLockReadAccess: vi.fn(async () => null) }));
vi.mock("@/lib/api/mocks", () => ({ mockMode: () => false }));
vi.mock("@/lib/auth", () => ({ authEnv: () => ({ BETTER_AUTH_URL: "https://fazer.pro" }) }));
vi.mock("@/lib/step-up", () => ({ stepUpRp: () => "fazer.pro" }));
vi.mock("@/lib/mfa", () => ({ verifyTwoFactorStepUp: vi.fn(async () => ({ ok: true, verified: false })) }));
vi.mock("@/lib/morpho-base", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/morpho-base")>();
  return { ...actual, isListedBaseUsdcVault: vi.fn(async () => "listed") };
});
vi.mock("@/lib/approval-password", () => ({ getActiveOutboundCooldown: vi.fn(async () => null) }));
vi.mock("@/lib/outbound-spend", () => ({
  authorizeAndReserveSpend: authorizeMock,
  releaseReservedSpend: vi.fn(async () => {}),
  spendFailureResponse: () => Response.json({ error: { code: "APPROVAL_REQUIRED", message: "x" } }, { status: 403 }),
}));
vi.mock("@/lib/cdp", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/cdp")>();
  return {
    ...actual,
    isCdpConfigured: () => true,
    getOrCreateCdpSmartAccount: async () => ({ smartAccountAddress: `0x${"22".repeat(20)}` }),
    sendCdpSponsoredCalls: sendCallsMock,
    getBaseMainnetClient: () => ({ multicall: multicallMock, readContract: readContractMock }),
  };
});
vi.mock("@/lib/gas-preflight", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/gas-preflight")>();
  return {
    ...actual,
    computeLiveGasPreflight: async () => ({ route: "USER_NATIVE_ETH", canExecute: true }),
    isPaymasterSponsorshipLive: async () => false,
  };
});
vi.mock("@/lib/notifications", () => ({ notifySafe: vi.fn(async () => {}) }));
vi.mock("@/lib/wallet-events", () => ({ emitWalletBalanceEvent: vi.fn() }));
vi.mock("@/lib/vault-state-cache", () => ({ invalidateVaultStateCache: vi.fn() }));
vi.mock("@/lib/tokenized-stock-feed", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/tokenized-stock-feed")>();
  return { ...actual, coinbaseTokenizedStocks: () => feedMock.tokens() };
});

const NVDA_MARKET_ID = "0xb4b42dd66cef25614b94510a910d54b2c148e7621d22b4271566724beda63d13";
const GOOGL_MARKET_ID = "0xa3913d896b7e9c0e0a84f1be27d376cf2065616101cb7c44674af8a154e684cc";
const NVDA_COLLATERAL = "0xb20000000000000000000078ee7ce2fE4908108C";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const REAL_PARAMS = [
  BASE_USDC,
  NVDA_COLLATERAL,
  "0x4F698C04d01d9CebCDd9494c189aBdD6C5453f84",
  "0x46415998764C29aB2a25CbeA6254146D50D22687",
  625000000000000000n,
] as const;
// The duplicate non-canonical GOOGLc dust market flagged in the Phase 1 audit.
const DUPLICATE_GOOGL_DUST_MARKET = "0x0cc78b1f766a3e0d7e5e5c2f7c9e8a8c8f8e8d8c8b8a89786766554433221100ff";

const morphoWriteAbi = parseAbi([
  "function supplyCollateral((address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) marketParams, uint256 assets, address onBehalf, bytes data)",
  "function borrow((address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) marketParams, uint256 assets, uint256 shares, address receiver, address onBehalf)",
  "function repay((address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) marketParams, uint256 assets, uint256 shares, address onBehalf, bytes data)",
  "function withdrawCollateral((address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) marketParams, uint256 assets, address receiver, address onBehalf)",
]);

function borrowBody(marketId: string, symbol = "NVDA", over: Record<string, unknown> = {}) {
  return {
    action: "borrow",
    market: {
      id: marketId,
      symbol,
      name: `${symbol} Inc`,
      icon: "",
      network: "Base",
      priceUsd: 150,
      lltv: 0.625,
      borrowApy: 0.08,
      utilization: 0.5,
      liquidityUsd: 1_000_000,
      live: true,
    },
    collateralShares: 1,
    borrowUsdc: 5,
    ...over,
  };
}

function post(body: Record<string, unknown>) {
  return new Request("http://localhost/api/vaults/action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function curatedMarketMulticall(liquidityUnits = 1_000_000_000_000n) {
  return [
    [...REAL_PARAMS],
    [liquidityUnits, 0n, 0n, 0n, 0n, 0n],
  ];
}

describe("Phase 3 strict market scoping", () => {
  it("the GraphQL market query filters strictly to canonical collateral contracts, never the seed list or full catalog", () => {
    const src = readFileSync(resolve(__dirname, "./morpho-base.ts"), "utf8");
    expect(src).not.toContain("TOKENIZED_STOCK_SEEDS");
    expect(src).not.toContain("hydrateTokenizedStock");
    expect(src).not.toContain("tokenizedStockMarketPrices(");
    expect(src).toContain("CANONICAL_COLLATERAL_SYMBOLS");
    // Exactly the 8 verified canonical markets, keyed by catalog canonical tickers.
    const symbols = /CANONICAL_COLLATERAL_SYMBOLS = \[([^\]]+)\]/.exec(src)?.[1] ?? "";
    expect(symbols).toContain('"SPCXc"');
    expect(symbols).toContain('"GOOGLc"');
    expect((symbols.match(/c"/g) ?? []).length).toBe(8);
    // Live matching is by exact curated market id, never by symbol or liquidity ranking.
    expect(src).toContain("canonical.marketId.toLowerCase()");
  });

  it("canonical market table carries exactly the 8 Phase 1 verified ids with their audited LLTVs", async () => {
    const { canonicalTokenizedMarket } = await import("@/lib/morpho-base");
    expect(canonicalTokenizedMarket(GOOGL_MARKET_ID)?.symbol).toBe("GOOGLc");
    expect(canonicalTokenizedMarket(NVDA_MARKET_ID)?.lltv).toBe("625000000000000000");
    expect(canonicalTokenizedMarket(GOOGL_MARKET_ID)?.lltv).toBe("770000000000000000");
    // The duplicate non-canonical GOOGLc dust market and random ids never resolve.
    expect(canonicalTokenizedMarket(DUPLICATE_GOOGL_DUST_MARKET)).toBeNull();
    expect(canonicalTokenizedMarket(`0x${"00".repeat(32)}`)).toBeNull();
  });

  it("unsupported primaries and secondaries have no canonical market at all", async () => {
    // NFLXc/PLTRc/SNDKc (unsupported primaries) and RKTc (secondary) simply have no curated id:
    // there is no market id a client could even present for them.
    const src = readFileSync(resolve(__dirname, "./morpho-base.ts"), "utf8");
    for (const banned of ['"NFLXc"', '"PLTRc"', '"SNDKc"', '"RKTc"', '"AMDc"', '"CRCLc"', '"MCDc"']) {
      expect(src.includes(`symbol: ${banned}`)).toBe(false);
    }
  });
});

describe("Phase 3 borrow validation hardening", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    feedMock.tokens.mockResolvedValue([]);
    authorizeMock.mockResolvedValue({ ok: true, reserved: true, dayUtc: "2026-01-01" });
    multicallMock.mockResolvedValue(curatedMarketMulticall());
    readContractMock.mockImplementation(async ({ functionName }: { functionName: string }) => {
      if (functionName === "balanceOf") return 200_000_000n;
      if (functionName === "allowance") return 2n ** 200n;
      throw new Error(`unexpected readContract ${functionName}`);
    });
  });

  it("rejects a curated market id presented with the wrong collateral symbol", async () => {
    // The NVDA market id with PLTR as the claimed collateral: resolution succeeds but the
    // canonical comparison fails closed before any chain or spend work.
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post(borrowBody(NVDA_MARKET_ID, "PLTR")));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("MARKET_NOT_ALLOWED");
    expect(multicallMock).not.toHaveBeenCalled();
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("rejects a secondary stock symbol even when paired with a curated market id", async () => {
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post(borrowBody(NVDA_MARKET_ID, "RKT")));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("MARKET_NOT_ALLOWED");
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("rejects a borrow exceeding live market liquidity before any transaction work", async () => {
    // Market holds exactly 10 USDC of free liquidity; the borrow asks for 50.
    multicallMock.mockResolvedValue(curatedMarketMulticall(10_000_000n));
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post(borrowBody(NVDA_MARKET_ID, "NVDA", { borrowUsdc: 50 })));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("NO_ROUTE");
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("blocks collateral supply when the issuer has paused transfers", async () => {
    feedMock.tokens.mockResolvedValue([
      { symbol: "NVDAc", contract_address: NVDA_COLLATERAL, paused_features: [0] },
    ]);
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post(borrowBody(NVDA_MARKET_ID)));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("TRANSFER_PAUSED");
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("blocks a full repay's collateral withdrawal when the issuer has paused transfers", async () => {
    feedMock.tokens.mockResolvedValue([
      { symbol: "NVDAc", contract_address: NVDA_COLLATERAL, paused_features: [0] },
    ]);
    readContractMock.mockImplementation(async ({ functionName }: { functionName: string }) => {
      if (functionName === "position") return [0n, 500_000n, 100_000_000n];
      if (functionName === "balanceOf") return 200_000_000n;
      if (functionName === "allowance") return 2n ** 200n;
      if (functionName === "market") return [0n, 0n, 500_000_000n, 500_000n, 0n, 0n];
      throw new Error(`unexpected readContract ${functionName}`);
    });
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post({ action: "repay", positionId: `${NVDA_MARKET_ID}:NVDA`, isFull: true }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("TRANSFER_PAUSED");
    expect(sendCallsMock).not.toHaveBeenCalled();
  });

  it("keeps partial repays available even while collateral transfers are paused", async () => {
    feedMock.tokens.mockResolvedValue([
      { symbol: "NVDAc", contract_address: NVDA_COLLATERAL, paused_features: [0] },
    ]);
    readContractMock.mockImplementation(async ({ functionName }: { functionName: string }) => {
      if (functionName === "position") return [0n, 500_000n, 100_000_000n];
      if (functionName === "balanceOf") return 200_000_000_000n;
      if (functionName === "allowance") return 2n ** 200n;
      throw new Error(`unexpected readContract ${functionName}`);
    });
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post({ action: "repay", positionId: `${NVDA_MARKET_ID}:NVDA`, repayUsdc: 5 }));
    expect(res.status).toBe(200);
    // The batch carries the repay leg only - never a paused withdrawCollateral transfer.
    const calls = sendCallsMock.mock.calls.at(-1)?.[0]?.calls as Array<{ to: string; data: Hex }>;
    const kinds = calls.map((call) => decodeFunctionData({ abi: morphoWriteAbi, data: call.data }).functionName);
    expect(kinds).toContain("repay");
    expect(kinds).not.toContain("withdrawCollateral");
  });

  it("preserves raw 8-decimal collateral units with zero rounding drift", async () => {
    const { POST } = await import("@/app/api/vaults/action/route");
    const res = await POST(post(borrowBody(NVDA_MARKET_ID, "NVDA", { collateralShares: 1.23456789 })));
    expect(res.status).toBe(200);
    const calls = sendCallsMock.mock.calls.at(-1)?.[0]?.calls as Array<{ to: string; data: Hex }>;
    const supply = decodeFunctionData({ abi: morphoWriteAbi, data: calls[0].data });
    expect(supply.functionName).toBe("supplyCollateral");
    // 1.23456789 shares at 8 decimals is exactly 123,456,789 base units - integer-exact.
    expect(supply.args[1]).toBe(123_456_789n);
    const borrow = decodeFunctionData({ abi: morphoWriteAbi, data: calls[1].data });
    expect(borrow.args[1]).toBe(5_000_000n);
  });
});

describe("Phase 3 null-NAV honesty", () => {
  it("borrow markets expose null priceUsd when neither feed nor snapshot carries a NAV", () => {
    // Structural verification: the pricing ladder in morpho-base never fabricates a zero -
    // feedNav ?? snapshot navPrice ?? null is the only price path.
    const src = readFileSync(resolve(__dirname, "./morpho-base.ts"), "utf8");
    expect(src).toContain("feedNav ?? entry.navPrice ?? null");
    // The price path itself never coerces: no zero fallback anywhere in the pricing ladder.
    const ladder = src.slice(src.indexOf("const apiToken"), src.indexOf("const priceUsd"));
    expect(ladder).not.toContain("?? 0");
    expect(ladder).not.toContain("|| 0");
  });

  it("net-worth math tracks unpriced collateral instead of valuing it at zero", async () => {
    const { vaultNetTotals } = await import("@/features/vaults/vault-net-worth");
    const totals = vaultNetTotals(
      [],
      [{
        id: "m:NVDA",
        marketId: NVDA_MARKET_ID,
        collateralSymbol: "NVDA",
        collateralName: "NVIDIA",
        collateralIcon: "",
        collateralShares: 2,
        borrowedUsdc: 50,
        borrowApy: 5,
        lltv: 0.625,
        network: "Base",
        openedAt: new Date().toISOString(),
      }],
      [{
        id: NVDA_MARKET_ID,
        symbol: "NVDA",
        name: "NVIDIA",
        icon: "",
        network: "Base",
        priceUsd: null,
        lltv: 0.625,
        borrowApy: 5,
        utilization: 0.5,
        liquidityUsd: 100,
        live: true,
      }],
    );
    // The collateral is excluded from net worth (never a zero valuation) and explicitly reported.
    expect(totals.totalCollateralUsd).toBe(0);
    expect(totals.unpricedCollateral).toContain("NVDA");
    // Debt is exact regardless of pricing.
    expect(totals.totalBorrowedUsd).toBe(50);
  });
});
