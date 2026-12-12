import { describe, expect, it } from "vitest";
import { STATIC_CHAIN_ICONS } from "./static-chain-icons";

describe("static chain icons", () => {
  it("inlines all ten token and network icons as SVG data URIs", () => {
    const keys = ["usdc", "arc", "base", "arbitrum", "polygon", "avalanche", "optimism", "unichain", "monad", "solana"] as const;
    expect(Object.keys(STATIC_CHAIN_ICONS).sort()).toEqual([...keys].sort());
    for (const key of keys) {
      expect(STATIC_CHAIN_ICONS[key]).toMatch(/^data:image\/svg\+xml;base64,/);
      expect(STATIC_CHAIN_ICONS[key].length).toBeGreaterThan(100);
    }
  });
});
