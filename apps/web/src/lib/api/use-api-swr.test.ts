import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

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

import { mountCacheDisposition } from "./use-api";

const SRC = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

describe("mountCacheDisposition (cached-read-on-navigation regression)", () => {
  const now = 100_000;

  it("serves fresh cache inside the TTL without any fetch", () => {
    expect(mountCacheDisposition(now - 5_000, 30_000, true, now)).toBe("fresh");
    expect(mountCacheDisposition(now - 5_000, 30_000, false, now)).toBe("fresh");
  });

  it("serves stale cache instantly under stale-while-revalidate instead of dropping to loading", () => {
    // Regression pin for the tab/view-switch regression: a panel or in-app remount whose cache
    // is past the 30s TTL must render the last good read immediately (refreshing in the
    // background), never the empty loading state behind the "Syncing balance..." indicator.
    expect(mountCacheDisposition(now - 31_000, 30_000, true, now)).toBe("stale-serve");
    expect(mountCacheDisposition(now - 3_600_000, 30_000, true, now)).toBe("stale-serve");
  });

  it("keeps the loading path for past-TTL mounts without the opt-in", () => {
    expect(mountCacheDisposition(now - 31_000, 30_000, false, now)).toBe("miss");
  });

  it("never serves when there is no cache hit or the path carries no TTL", () => {
    expect(mountCacheDisposition(undefined, 30_000, true, now)).toBe("miss");
    expect(mountCacheDisposition(now - 1_000, 0, true, now)).toBe("miss");
  });

  it("treats exact-TTL boundary as stale, not fresh", () => {
    expect(mountCacheDisposition(now - 30_000, 30_000, true, now)).toBe("stale-serve");
  });

  it("wires the wallet read into stale-while-revalidate so remounts render cached state", () => {
    const src = read("lib/use-live-wallet.ts");
    const walletUseApi = src.slice(src.indexOf('useApi("/api/wallet"'));
    expect(walletUseApi).toContain("staleWhileRevalidate: true");
  });

  it("keeps the wallet TTL session-scoped so navigation remounts rely on webhook/SSE and manual refresh", () => {
    const src = read("lib/use-live-wallet.ts");
    const walletUseApi = src.slice(src.indexOf('useApi("/api/wallet"'));
    expect(walletUseApi).toContain("ttlMs: Infinity");
  });
});
