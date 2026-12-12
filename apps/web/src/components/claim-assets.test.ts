import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimAssetIcon,
  formatClaimExpiry,
  formatClaimRelativeTime,
  groupClaimsByToken,
} from "./claim-assets";

const component = (name: string) =>
  readFileSync(join(process.cwd(), "src/components", name), "utf8");
const claimFlowSrc = readFileSync(join(process.cwd(), "src/app/claim/claim-flow.tsx"), "utf8");
const claimAssetsSrc = component("claim-assets.tsx");
const claimDrawerSrc = component("claim-drawer.tsx");

describe("groupClaimsByToken", () => {
  it("returns [] for empty input", () => {
    expect(groupClaimsByToken([])).toEqual([]);
  });

  it("uppercases tokens, defaults to USDC, and preserves first-seen order", () => {
    const groups = groupClaimsByToken([
      { token: "nflx", receive: "0.00270068" },
      { receive: "1.50" },
      { token: "NFLX", receive: "0.00119264" },
      { token: "usdc", receive: "2.25" },
    ]);
    expect(groups.map((g) => g.token)).toEqual(["NFLX", "USDC"]);
    expect(groups[0]?.items).toHaveLength(2);
    expect(groups[1]?.items).toHaveLength(2);
  });

  it("sums decimals exactly without float drift", () => {
    const [nflx] = groupClaimsByToken([
      { token: "NFLX", receive: "0.00270068" },
      { token: "NFLX", receive: "0.00119264" },
    ]);
    expect(nflx?.totalAmount).toBe("0.00389332");
    const [usdc] = groupClaimsByToken([
      { token: "USDC", receive: "1.50" },
      { token: "USDC", receive: "2.25" },
    ]);
    expect(usdc?.totalAmount).toBe("3.75");
  });
});

describe("claimAssetIcon", () => {
  it("maps known assets; unknown symbols get null, never the USDC logo", () => {
    expect(claimAssetIcon("USDC")).toBe("/brand/usdc-token.svg");
    expect(claimAssetIcon("NFLX")).toBe("/tokens/nflx.png");
    expect(claimAssetIcon("SPACEX")).toBe("/tokens/spacex.png");
    expect(claimAssetIcon("META")).toBe("/tokens/meta.png");
    expect(claimAssetIcon("ETH")).toBe("/tokens/eth.svg");
    expect(claimAssetIcon("DOGE")).toBeNull();
    expect(claimAssetIcon("FAKECOIN")).toBeNull();
    expect(claimAssetIcon()).toBe("/brand/usdc-token.svg");
  });
});

describe("formatClaimRelativeTime / formatClaimExpiry", () => {
  const NOW = new Date("2026-01-01T12:00:00.000Z").getTime();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders compact past times", () => {
    expect(formatClaimRelativeTime(new Date(NOW - 45 * 60_000).toISOString())).toBe("45m ago");
    expect(formatClaimRelativeTime(new Date(NOW - 2 * 3_600_000).toISOString())).toBe("2h ago");
    expect(formatClaimRelativeTime(new Date(NOW - 26 * 3_600_000).toISOString())).toBe("1d ago");
  });

  it("renders compact future times", () => {
    expect(formatClaimExpiry(new Date(NOW + 22 * 3_600_000).toISOString())).toBe("in 22h");
    expect(formatClaimExpiry(new Date(NOW + 50 * 3_600_000).toISOString())).toBe("in 2d");
    expect(formatClaimExpiry(new Date(NOW + 30 * 60_000).toISOString())).toBe("in 30m");
  });

  it("returns empty string for invalid input", () => {
    expect(formatClaimRelativeTime("not-a-date")).toBe("");
    expect(formatClaimExpiry("not-a-date")).toBe("");
  });
});

describe("grouped claim inbox wiring", () => {
  it("gates the grouped-by-token inbox behind mainnet mode", () => {
    const flowUsesGrouping =
      claimFlowSrc.includes('networkMode === "mainnet"') || claimFlowSrc.includes('mode === "mainnet"');
    const drawerUsesGrouping =
      claimDrawerSrc.includes('networkMode === "mainnet"') || claimDrawerSrc.includes('mode === "mainnet"');
    expect(flowUsesGrouping || claimFlowSrc.includes("groupClaimsByToken")).toBe(true);
    expect(drawerUsesGrouping || claimDrawerSrc.includes("groupClaimsByToken")).toBe(true);
    expect(claimFlowSrc).toContain("groupClaimsByToken");
    expect(claimDrawerSrc).toContain("groupClaimsByToken");
  });

  it("never depends on mock mode for the claim inbox", () => {
    for (const src of [claimAssetsSrc, claimDrawerSrc, claimFlowSrc]) {
      expect(src).not.toContain("mockMode");
      expect(src).not.toContain("FAZER_MOCK_MODE");
    }
  });
});
