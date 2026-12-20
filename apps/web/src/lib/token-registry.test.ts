import { describe, expect, it } from "vitest";
import type { Payment } from "@/lib/api/contract";
import { paymentToScopedItems } from "@/lib/asset-activity";
import { TOKEN_ICON_DATA_URIS } from "@/lib/token-icons";
import { getTokenLogo, getTokenMetadata } from "@/lib/token-registry";

describe("getTokenLogo & getTokenMetadata", () => {
  it("returns the official inlined Ethereum logo instead of a missing /brand/tokens/eth.svg path", () => {
    expect(getTokenLogo("ETH")).toBe(TOKEN_ICON_DATA_URIS.ETH);
    expect(getTokenLogo("eth")).toBe(TOKEN_ICON_DATA_URIS.ETH);
    expect(getTokenMetadata("ETH").logo).toBe(TOKEN_ICON_DATA_URIS.ETH);
  });

  it("returns official logos for USDC, Morpho, Base/Arc tokens, and tokenized stocks", () => {
    expect(getTokenLogo("USDC")).toBe("/brand/usdc-token.svg");
    expect(getTokenLogo("MORPHO")).toBe("/brand/tokens/morpho.svg");
    expect(getTokenLogo("cbBTC")).toBe("/brand/tokens/cbbtc.svg");
    expect(getTokenLogo("GOOGLc")).toBe(TOKEN_ICON_DATA_URIS.GOOGL);
    expect(getTokenLogo("TSLAc")).toBe(TOKEN_ICON_DATA_URIS.TSLA);
  });
});

describe("paymentToScopedItems handle normalization", () => {
  it("strips duplicate leading @ characters so handles never render as @@user", () => {
    const payment = {
      id: "pay-1",
      direction: "sent",
      route: "escrow",
      status: "claimed",
      token: "ETH",
      amount: "0.00001",
      fee: "0",
      createdAt: "2026-12-08T22:15:00.000Z",
      peer: { username: "@livee2e", platform: "x" },
    } as unknown as Payment;

    const items = paymentToScopedItems(payment, {
      canonicalSymbol: "ETH",
      bareTicker: "ETH",
      contractAddress: null,
      symbolVariants: ["ETH"],
      morphoMarketId: null,
    });

    expect(items).toHaveLength(1);
    expect(items[0]?.subtitle).toBe("@livee2e");
  });
});
