import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../network-mode-client", () => ({
  readNetworkMode: () => "testnet",
  subscribeNetworkMode: () => () => {},
  setNetworkModeWriteReporter: () => {},
  setNetworkModeWorkerIntentProvider: () => {},
  networkModeServerHydrationFloorAt: () => 0,
  resetNetworkModeHydration: () => {},
  lastNetworkModeLocalWriteAt: () => 0,
  writeNetworkMode: () => "testnet",
}));

import { acceptApiDataFresh, resetApiCache } from "./use-api";

type Walletish = { wallet: { balance: string; balanceReadAt?: number } };
const freshnessOf = (data: Walletish) => data.wallet.balanceReadAt ?? null;

function wallet(balance: string, balanceReadAt?: number): Walletish {
  return { wallet: { balance, ...(balanceReadAt !== undefined ? { balanceReadAt } : {}) } };
}

describe("use-api freshness high-water guard", () => {
  beforeEach(() => resetApiCache());

  it("accepts a first versioned read, then rejects strictly older ones", () => {
    // The "101 -> 102 -> 101" regression in one sequence: the fresh deposit read lands first,
    // then the slow pre-deposit response arrives late and must be dropped, not applied.
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("102", 2_000))).toBe(true);
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("101", 1_000))).toBe(false);
  });

  it("accepts newer reads even when the balance decreases (sends must still apply)", () => {
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("102", 2_000))).toBe(true);
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("50", 3_000))).toBe(true);
  });

  it("accepts equal-freshness replays (same read fanned out to multiple subscribers)", () => {
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("102", 2_000))).toBe(true);
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("102", 2_000))).toBe(true);
  });

  it("always accepts unversioned data for backward compatibility during rolling deploys", () => {
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("102", 2_000))).toBe(true);
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("101"))).toBe(true);
  });

  it("accepts everything when no freshness extractor is given", () => {
    expect(acceptApiDataFresh("/api/wallet", undefined, wallet("102", 2_000))).toBe(true);
    expect(acceptApiDataFresh("/api/wallet", undefined, wallet("101", 1_000))).toBe(true);
  });

  it("keeps high-water marks isolated per path", () => {
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("102", 2_000))).toBe(true);
    expect(acceptApiDataFresh("/api/other", freshnessOf, wallet("101", 1_000))).toBe(true);
  });

  it("resets high-water marks with the cache (logout / account switch)", () => {
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("102", 2_000))).toBe(true);
    resetApiCache();
    expect(acceptApiDataFresh("/api/wallet", freshnessOf, wallet("101", 1_000))).toBe(true);
  });
});
