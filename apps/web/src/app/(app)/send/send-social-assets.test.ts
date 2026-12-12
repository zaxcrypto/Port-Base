import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(resolve(process.cwd(), "src/app/(app)/send/send-wizard.tsx"), "utf8");

describe("send wizard social-mode asset selection", () => {
  it("lets social sends take every live Base asset, including the framed overlay on mainnet", () => {
    // No USDC-only dropdown branch remains for any social context.
    expect(src).not.toContain("assetOptions.slice(0, 1)");
    // The overlay picker shows only held assets (USDC survives as the all-zero fallback).
    expect(src).toContain('selectedMode === "social" && (onAnotherSite || focusedPay) ? heldAssetOptions(assetOptionsForMode) : assetOptionsForMode');
  });

  it("snaps a non-USDC selection back only where the server path is USDC-or-ETH only", () => {
    // Crypto keeps its USDC-or-ETH rule; social keeps the chosen asset everywhere,
    // including the extension verify-intent overlay on mainnet.
    expect(src).toContain(
      'isBaseAsset && selectedMode === "crypto" && selectedToken !== "ETH"',
    );
    expect(src).not.toContain('selectedMode === "social" && (onAnotherSite || focusedPay))');
  });

  it("binds the chosen asset into the social POST body and the step-up action", () => {
    // A mainnet non-USDC social send must carry `token` in both places so the passkey assertion
    // binds the exact asset the server charges.
    const tokenSpread = '...(isMainnetSend && selectedToken !== "USDC" ? { token: selectedToken } : {})';
    const occurrences = src.split(tokenSpread).length - 1;
    // The token spread appears in the step-up action and the POST body, nowhere else.
    expect(occurrences).toBe(2);
    // The verify-intent init passes the selected asset on mainnet and stays USDC on testnet.
    expect(src).toContain('asset: isMainnetSend && selectedToken !== "USDC" ? selectedToken : "USDC"');
    expect(src).not.toContain('asset: "USDC",');
  });

  it("computes presets and the over-balance check in the selected asset's decimals", () => {
    expect(src).toContain("sendAssetDecimals(selectedToken)");
    expect(src).toContain("assetBalanceUnits(keypadBalance, selectedAssetDecimals)");
    expect(src).toContain("decimals={selectedAssetDecimals}");
    expect(src).toContain("ETH_SEND_GAS_BUFFER");
    // The keypad no longer works in hardcoded micro-USDC.
    expect(src).not.toContain("keypadBalance * 1_000_000");
    // Changing the asset clears a typed amount so a stale value cannot carry over.
    expect(src).toContain('flow.change({ amount: "" })');
  });
});
