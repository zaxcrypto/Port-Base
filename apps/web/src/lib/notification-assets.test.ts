import { describe, expect, it } from "vitest";
import { notificationAssetSymbol, notificationChain } from "./notification-assets";
import { swapAssetIcon, swapPairFromNotification } from "./notification-swap";

/** The production notification bodies this fix targets (handles neutralized). */
const ROWS = {
  spacexWaiting: {
    title: "Payment Sent",
    body: "0.00101256 SPACEX is waiting to be claimed by @alice on Telegram.",
  },
  metaWaiting: {
    title: "Payment Sent",
    body: "0.00022826 META is waiting to be claimed by @bob on Telegram.",
  },
  usdcClaimed: {
    title: "Payment Claimed",
    body: "@carol claimed 0.022804 USDC on Discord.",
  },
};

describe("notification drawer asset resolution", () => {
  it("resolves each screenshot row to its real icon, USDC stays USDC", () => {
    expect(notificationAssetSymbol(ROWS.spacexWaiting)).toBe("SPACEX");
    expect(swapAssetIcon("SPACEX")).toBe("/tokens/spacex.png");
    expect(notificationAssetSymbol(ROWS.metaWaiting)).toBe("META");
    expect(swapAssetIcon("META")).toBe("/tokens/meta.png");
    expect(notificationAssetSymbol(ROWS.usdcClaimed)).toBe("USDC");
    expect(swapAssetIcon("USDC")).toBe("/brand/usdc-token.svg");
  });

  it("explicit metadata wins over the body", () => {
    expect(notificationAssetSymbol({ ...ROWS.usdcClaimed, metadata: { assetSymbol: "spacex" } })).toBe("SPACEX");
  });

  it("payment rows are never mistaken for swaps", () => {
    for (const row of Object.values(ROWS)) {
      expect(swapPairFromNotification(row)).toBeNull();
    }
  });

  it("an unknown symbol resolves to a null icon, not the USDC logo", () => {
    expect(notificationAssetSymbol({ title: "Payment Sent", body: "5 ZZZZZ is waiting to be claimed" })).toBe("ZZZZZ");
    expect(swapAssetIcon("ZZZZZ")).toBeNull();
  });

  it("a generic Deposit Received title never becomes the DEPO letters avatar", () => {
    const deposit = { title: "Deposit Received", body: "+2 USDC received on Base" };
    expect(notificationAssetSymbol(deposit)).toBe("USDC");
    expect(swapAssetIcon(notificationAssetSymbol(deposit)!)).toBe("/brand/usdc-token.svg");
  });

  it("poisoned rows whose persisted metadata says DEPOSIT heal through the body parse", () => {
    const poisoned = { title: "Deposit Received", body: "+2 USDC received on Base", metadata: { assetSymbol: "DEPOSIT" } };
    expect(notificationAssetSymbol(poisoned)).toBe("USDC");
  });

  it("every generic event word is denied as a symbol, real tickers still pass", () => {
    for (const word of ["DEPOSIT", "PAYMENT", "TRANSFER", "BRIDGE", "GATEWAY"]) {
      expect(notificationAssetSymbol({ title: "x", body: "", metadata: { assetSymbol: word } })).toBeNull();
    }
    expect(notificationAssetSymbol({ title: "NFLX Received", body: "+1.5 NFLX received on Base" })).toBe("NFLX");
    expect(swapAssetIcon("NFLX")).toBe("/tokens/nflx.png");
    expect(notificationAssetSymbol({ title: "ETH Received", body: "+0.5 ETH received on Base" })).toBe("ETH");
    expect(swapAssetIcon("ETH")).toBe("/tokens/eth.svg");
  });

  it("deposit rows resolve the Base chain badge even without chain metadata", () => {
    // Legacy rows persisted before chain metadata existed: the badge comes back from the prose.
    expect(notificationChain({ body: "+2 USDC received on Base", metadata: null })).toBe("Base");
    expect(notificationChain({ body: "+2 USDC received on Base.", metadata: {} })).toBe("Base");
    // Explicit metadata always wins, and chain-less copy stays chain-less.
    expect(notificationChain({ body: "+2 USDC received on Base", metadata: { chain: "arbitrum" } })).toBe("arbitrum");
    expect(notificationChain({ body: "Payment claimed", metadata: null })).toBeNull();
  });
});
