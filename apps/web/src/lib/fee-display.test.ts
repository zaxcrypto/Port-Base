import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { claimFeeDisplay, fazerFeeDisplay, formatBaseGasFeeEth, formatFeePercent, intentFeeLabels, networkFeeIsFree, sendReceiptFees } from "./fee-display";
import { FAZER_MAINNET_SEND_FEE_BPS } from "./fees";
import { formatFeeUsdcExact } from "./gas-oracle";

describe("fee display", () => {
  it("formats percents exactly", () => {
    expect(formatFeePercent(5)).toBe("0.05%");
    expect(formatFeePercent(50)).toBe("0.5%");
    expect(formatFeePercent(100)).toBe("1%");
    expect(formatFeePercent(Number(FAZER_MAINNET_SEND_FEE_BPS))).toBe("0.05%");
  });

  it("shows Free only at 0 bps, never on a mainnet rate (even for a dust fee of 0)", () => {
    expect(fazerFeeDisplay({ platformFeeBps: 0, platformFeeUsdc: "0.00", feeMode: "added_on_top" })).toMatchObject({ free: true, text: "Free · 0%" });
    expect(fazerFeeDisplay({ platformFeeBps: 0, platformFeeUsdc: "0.00", feeMode: "sponsored" }).text).toBe("Free · Sponsored");
    const m = fazerFeeDisplay({ platformFeeBps: 5, platformFeeUsdc: "0.000025", feeMode: "added_on_top" });
    expect(m.free).toBe(false);
    expect(m.text).toBe("0.000025 USDC (0.05% · added on top)");
    expect(fazerFeeDisplay({ platformFeeBps: 5, platformFeeUsdc: "0.00", feeMode: "deducted_from_amount" }).free).toBe(false);
  });

  it("treats zero recovered gas as a free network row", () => {
    expect(networkFeeIsFree({ feeMode: "added_on_top", sourceGasFeeUnits: "0" })).toBe(true);
    expect(networkFeeIsFree({ feeMode: "added_on_top", sourceGasFeeUnits: "2592" })).toBe(false);
  });

  it("prints exact fees so rows add up", () => {
    expect(formatFeeUsdcExact(25n)).toBe("0.000025");
    expect(formatFeeUsdcExact(2_592n)).toBe("0.002592");
    expect(formatFeeUsdcExact(0n)).toBe("0.00");
    expect(formatFeeUsdcExact(10_000n)).toBe("0.01");
  });

  it("claimFeeDisplay keeps testnet sponsored and prints exact mainnet fee + rate", () => {
    expect(claimFeeDisplay({ feeUsdc: "0.00", feeBps: 0, networkMode: "testnet" })).toEqual({
      free: true,
      text: "Free · Sponsored",
      percent: null,
    });
    expect(claimFeeDisplay({ feeUsdc: "0.00", feeBps: 0, networkMode: "mainnet" })).toEqual({
      free: true,
      text: "Free · 0%",
      percent: null,
    });
    expect(claimFeeDisplay({ feeUsdc: "0.000025", feeBps: 5, networkMode: "mainnet" })).toEqual({
      free: false,
      text: "0.000025 USDC (0.05%)",
      percent: "0.05%",
    });
    expect(claimFeeDisplay({ feeUsdc: "0.001", feeBps: 10, networkMode: "mainnet" }, "ETH").text).toBe("0.001 ETH (0.1%)");
  });

  it("formatBaseGasFeeEth renders real ETH gas and degrades honestly", () => {
    expect(formatBaseGasFeeEth(0n)).toBe("Base network gas");
    expect(formatBaseGasFeeEth(-1n)).toBe("Base network gas");
    expect(formatBaseGasFeeEth(999_999_999_999n)).toBe("<0.000001 ETH");
    expect(formatBaseGasFeeEth(12_000_000_000_000n)).toBe("0.000012 ETH");
    expect(formatBaseGasFeeEth(25_000_000_000_000n)).toBe("0.000025 ETH");
    expect(formatBaseGasFeeEth(100_000_000_000_000_000n)).toBe("0.10 ETH");
  });

  it("labels verification intents by network", () => {
    const i = { asset: "USDC", quotedFeeUnits: "25", quotedSponsored: false };
    expect(intentFeeLabels(i, "mainnet", 6)).toEqual({ network: "Base network gas", fazer: "0.000025 USDC (0.05%)" });
    expect(intentFeeLabels({ ...i, quotedFeeUnits: "0", quotedSponsored: true }, "testnet", 6)).toEqual({ network: "Free · Sponsored", fazer: "Free · Sponsored" });
  });

  it("wizard source: no hardcoded mainnet 0.05% or Free fee on the Fazer Fee rows", () => {
    const src = readFileSync("src/app/(app)/send/send-wizard.tsx", "utf8");
    expect(src).not.toContain("(0.05% ·");
    expect(src).not.toMatch(/Number\(sendQuote\.platformFeeUsdc\) > 0 \?[\s\S]{0,200}Free · 0%/);
    expect(src).toContain("fazerFeeDisplay(");
  });
});

