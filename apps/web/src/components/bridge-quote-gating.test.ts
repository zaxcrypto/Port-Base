import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TokenChainList } from "./token-chain-list";

const SRC = join(__dirname, "..");

describe("bridge quote on-demand gating", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rendering TokenChainList on the dashboard fires 0 requests to /api/bridge/quote", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const html = renderToStaticMarkup(React.createElement(TokenChainList, { currentWalletBalance: 42.5 }));
    expect(html).toContain("Arc Testnet");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("dashboard wallet hook and token list never call /api/bridge/quote", () => {
    const tokenListSrc = readFileSync(join(SRC, "components/token-chain-list.tsx"), "utf8");
    const liveWalletSrc = readFileSync(join(SRC, "lib/use-live-wallet.ts"), "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");

    expect(tokenListSrc).not.toContain("/api/bridge/quote");
    expect(liveWalletSrc).not.toContain("/api/bridge/quote");
  });

  it("bridge drawer passes active={isOpen} and bridge view gates quotes strictly on active review step", () => {
    const drawerSrc = readFileSync(join(SRC, "components/cctp-bridge-drawer.tsx"), "utf8");
    const viewSrc = readFileSync(join(SRC, "components/cctp-bridge-view.tsx"), "utf8");

    expect(drawerSrc).toContain("active={isOpen}");
    expect(viewSrc).toContain('!active || step !== "review" || isBridging || !canFetchQuote');
    expect(viewSrc).toContain("const MAX_QUOTE_AUTO_RETRIES = 2;");
    // Transient server failures join the bounded ladder instead of dying on the first blip.
    expect(viewSrc).toContain("retryable: res.status >= 500 || res.status === 429");
    // No background 30s balance poll against /api/bridge/quote
    expect(viewSrc).not.toContain("dedupedJson");
  });

  it("review quote requests are network-mode aware, bounded, and null quotes resolve to retryable errors", () => {
    const viewSrc = readFileSync(join(SRC, "components/cctp-bridge-view.tsx"), "utf8");

    expect(viewSrc).toContain("credentials: \"include\"");
    expect(viewSrc).toContain("networkModeHeaders(undefined, networkMode)");
    expect(viewSrc).toContain("cctpChainListForMode(networkMode)");
    expect(viewSrc).toContain("const QUOTE_TIMEOUT_MS = 15_000;");
    expect(viewSrc).toContain("params.set(\"destWalletAddress\", validExternalRecipient)");
    expect(viewSrc).toContain("gasQuoteKey === quoteInputKey");
    expect(viewSrc).toContain("if (!data.quote)");
    expect(viewSrc).toContain("The fee service didn't return a quote. Try again.");
    expect(viewSrc).toContain("Fee verification timed out. Tap Retry.");
    expect(viewSrc).toContain("Retry");
    expect(viewSrc).not.toContain("\n                           ,");
  });

  it("post-verification quote refreshes use the real quote schema and signed tokens bind manual mode plus recipient", () => {
    const contextSrc = readFileSync(join(SRC, "lib/bridge-context.tsx"), "utf8");
    const burnSrc = readFileSync(join(SRC, "app/api/bridge/burn/route.ts"), "utf8");
    const policySrc = readFileSync(join(SRC, "lib/bridge-policy.ts"), "utf8");

    expect(contextSrc).toContain("source: params.sourceChainId");
    expect(contextSrc).toContain("dest: params.destChainId");
    expect(contextSrc).toContain("destWalletAddress: params.recipientAddress");
    expect(contextSrc).toContain("qBody?.quote?.quoteToken");
    expect(policySrc).toContain("manualClaim: Boolean(options.isManualClaim || forceManualClaim)");
    expect(policySrc).toContain("recipient: chains[destChainId].isSolana");
    expect(burnSrc).toContain("typeof verified.payload.manualClaim === \"boolean\"");
    expect(burnSrc).toContain("verifiedQuotePayload.recipient !== normalizedRecipient");
    expect(burnSrc).toContain("Boolean(verifiedQuotePayload!.manualClaim)");
    expect(burnSrc).toContain("isQuoteSpikeWithinTolerance(quotedFeeUnits, totalFeeUnits)");
  });
});
