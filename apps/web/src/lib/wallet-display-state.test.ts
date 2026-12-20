import { describe, expect, it } from "vitest";
import {
  allowedMultichainIdsForMode,
  isTransientWalletFailure,
  portfolioHeroTotal,
  resolveChainBalanceDisplay,
  resolveWalletDisplay,
  resolveWalletLiveTotal,
  sanitizeMultichainForMode,
  walletAutoRetryDelay,
  WALLET_AUTO_RETRY_DELAYS_MS,
} from "./wallet-display-state";

describe("resolveWalletDisplay", () => {
  it("never emits $0.00 on failure: no live data and no snapshot means skeletons", () => {
    const decision = resolveWalletDisplay({ liveTotal: null, snapshotTotal: null, failed: true });
    expect(decision.kind).toBe("skeleton");
    expect(decision.totalUsdc).toBeNull();
  });

  it("shows the persisted last-known balance with the syncing pill when live data is absent", () => {
    const decision = resolveWalletDisplay({ liveTotal: null, snapshotTotal: 101.5, failed: true });
    expect(decision.kind).toBe("snapshot");
    expect(decision.totalUsdc).toBe(101.5);
    expect(decision.syncing).toBe(true);
  });

  it("shows the persisted balance while loading (not just on failure)", () => {
    const decision = resolveWalletDisplay({ liveTotal: null, snapshotTotal: 42, failed: false });
    expect(decision.kind).toBe("snapshot");
    expect(decision.totalUsdc).toBe(42);
  });

  it("a verified server zero is the ONLY zero that renders", () => {
    const decision = resolveWalletDisplay({ liveTotal: 0, snapshotTotal: 101.5, failed: false });
    expect(decision.kind).toBe("live");
    expect(decision.totalUsdc).toBe(0);
    expect(decision.syncing).toBe(false);
  });

  it("live data always wins over the snapshot", () => {
    const decision = resolveWalletDisplay({ liveTotal: 102, snapshotTotal: 101, failed: false });
    expect(decision.kind).toBe("live");
    expect(decision.totalUsdc).toBe(102);
  });
});

describe("resolveWalletLiveTotal", () => {
  it("never skeletons the hero when ready returns a null wallet", () => {
    const liveTotal = resolveWalletLiveTotal({
      remoteStatus: "ready",
      walletBalance: null,
      multiChainBalances: {},
    });
    const display = resolveWalletDisplay({ liveTotal, snapshotTotal: null, failed: false });

    expect(liveTotal).toBe(0);
    expect(display.kind).toBe("live");
    expect(display.totalUsdc).toBe(0);
  });

  it("settles hero and Arc row when Base and Arbitrum resolve but Arc is missing", () => {
    const multiChainBalances: Record<string, { usdc: number; gas: number }> = {
      base: { usdc: 2.5, gas: 0 },
      arbitrum: { usdc: 1.25, gas: 0 },
    };
    const liveTotal = resolveWalletLiveTotal({
      remoteStatus: "ready",
      walletBalance: null,
      multiChainBalances,
    });
    const hero = resolveWalletDisplay({ liveTotal, snapshotTotal: null, failed: false });
    const arcRow = resolveChainBalanceDisplay({
      remoteStatus: "ready",
      walletBalance: null,
      multiChainBalance: multiChainBalances.arc?.usdc,
      snapshotBalance: null,
    });

    expect(hero.kind).toBe("live");
    expect(hero.totalUsdc).toBe(3.75);
    expect(arcRow).toEqual({ kind: "value", usdc: 0 });
  });

  it("counts Arc from multichain only when the wallet balance itself is absent", () => {
    const multiChainBalances = {
      arc: { usdc: 4 },
      base: { usdc: 2 },
    };

    expect(
      resolveWalletLiveTotal({ remoteStatus: "ready", walletBalance: null, multiChainBalances }),
    ).toBe(6);
    expect(
      resolveWalletLiveTotal({ remoteStatus: "ready", walletBalance: 5, multiChainBalances }),
    ).toBe(7);
  });

  it("keeps the hero unsettled until the wallet request is ready", () => {
    for (const remoteStatus of ["loading", "failed"] as const) {
      expect(
        resolveWalletLiveTotal({
          remoteStatus,
          walletBalance: 5,
          multiChainBalances: { base: { usdc: 2 } },
        }),
      ).toBeNull();
    }
  });

  it("keeps the hero unsettled while the first multichain payload is in flight", () => {
    // Regression test for the low-total flash: once /api/wallet resolved, the hero used to
    // settle on an Arc-only sum before the first multichain event landed, dropping every
    // other chain from the total for a moment on every cold open.
    expect(
      resolveWalletLiveTotal({
        remoteStatus: "ready",
        walletBalance: 5,
        multiChainBalances: {},
        multiChainLoading: true,
      }),
    ).toBeNull();
    // Once settled - even with genuine all-zero chain reads - the total becomes final.
    expect(
      resolveWalletLiveTotal({
        remoteStatus: "ready",
        walletBalance: 5,
        multiChainBalances: { base: { usdc: 0 } },
        multiChainLoading: false,
      }),
    ).toBe(5);
  });
});

