import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const parts = readFileSync(resolve(process.cwd(), "src/app/(app)/send/send-wizard-parts.tsx"), "utf8");
const wizard = readFileSync(resolve(process.cwd(), "src/app/(app)/send/send-wizard.tsx"), "utf8");
const demo = readFileSync(resolve(process.cwd(), "src/features/landing-demo/send-wizard.tsx"), "utf8");

describe("send recipient mode tiles", () => {
  it("uses the exact Social Profile cycling order", () => {
    const match = parts.match(/export const SOCIAL_TILE_LOGOS[\s\S]*?\] as const;/);
    expect(match).toBeTruthy();
    expect([...match![0].matchAll(/id: "([^"]+)"/g)].map((m) => m[1])).toEqual([
      "x",
      "telegram",
      "discord",
      "google",
      "github",
    ]);
  });

  it("uses the exact Crypto Wallet cycling order and local verified assets", () => {
    const match = parts.match(/export const CRYPTO_WALLET_TILE_LOGOS[\s\S]*?\] as const;/);
    expect(match).toBeTruthy();
    expect([...match![0].matchAll(/id: "([^"]+)"/g)].map((m) => m[1])).toEqual([
      "metamask",
      "rabby",
      "okx",
      "bitget",
      "coinbase",
    ]);
    expect(match![0]).not.toContain("http://");
    expect(match![0]).not.toContain("https://");
    for (const file of ["metamask.svg", "rabby.svg", "okx.svg", "bitget.svg", "coinbase.svg"]) {
      expect(existsSync(resolve(process.cwd(), "public/brand/wallets", file))).toBe(true);
    }
  });

  it("renders three curved glass tiles with labels beneath them in live and demo send surfaces", () => {
    for (const source of [wizard, demo]) {
      expect(source).toContain("<SendModeGrid>");
      expect(source).toContain('label="Fazer User"');
      expect(source).toContain('label="Social Profile"');
      expect(source).toContain('label="Crypto Wallet"');
      expect(source).toContain("SOCIAL_TILE_LOGOS");
      expect(source).toContain("CRYPTO_WALLET_TILE_LOGOS");
    }
    expect(parts).toContain("grid-cols-3");
    expect(parts).toContain("aspect-square w-full rounded-[24px]");
    expect(parts).toContain("backdrop-blur-xl");
  });

  it("pauses cycling for reduced motion and hidden documents without runtime network URLs", () => {
    expect(parts).toContain("useReducedMotion");
    expect(parts).toContain('document.addEventListener("visibilitychange", sync)');
    expect(parts).toContain("document.hidden");
    expect(parts).toContain("window.clearInterval");
    expect(parts).not.toContain("https://web3.okx.com");
    expect(parts).not.toContain("https://wallet.coinbase.com");
    expect(parts).not.toContain("https://metamask.com");
  });
});
