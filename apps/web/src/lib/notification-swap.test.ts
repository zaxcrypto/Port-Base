import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { swapAssetIcon, swapPairFromNotification } from "@/lib/notification-swap";

const TITLE = "Swap Completed";

describe("swapPairFromNotification", () => {
  it("prefers metadata symbols over the body", () => {
    expect(
      swapPairFromNotification({
        title: TITLE,
        body: "0.002367 MCD -> 0.666375 USDC on Base",
        metadata: { fromSymbol: "NFLX", toSymbol: "ETH" },
      }),
    ).toEqual({ from: "NFLX", to: "ETH" });
  });

  it("normalizes metadata symbols and rejects malformed ones", () => {
    expect(
      swapPairFromNotification({
        title: TITLE,
        body: "0.002367 MCD -> 0.666375 USDC on Base",
        metadata: { fromSymbol: "nflx", toSymbol: "META" },
      }),
    ).toEqual({ from: "NFLX", to: "META" });
    // Malformed metadata falls through to the body parse.
    expect(
      swapPairFromNotification({
        title: TITLE,
        body: "0.002367 MCD -> 0.666375 USDC on Base",
        metadata: { fromSymbol: "not a symbol!", toSymbol: "META" },
      }),
    ).toEqual({ from: "MCD", to: "USDC" });
  });

  it.each([
    ["0.002367 MCD -> 0.666375 USDC on Base", "MCD", "USDC"],
    ["0.014313 CRCL -> 0.0023674 MCD on Base", "CRCL", "MCD"],
    ["0.555175 USDC -> 0.00083171 META on Base", "USDC", "META"],
    ["0.00005 ETH -> 0.666375 USDC on Base", "ETH", "USDC"],
    ["0.666375 USDC -> 0.00005 ETH on Base", "USDC", "ETH"],
    ["1,234.5 USDC -> 2 ETH on Base", "USDC", "ETH"],
    ["0.002367 MCD → 0.666375 USDC on Base", "MCD", "USDC"],
  ])("parses body %s", (body, from, to) => {
    expect(swapPairFromNotification({ title: TITLE, body, metadata: null })).toEqual({ from, to });
  });

  it.each([
    "Sent 10 USDC to @sam",
    "0.002367 MCD 0.666375 USDC on Base",
    "Swap 0.5 ETH for USDC",
    "Deposit of 10 USDC confirmed",
    "",
    "0.002367 -> USDC",
  ])("returns null for body %j", (body) => {
    expect(swapPairFromNotification({ title: TITLE, body, metadata: null })).toBeNull();
  });

  it("accepts the strict body shape even without the swap title", () => {
    expect(
      swapPairFromNotification({
        title: "Swap confirmed",
        body: "0.002367 MCD -> 0.666375 USDC on Base",
        metadata: null,
      }),
    ).toEqual({ from: "MCD", to: "USDC" });
  });

  it("returns null for deposit and payment notifications", () => {
    expect(
      swapPairFromNotification({
        title: "Deposit received",
        body: "You received 10 USDC from @jack",
        metadata: { category: "payment" } as never,
      }),
    ).toBeNull();
    expect(
      swapPairFromNotification({
        title: "Payment sent",
        body: "You sent 5 USDC to @rita",
        metadata: null,
      }),
    ).toBeNull();
  });
});

describe("swapAssetIcon", () => {
  it("maps USDC and ETH", () => {
    expect(swapAssetIcon("USDC")).toBe("/brand/usdc-token.svg");
    expect(swapAssetIcon("ETH")).toBe("/tokens/eth.svg");
  });

  it("maps B20 stock symbols to their seed icons", () => {
    expect(swapAssetIcon("MCD")).toBe("/tokens/mcd.png");
    expect(swapAssetIcon("nflx")).toBe("/tokens/nflx.png");
  });

  it("returns an icon for COIN even without a live contract", () => {
    // COIN is seeded (contractAddress null until the stock goes live): its icon
    // is still the right visual for a historical swap leg.
    expect(swapAssetIcon("COIN")).toBe("/tokens/coin.svg");
  });

  it("returns null for unknown symbols - never the USDC fallback", () => {
    expect(swapAssetIcon("ZZZZ")).toBeNull();
    expect(swapAssetIcon("DOGE")).toBeNull();
    expect(swapAssetIcon("")).toBeNull();
  });
});

describe("notifications drawer swap visual wiring", () => {
  const src = readFileSync(join(__dirname, "..", "components", "notifications-drawer.tsx"), "utf8");

  it("renders SwapVisual for parsed swap rows", () => {
    expect(src).toContain("SwapVisual");
    expect(src).toContain("swapPairFromNotification");
    expect(src).toContain("swapAssetIcon");
  });

  it("keeps the existing bridge and payment visuals", () => {
    expect(src).toContain("BridgeVisual");
    expect(src).toContain("UsdcBadge");
  });

  it("keeps every row visual on the same 38px footprint so titles line up", () => {
    // The wide overlapping sprawl pushed swap and bridge rows' text right of every other row,
    // which read as visual noise. Row visuals must stay inside one size-9.5 box instead.
    expect(src).not.toContain("w-[70px]");
    const swap = src.slice(src.indexOf("function SwapVisual"), src.indexOf("function notificationCategory"));
    expect(swap).toContain("relative size-9.5 shrink-0");
    const bridge = src.slice(src.indexOf("function BridgeVisual"), src.indexOf("function SwapLogo"));
    expect(bridge).toContain("relative size-9.5 shrink-0");
  });

  it("drops the redundant chain badge from swap rows - the body already names the chain", () => {
    const swap = src.slice(src.indexOf("function SwapVisual"), src.indexOf("function notificationCategory"));
    expect(swap).not.toContain("chain.icon");
  });
});
