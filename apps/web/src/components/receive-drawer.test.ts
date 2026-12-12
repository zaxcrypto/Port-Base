import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Minimal Receive UI across ReceiveDrawer and /receive page", () => {
  const webRoot = resolve(__dirname, "..");
  const drawerSrc = readFileSync(resolve(webRoot, "components/receive-drawer.tsx"), "utf8");
  const pageSrc = readFileSync(resolve(webRoot, "app/receive/page.tsx"), "utf8");

  for (const [label, src] of [
    ["ReceiveDrawer", drawerSrc],
    ["ReceivePage", pageSrc],
  ] as const) {
    it(`${label} removes redundant Receive repetition and uses a single clean header and Wallet Address label`, () => {
      expect(src).toContain("Receive USDC");
      expect(src).toContain("Wallet Address");
      expect(src).not.toContain("Receive on EVM");
      expect(src).not.toContain("Receive on Solana");
      expect(src).not.toContain("EVM receiving address");
      expect(src).not.toContain("Solana receiving address");
      // Receive USDC only appears once as a visible heading/title
      expect(src.match(/>[\s\n]*Receive USDC[\s\n]*</g)?.length ?? 0).toBeLessThanOrEqual(1);
    });

    it(`${label} renders a clean USDC icon without an overlaid Arc sub-badge`, () => {
      expect(src).toContain("<UsdcCoin");
      expect(src).not.toContain("ArcNetworkIcon");
    });

    it(`${label} replaces the cramped Supported EVM row with a breathable EVM Networks pill`, () => {
      expect(src).toContain("EVM Networks");
      expect(src).not.toContain("Supported EVM");
    });

    it(`${label} renders only a single primary Copy Address button with no duplicate inline copy icon button`, () => {
      expect(src).not.toContain('aria-label="Copy address"');
      // The mainnet Base-only sheet returns early, so the drawer has two mutually exclusive
      // branches; each renders exactly one Copy Address button.
      const mainnetSplit = src.split('if (networkMode === "mainnet") {');
      const branchCount = mainnetSplit.length > 1 ? 2 : 1;
      expect(src.match(/onClick=\{handleCopy\}/g)?.length).toBe(branchCount);
      if (branchCount === 2) {
        const [mainnetBranch, testnetBranch] = mainnetSplit[1].split(/\n {2}\}\n/);
        expect(mainnetBranch.match(/onClick=\{handleCopy\}/g)?.length).toBe(1);
        expect(testnetBranch.match(/onClick=\{handleCopy\}/g)?.length).toBe(1);
      }
      expect(src).toContain("Copy Address");
    });
  }
});
