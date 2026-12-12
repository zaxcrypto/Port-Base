import type { BorrowMarket, UserBorrowPosition, UserVaultPosition } from "./types";

export interface VaultNetTotals {
  totalDeposited: number;
  totalPositionValue: number;
  totalEarnings: number;
  totalCollateralUsd: number;
  totalBorrowedUsd: number;
  /** Net Worth = Earn Deposits + Pledged Collateral - Borrowed Debt. */
  netWorthUsd: number;
  /** Positions badge: active earn positions plus borrow positions with debt or collateral. */
  activePositionsCount: number;
  /** Collateral symbols excluded from the USD totals because no market price was available. */
  unpricedCollateral: string[];
}

/** Money display must never produce NaN or negative zero: non-finite/non-positive input is 0. */
function money(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function vaultNetTotals(
  positions: UserVaultPosition[],
  borrowPositions: UserBorrowPosition[],
  borrowMarkets: BorrowMarket[],
): VaultNetTotals {
  const activeEarn = positions.filter((p) => money(p.currentValueUsdc) > 0);
  const activeBorrows = borrowPositions.filter(
    (p) => money(p.borrowedUsdc) > 0 || money(p.collateralShares) > 0,
  );

  const priceBySymbol = new Map(borrowMarkets.map((m) => [m.symbol, m.priceUsd]));
  const priceById = new Map(borrowMarkets.map((m) => [m.id, m.priceUsd]));

  let totalCollateralUsd = 0;
  const unpricedCollateral: string[] = [];
  for (const pos of activeBorrows) {
    const shares = money(pos.collateralShares);
    const price = money(priceById.get(pos.marketId) ?? priceBySymbol.get(pos.collateralSymbol));
    if (shares > 0 && price <= 0) {
      if (!unpricedCollateral.includes(pos.collateralSymbol)) unpricedCollateral.push(pos.collateralSymbol);
      continue;
    }
    totalCollateralUsd += shares * price;
  }

  const totalDeposited = activeEarn.reduce((sum, p) => sum + money(p.depositedUsdc), 0);
  const totalPositionValue = activeEarn.reduce((sum, p) => sum + money(p.currentValueUsdc), 0);
  const totalBorrowedUsd = activeBorrows.reduce((sum, p) => sum + money(p.borrowedUsdc), 0);

  return {
    totalDeposited: round2(totalDeposited),
    totalPositionValue: round2(totalPositionValue),
    totalEarnings: round2(totalPositionValue - totalDeposited),
    totalCollateralUsd: round2(totalCollateralUsd),
    totalBorrowedUsd: round2(totalBorrowedUsd),
    netWorthUsd: round2(totalPositionValue + totalCollateralUsd - totalBorrowedUsd),
    activePositionsCount: activeEarn.length + activeBorrows.length,
    unpricedCollateral,
  };
}
