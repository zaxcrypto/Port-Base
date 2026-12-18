import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Phase 3 chained E2E lifecycle in mock mode: USDC -> Swap into a verified canonical-primary
 * stock -> Supply collateral + Borrow USDC -> Portfolio state reflects the position -> Repay ->
 * Collateral withdrawn -> Activity/History records every leg. Runs the real API route handlers
 * end-to-end so the wiring (not just the units) is what gets proven.
 */

process.env.CLAIM_LINK_SECRET = process.env.CLAIM_LINK_SECRET ?? "phase3-e2e-test-secret-0123456789abcdef";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("@/db/client", () => ({ db: () => ({}), ensureDbWarm: vi.fn(async () => {}) }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn(async () => ({ id: "user-e2e" })) }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: vi.fn(async () => null) }));
vi.mock("@/lib/app-lock", () => ({ requireAppLockReadAccess: vi.fn(async () => null) }));
vi.mock("@/lib/api/mocks", () => ({ mockMode: () => true }));

const AAPL_MARKET_ID = "0xae1a30486234bf7e7ac166c7c03d9bc5f2cd8a39be2c48e73c665ac7148c3c28";

function post(url: string, body: Record<string, unknown>) {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-fazer-network-mode": "mainnet" },
    body: JSON.stringify(body),
  });
}