describe("sendReceiptFees", () => {
  it("mainnet USDC added on top: exact 0.05% split, never sponsored", () => {
    // typed 10 USDC, deposit total = typed + 5000 (fee added on top)
    const f = sendReceiptFees({ typedUnits: 10_000_000n, totalUnits: 10_005_000n, decimals: 6, networkMode: "mainnet" });
    expect(f.feeMode).toBe("added_on_top");
    expect(f.platformFeeBps).toBe(5);
    expect(f.platformFeeUsdc).toBe("0.005");
    expect(f.recipientReceiveUsdc).toBe("10.00");
    expect(f.walletDebitUsdc).toBe("10.005");
    expect(f.totalFeeUsdc).toBe("0.005");
    expect(f.sourceGasFeeUsdc).toBe("0.00");
    // the receipt must never read free on mainnet
    expect(fazerFeeDisplay({ platformFeeBps: f.platformFeeBps, platformFeeUsdc: f.platformFeeUsdc, feeMode: f.feeMode }).free).toBe(false);
  });

  it("mainnet deducted from amount on a full-balance send", () => {
    // typed 10 USDC, deposit total = typed (fee came out of the amount)
    const f = sendReceiptFees({ typedUnits: 10_000_000n, totalUnits: 10_000_000n, decimals: 6, networkMode: "mainnet" });
    expect(f.feeMode).toBe("deducted_from_amount");
    expect(f.recipientReceiveUsdc).toBe("9.995");
    expect(f.walletDebitUsdc).toBe("10.00");
  });

  it("mainnet 8-decimal stock send keeps full precision (the SPACEX receipt regression)", () => {
    // typed 0.0005 SPACEX = 50000 base units; fee floor(50000 * 5 / 10000) = 25 units
    const f = sendReceiptFees({ typedUnits: 50_000n, totalUnits: 50_025n, decimals: 8, networkMode: "mainnet" });
    expect(f.feeMode).toBe("added_on_top");
    expect(f.platformFeeUsdc).toBe("0.00000025");
    expect(f.recipientReceiveUsdc).toBe("0.0005");
    expect(f.walletDebitUsdc).toBe("0.00050025");
    expect(f.platformFeeBps).toBe(5);
  });

  it("mainnet dust still reports the 0.05% rate even when the floor drops the fee to zero", () => {
    // typed 1000 base units: floor(1000 * 5 / 10000) = 0
    const f = sendReceiptFees({ typedUnits: 1_000n, totalUnits: 1_000n, decimals: 8, networkMode: "mainnet" });
    expect(f.platformFeeBps).toBe(5);
    expect(fazerFeeDisplay({ platformFeeBps: f.platformFeeBps, platformFeeUsdc: f.platformFeeUsdc, feeMode: f.feeMode }).free).toBe(false);
  });

  it("testnet stays sponsored within the free Arc slots", () => {
    const f = sendReceiptFees({ typedUnits: 10_000_000n, totalUnits: 10_000_000n, decimals: 6, networkMode: "testnet" });
    expect(f.feeMode).toBe("sponsored");
    expect(f.platformFeeBps).toBe(0);
    expect(f.totalFeeUsdc).toBe("0.00");
  });

  it("testnet tx #51+ recovers exact Arc gas without a platform fee", () => {
    const f = sendReceiptFees({ typedUnits: 10_000_000n, totalUnits: 10_004_000n, extraGasFeeUnits: 4_000n, decimals: 6, networkMode: "testnet" });
    expect(f.feeMode).toBe("added_on_top");
    expect(f.platformFeeUsdc).toBe("0.00");
    expect(f.sourceGasFeeUsdc).toBe("0.004");
    expect(f.sourceGasFeeUnits).toBe("4000");
    expect(f.recipientReceiveUsdc).toBe("10.00");
  });

  it("replayed responses derive the same breakdown from the stored row", () => {
    // a retry sees only typed + stored total: derivation is identical to the first attempt
    const first = sendReceiptFees({ typedUnits: 50_000n, totalUnits: 50_025n, decimals: 8, networkMode: "mainnet" });
    const replay = sendReceiptFees({ typedUnits: 50_000n, totalUnits: 50_025n, decimals: 8, networkMode: "mainnet" });
    expect(replay).toEqual(first);
  });
});