describe("resolveChainBalanceDisplay", () => {
  it("preserves the live resolution order before the persisted snapshot", () => {
    expect(
      resolveChainBalanceDisplay({
        remoteStatus: "ready",
        propBalance: 7,
        walletBalance: "8",
        multiChainBalance: 9,
        snapshotBalance: "10",
      }),
    ).toEqual({ kind: "value", usdc: 7 });
    expect(
      resolveChainBalanceDisplay({
        remoteStatus: "ready",
        walletBalance: "8",
        multiChainBalance: 9,
        snapshotBalance: "10",
      }),
    ).toEqual({ kind: "value", usdc: 8 });
    expect(
      resolveChainBalanceDisplay({
        remoteStatus: "ready",
        multiChainBalance: 9,
        snapshotBalance: "10",
      }),
    ).toEqual({ kind: "value", usdc: 9 });
    expect(
      resolveChainBalanceDisplay({
        remoteStatus: "ready",
        snapshotBalance: "10",
      }),
    ).toEqual({ kind: "value", usdc: 10 });
  });

  it("stays loading only while the request is still in flight with no value", () => {
    expect(resolveChainBalanceDisplay({ remoteStatus: "loading" })).toEqual({ kind: "loading" });
  });

  it("settles to zero after a failed request with no value", () => {
    expect(resolveChainBalanceDisplay({ remoteStatus: "failed" })).toEqual({ kind: "value", usdc: 0 });
  });
});

describe("walletAutoRetryDelay", () => {
  it("is bounded with exponential backoff (1.5s, 3s, 6s), then null forever", () => {
    expect(WALLET_AUTO_RETRY_DELAYS_MS).toEqual([1_500, 3_000, 6_000]);
    expect(walletAutoRetryDelay(0)).toBe(1_500);
    expect(walletAutoRetryDelay(1)).toBe(3_000);
    expect(walletAutoRetryDelay(2)).toBe(6_000);
    expect(walletAutoRetryDelay(3)).toBeNull();
    expect(walletAutoRetryDelay(5)).toBeNull();
  });
});

describe("isTransientWalletFailure", () => {
  it("retries network errors, timeouts, rate limits and gateway failures", () => {
    for (const status of [0, 408, 429, 502, 503, 504]) {
      expect(isTransientWalletFailure(status)).toBe(true);
    }
  });

  it("never silently retries auth, lock or client errors", () => {
    for (const status of [400, 401, 403, 404, 409, 423]) {
      expect(isTransientWalletFailure(status)).toBe(false);
    }
  });
});