describe("Phase 3 chained lifecycle: Swap -> Morpho borrow -> Portfolio -> Repay -> History", () => {
  beforeEach(async () => {
    vi.resetModules();
  });

  it("runs the full collateralized borrow lifecycle with consistent ledger math at every leg", async () => {
    const { signSwapQuotePayload } = await import("@/lib/swap-quote-token");
    const { resetMockVaultState, getMockVaultState } = await import("@/mocks/vaults");
    resetMockVaultState();

    // ---- Leg 1: USDC -> AAPL through the real swap execute route (mock mode).
    const quoteToken = signSwapQuotePayload({
      v: 1,
      userId: "user-e2e",
      jti: "e2e-swap-jti-1",
      sellToken: "USDC",
      buyToken: "AAPL",
      sellAmount: "5",
      buyAmount: "0.014",
      slippageBps: 50,
      exp: Date.now() + 60_000,
    });
    const { POST: swapExecute } = await import("@/app/api/swap/execute/route");
    const swapRes = await swapExecute(post("http://localhost/api/swap/execute", { quoteToken }));
    expect(swapRes.status).toBe(200);
    const swapBody = await swapRes.json();
    expect(swapBody.sellToken).toBe("USDC");
    expect(swapBody.buyToken).toBe("AAPL");

    // Ledger after the swap: the seeded 0.25 AAPL grew by the bought 0.014, USDC dropped by 5.
    const midState = getMockVaultState();
    expect(midState.stockBalances.AAPL).toBeCloseTo(0.25 + 0.014, 6);
    expect(midState.walletUsdcBalance).toBeCloseTo(25 - 5, 6);

    // ---- Leg 2: supply AAPL collateral + borrow USDC through the vault action route.
    const borrowMarket = {
      id: AAPL_MARKET_ID,
      symbol: "AAPL",
      name: "Apple Inc.",
      icon: "/tokens/aapl.png",
      network: "Base",
      priceUsd: 350,
      lltv: 0.625,
      borrowApy: 3,
      utilization: 0.4,
      liquidityUsd: 4_000,
      live: true,
    };
    const { POST: vaultAction } = await import("@/app/api/vaults/action/route");
    const borrowRes = await vaultAction(post("http://localhost/api/vaults/action", {
      action: "borrow",
      market: borrowMarket,
      collateralShares: 0.2,
      borrowUsdc: 10,
    }));
    expect(borrowRes.status).toBe(200);
    const borrowBody = await borrowRes.json();
    expect(borrowBody.ok).toBe(true);

    // ---- Leg 3: portfolio state reflects collateral locked, debt open, balances consistent.
    const afterBorrow = getMockVaultState();
    expect(afterBorrow.borrowPositions.length).toBe(1);
    const position = afterBorrow.borrowPositions[0]!;
    expect(position.collateralSymbol).toBe("AAPL");
    expect(position.collateralShares).toBeCloseTo(0.2, 6);
    expect(position.borrowedUsdc).toBeCloseTo(10, 6);
    expect(position.lltv).toBeCloseTo(0.625, 6);
    // Collateral left the wallet; the borrowed USDC arrived.
    expect(afterBorrow.stockBalances.AAPL).toBeCloseTo(0.25 + 0.014 - 0.2, 6);
    expect(afterBorrow.walletUsdcBalance).toBeCloseTo(25 - 5 + 10, 6);

    // Health factor math against the live price: (0.2 * 350 * 0.625) / 10 = 4.375 - deeply safe.
    const hf = (position.collateralShares * 350 * position.lltv) / position.borrowedUsdc;
    expect(hf).toBeCloseTo(4.375, 3);

    // ---- Leg 4: full repay unwinds everything - debt cleared, collateral returned.
    const repayRes = await vaultAction(post("http://localhost/api/vaults/action", {
      action: "repay",
      positionId: position.id,
      isFull: true,
    }));
    expect(repayRes.status).toBe(200);
    const finalState = getMockVaultState();
    expect(finalState.borrowPositions.length).toBe(0);
    expect(finalState.stockBalances.AAPL).toBeCloseTo(0.25 + 0.014, 6);
    expect(finalState.walletUsdcBalance).toBeCloseTo(25 - 5, 6);

    // ---- Leg 5: history records the borrow and repay legs with canonical tickers and assets.
    const types = finalState.transactions.map((tx) => tx.type);
    expect(types).toContain("borrow");
    expect(types).toContain("repay");
    const borrowTx = finalState.transactions.find((tx) => tx.type === "borrow")!;
    const repayTx = finalState.transactions.find((tx) => tx.type === "repay")!;
    expect(borrowTx.vaultName).toBe("AAPL Collateral");
    expect(borrowTx.asset).toBe("USDC");
    expect(borrowTx.amount).toBeCloseTo(10, 6);
    expect(repayTx.amount).toBeCloseTo(10, 6);
    expect(borrowTx.status).toBe("completed");
    expect(borrowTx.txHash).toMatch(/^0x[0-9a-f]{64}$/);
  }, 45_000);

  it("mock borrow enforces the LLTV ceiling using the catalog-backed price path", async () => {
    const { resetMockVaultState } = await import("@/mocks/vaults");
    resetMockVaultState();
    const { POST: vaultAction } = await import("@/app/api/vaults/action/route");
    // 0.2 AAPL at $350 and 62.5% LLTV caps at $43.75 - a $44 borrow must be refused.
    const res = await vaultAction(post("http://localhost/api/vaults/action", {
      action: "borrow",
      market: {
        id: AAPL_MARKET_ID,
        symbol: "AAPL",
        name: "Apple Inc.",
        icon: "/tokens/aapl.png",
        network: "Base",
        priceUsd: 350,
        lltv: 0.625,
        borrowApy: 3,
        utilization: 0.4,
        liquidityUsd: 4_000,
        live: true,
      },
      collateralShares: 0.2,
      borrowUsdc: 44,
    }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(JSON.stringify(body)).toContain("LLTV");
  });

  it("a null-NAV market cannot open a mock borrow instead of pricing collateral at zero", async () => {
    const { resetMockVaultState } = await import("@/mocks/vaults");
    resetMockVaultState();
    const { POST: vaultAction } = await import("@/app/api/vaults/action/route");
    const res = await vaultAction(post("http://localhost/api/vaults/action", {
      action: "borrow",
      market: {
        id: AAPL_MARKET_ID,
        symbol: "AAPL",
        name: "Apple Inc.",
        icon: "/tokens/aapl.png",
        network: "Base",
        priceUsd: null,
        lltv: 0.625,
        borrowApy: 3,
        utilization: 0.4,
        liquidityUsd: 4_000,
        live: true,
      },
      collateralShares: 0.1,
      borrowUsdc: 5,
    }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(JSON.stringify(body)).toContain("no live issuer price");
  });
});
