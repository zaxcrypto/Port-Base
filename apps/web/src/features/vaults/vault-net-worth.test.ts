import { describe, expect, it } from "vitest";
import { vaultNetTotals } from "./vault-net-worth";
import type { BorrowMarket, UserBorrowPosition, UserVaultPosition } from "./types";

const market = (over: Partial<BorrowMarket> = {}): BorrowMarket => ({
  id: "0x" + "a".repeat(64),
  symbol: "GOOGL",
  name: "Alphabet Inc.",
  icon: "/tokens/googl.png",
  network: "Base",
  priceUsd: 300,
  lltv: 0.77,
  borrowApy: 5.1,
  utilization: 0.6,
  liquidityUsd: 1_000_000,
  live: true,
  ...over,
});

const borrow = (over: Partial<UserBorrowPosition> = {}): UserBorrowPosition => ({
  id: "0x" + "a".repeat(64) + ":GOOGL",
  marketId: "0x" + "a".repeat(64),
  collateralSymbol: "GOOGL",
  collateralName: "Alphabet Inc.",
  collateralIcon: "/tokens/googl.png",
  collateralShares: 1,
  borrowedUsdc: 0.1,
  borrowApy: 5.1,
  lltv: 0.77,
  network: "Base",
  openedAt: "2026-01-01T00:00:00Z",
  ...over,
});

const earn = (over: Partial<UserVaultPosition> = {}): UserVaultPosition => ({
  vaultId: "v1",
  vaultName: "Steakhouse USDC",
  network: "Base",
  depositedUsdc: 100,
  currentValueUsdc: 101.5,
  shares: 99,
  unrealizedProfitUsdc: 1.5,
  depositDate: "2026-01-01",
  apy: 4.2,
  ...over,
});

describe("vaultNetTotals", () => {
  it("empty account: all zeros, badge 0, no -0", () => {
    const t = vaultNetTotals([], [], []);
    expect(t).toMatchObject({
      totalDeposited: 0,
      totalPositionValue: 0,
      totalEarnings: 0,
      totalCollateralUsd: 0,
      totalBorrowedUsd: 0,
      netWorthUsd: 0,
      activePositionsCount: 0,
      unpricedCollateral: [],
    });
    expect(Object.is(t.netWorthUsd, -0)).toBe(false);
  });

  it("borrow-only account: badge 1, collateral/debt USD, net worth = collateral - debt", () => {
    const t = vaultNetTotals([], [borrow({ collateralShares: 0.5, borrowedUsdc: 45 })], [market({ priceUsd: 300 })]);
    expect(t.activePositionsCount).toBe(1);
    expect(t.totalCollateralUsd).toBe(150);
    expect(t.totalBorrowedUsd).toBe(45);
    expect(t.netWorthUsd).toBe(105);
    expect(t.totalPositionValue).toBe(0);
  });

  it("mixed earn + borrow: net worth = earn + collateral - debt; badge counts both", () => {
    const t = vaultNetTotals([earn()], [borrow({ collateralShares: 2, borrowedUsdc: 100 })], [market({ priceUsd: 300 })]);
    expect(t.activePositionsCount).toBe(2);
    expect(t.totalPositionValue).toBe(101.5);
    expect(t.totalEarnings).toBe(1.5);
    expect(t.totalCollateralUsd).toBe(600);
    expect(t.totalBorrowedUsd).toBe(100);
    expect(t.netWorthUsd).toBeCloseTo(601.5, 2);
  });

  it("missing price: collateral excluded and flagged, never NaN", () => {
    const t = vaultNetTotals([], [borrow({ collateralShares: 2, borrowedUsdc: 50 })], [market({ id: "other", symbol: "NVDA" })]);
    expect(t.totalCollateralUsd).toBe(0);
    expect(t.unpricedCollateral).toEqual(["GOOGL"]);
    expect(t.netWorthUsd).toBe(-50);
    expect(Number.isNaN(t.netWorthUsd)).toBe(false);
  });

  it("matches price by collateral symbol when the market id differs", () => {
    const t = vaultNetTotals([], [borrow({ marketId: "0x" + "b".repeat(64), collateralShares: 1 })], [market({ priceUsd: 300 })]);
    expect(t.totalCollateralUsd).toBe(300);
    expect(t.unpricedCollateral).toEqual([]);
  });

  it("zero-price market counts as unpriced rather than silently zero-valued", () => {
    const t = vaultNetTotals([], [borrow({ collateralShares: 1 })], [market({ priceUsd: 0 })]);
    expect(t.totalCollateralUsd).toBe(0);
    expect(t.unpricedCollateral).toEqual(["GOOGL"]);
  });

  it("fully repaid position (collateral back, no debt) does not count", () => {
    const t = vaultNetTotals([], [borrow({ collateralShares: 0, borrowedUsdc: 0 })], [market()]);
    expect(t.activePositionsCount).toBe(0);
    expect(t.netWorthUsd).toBe(0);
  });

  it("collateral-only position (debt repaid, withdraw pending) still counts via collateral", () => {
    const t = vaultNetTotals([], [borrow({ collateralShares: 1, borrowedUsdc: 0 })], [market({ priceUsd: 300 })]);
    expect(t.activePositionsCount).toBe(1);
    expect(t.totalCollateralUsd).toBe(300);
  });

  it("8-decimal collateral amounts keep precision", () => {
    const t = vaultNetTotals([], [borrow({ collateralShares: 0.12345678, borrowedUsdc: 0.000001 })], [market({ priceUsd: 300 })]);
    expect(t.activePositionsCount).toBe(1);
    expect(t.totalCollateralUsd).toBe(37.04);
    expect(t.totalBorrowedUsd).toBe(0);
  });

  it("non-finite or negative inputs are clamped to zero", () => {
    const t = vaultNetTotals(
      [earn({ currentValueUsdc: NaN, depositedUsdc: -5 })],
      [borrow({ collateralShares: Infinity, borrowedUsdc: -1 })],
      [market()],
    );
    expect(t.totalPositionValue).toBe(0);
    expect(t.totalDeposited).toBe(0);
    expect(t.totalBorrowedUsd).toBe(0);
    expect(t.netWorthUsd).toBe(0);
    expect(Number.isNaN(t.netWorthUsd)).toBe(false);
  });

  it("rounding never emits negative zero", () => {
    const t = vaultNetTotals([], [borrow({ collateralShares: 0.001, borrowedUsdc: 0.3 })], [market({ priceUsd: 300 })]);
    expect(Object.is(t.netWorthUsd, -0)).toBe(false);
    expect(t.netWorthUsd).toBe(0);
  });
});