describe("portfolioHeroTotal", () => {
  it("adds tokenized stocks and ETH on top of stablecoin rows on mainnet", () => {
    // The regression this pins: the compact extension hero showed $8.66 (USDC only) for a
    // wallet whose correct total was $17.93 because stocks and ETH were never added.
    expect(
      portfolioHeroTotal({ stablecoinTotal: 8.66, tokenizedStockTotal: 9.1, ethUsdValue: 0.17, mainnet: true }),
    ).toBeCloseTo(17.93, 2);
  });

  it("testnet stays pure USDC even when stock and ETH values are nonzero", () => {
    expect(
      portfolioHeroTotal({ stablecoinTotal: 42, tokenizedStockTotal: 9.1, ethUsdValue: 0.17, mainnet: false }),
    ).toBe(42);
  });

  it("zero stock and ETH positions leave the mainnet stablecoin total untouched", () => {
    expect(
      portfolioHeroTotal({ stablecoinTotal: 8.66, tokenizedStockTotal: 0, ethUsdValue: 0, mainnet: true }),
    ).toBe(8.66);
  });

  it("includes DeFi net worth (Earn + Collateral - Debt) on mainnet without double counting", () => {
    // User screenshot scenario: liquid META ($0.51) + ETH ($0.10) + Earn ($5.99) + GOOGL collateral ($7.89) - Debt ($3.00)
    expect(
      portfolioHeroTotal({
        stablecoinTotal: 0,
        tokenizedStockTotal: 0.51,
        ethUsdValue: 0.1,
        defiNetWorthUsd: 5.99 + (7.89 - 3.0),
        mainnet: true,
      }),
    ).toBeCloseTo(11.49, 2);

    // Moving $5.99 from liquid USDC into an Earn vault leaves total portfolio unchanged.
    const beforeDeposit = portfolioHeroTotal({ stablecoinTotal: 10, tokenizedStockTotal: 0, ethUsdValue: 0, defiNetWorthUsd: 0, mainnet: true });
    const afterDeposit = portfolioHeroTotal({ stablecoinTotal: 4.01, tokenizedStockTotal: 0, ethUsdValue: 0, defiNetWorthUsd: 5.99, mainnet: true });
    expect(afterDeposit).toBeCloseTo(beforeDeposit, 2);

    // Pledging $7.89 stock and borrowing $3.00 USDC leaves total portfolio unchanged.
    const beforeBorrow = portfolioHeroTotal({ stablecoinTotal: 0, tokenizedStockTotal: 7.89, ethUsdValue: 0, defiNetWorthUsd: 0, mainnet: true });
    const afterBorrow = portfolioHeroTotal({ stablecoinTotal: 3.0, tokenizedStockTotal: 0, ethUsdValue: 0, defiNetWorthUsd: 7.89 - 3.0, mainnet: true });
    expect(afterBorrow).toBeCloseTo(beforeBorrow, 2);
  });

  it("ignores defiNetWorthUsd on testnet and clamps negative totals to zero", () => {
    expect(
      portfolioHeroTotal({ stablecoinTotal: 42, tokenizedStockTotal: 0, ethUsdValue: 0, defiNetWorthUsd: 100, mainnet: false }),
    ).toBe(42);
    expect(
      portfolioHeroTotal({ stablecoinTotal: 1, tokenizedStockTotal: 0, ethUsdValue: 0, defiNetWorthUsd: -5, mainnet: true }),
    ).toBe(0);
  });
});

describe("sanitizeMultichainForMode and allowedChainIds guard", () => {
  it("restricts mainnet to base only and preserves all 9 testnet chains on testnet", () => {
    expect(Array.from(allowedMultichainIdsForMode("mainnet"))).toEqual(["base"]);
    const poisoned = {
      base: { usdc: 7.9, gas: 0.0001 },
      arc: { usdc: 100, gas: 0 },
      arbitrum: { usdc: 50, gas: 0 },
      solana: { usdc: 25, gas: 0 },
    };
    expect(sanitizeMultichainForMode("mainnet", poisoned)).toEqual({
      base: { usdc: 7.9, gas: 0.0001 },
    });
    expect(sanitizeMultichainForMode("testnet", { ...poisoned, rogue: { usdc: 999, gas: 0 } })).toEqual(poisoned);
  });

  it("excludes leaked testnet arc/arbitrum balances from the mainnet hero total", () => {
    const stablecoinTotal = resolveWalletLiveTotal({
      remoteStatus: "ready",
      walletBalance: 7.9,
      multiChainBalances: {
        base: { usdc: 7.9 },
        arc: { usdc: 100 },
        arbitrum: { usdc: 50 },
      },
      primaryChainId: "base",
      allowedChainIds: allowedMultichainIdsForMode("mainnet"),
    });
    expect(stablecoinTotal).toBe(7.9);
    const total = portfolioHeroTotal({
      stablecoinTotal: stablecoinTotal!,
      tokenizedStockTotal: 0,
      ethUsdValue: 0.13,
      defiNetWorthUsd: 2.48,
      mainnet: true,
    });
    expect(total).toBeCloseTo(10.51, 2);
  });
});
