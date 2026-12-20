import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Minimal Receive UI across ReceiveDrawer and /receive page", () => {
  const webRoot = resolve(__dirname, "..");
  const drawerSrc = readFileSync(resolve(webRoot, "components/receive-drawer.tsx"), "utf8");
  const pageSrc = readFileSync(resolve(webRoot, "app/receive/page.tsx"), "utf8");

  describe("ReceiveDrawer premium dotted QR panel", () => {
    it("renders the dotted QR renderer with a brand emblem instead of the square module QR", () => {
      expect(drawerSrc).toContain("DottedQrCode");
      expect(drawerSrc).toContain("ReceiveQrEmblem");
      expect(drawerSrc).not.toMatch(/<QrCode[\s>]/);
    });

    it("shows the full wallet address small inside the QR card, clickable to copy, instead of the old address box", () => {
      expect(drawerSrc).toContain('aria-label="Copy wallet address"');
      expect(drawerSrc).not.toContain("Wallet Address");
    });

    it("wires exactly the big copy button and the small address line to the same copy handler", () => {
      expect(drawerSrc.match(/onClick=\{onCopy\}/g)?.length).toBe(2);
      expect(drawerSrc).toContain("Copy Address");
      expect(drawerSrc).not.toContain('aria-label="Copy address"');
    });

    it("shows supported network logos under the card: the EVM chain list on testnet, Base only on mainnet", () => {
      expect(drawerSrc).toContain("SUPPORTED_EVM_CHAINS.map");
      expect(drawerSrc).toContain('src="/brand/base.svg"');
    });

    it("replays the GPU opacity theme-color QR wave on every copy tap across all QR surfaces", () => {
      const qrSrc = readFileSync(resolve(webRoot, "components/qr-code.tsx"), "utf8");
      const cssSrc = readFileSync(resolve(webRoot, "app/globals.css"), "utf8");
      const shareSrc = readFileSync(resolve(webRoot, "features/profile/share-profile-wizard.tsx"), "utf8");
      const twoFactorSrc = readFileSync(resolve(webRoot, "features/profile/two-factor-wizard.tsx"), "utf8");
      const twoStepSrc = readFileSync(resolve(webRoot, "features/profile/two-step-wizard.tsx"), "utf8");

      expect(cssSrc).toContain("--qr-wave-color: var(--dot);");
      expect(cssSrc).toContain("--qr-wave-color: var(--dot-mid);");
      expect(cssSrc).toContain('.dark[data-palette="mono"]');
      expect(cssSrc).toContain("@keyframes fazer-qr-dot-wave");
      expect(cssSrc).not.toContain("fill: var(--hero-grad-from)");

      expect(qrSrc).toContain("pulseKey?: number");
      expect(qrSrc).toContain('animationName: "fazer-qr-dot-wave"');
      expect(qrSrc).toContain("<g key={waveId}>");
      expect(qrSrc).toContain("const RING_COUNT = 12;");
      expect(qrSrc).not.toContain("<circle");

      expect(drawerSrc).toContain("export async function copyTextReliable");
      expect(drawerSrc).toContain('document.execCommand("copy")');
      expect(drawerSrc).toContain("pulseKey={copyPulseKey}");
      expect(pageSrc).toContain("pulseKey={copyPulseKey}");
      expect(shareSrc).toContain("pulseKey={copyPulseKey}");
      expect(twoFactorSrc).toContain("pulseKey={secretPulseKey}");
      expect(twoStepSrc).toContain("pulseKey={qrPulseKey}");
    });
  });

  describe("ReceivePage legacy minimal UI", () => {
    const src = pageSrc;
    it("removes redundant Receive repetition and uses a single clean header and Wallet Address label", () => {
      expect(src).toContain("Receive USDC");
      expect(src).toContain("Wallet Address");
      expect(src).not.toContain("Receive on EVM");
      expect(src).not.toContain("Receive on Solana");
      expect(src).not.toContain("EVM receiving address");
      expect(src).not.toContain("Solana receiving address");
      expect(src.match(/>[\s\n]*Receive USDC[\s\n]*</g)?.length ?? 0).toBeLessThanOrEqual(1);
    });

    it("renders a clean USDC icon without an overlaid Arc sub-badge", () => {
      expect(src).toContain("<UsdcCoin");
      expect(src).not.toContain("ArcNetworkIcon");
    });

    it("replaces the cramped Supported EVM row with a breathable EVM Networks pill", () => {
      expect(src).toContain("EVM Networks");
      expect(src).not.toContain("Supported EVM");
    });

    it("renders only a single primary Copy Address button with no duplicate inline copy icon button", () => {
      expect(src).not.toContain('aria-label="Copy address"');
      expect(src.match(/onClick=\{handleCopy\}/g)?.length).toBe(1);
      expect(src).toContain("Copy Address");
    });
  });
});
