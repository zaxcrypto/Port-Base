import { describe, expect, it } from "vitest";
import {
  computeClaimFee,
  fazerFee,
  fazerFee as fee,
  FAZER_MAINNET_CLAIM_FEE_BPS,
  FAZER_MAINNET_SEND_FEE_BPS,
  FEE_BPS,
  fazerClaimFeeBps,
  fazerSendFeeBps,
  feeWithinContractCap,
  MAX_FEE_BPS,
  MAX_FEE_BPS as CAP,
  splitSendAmount,
} from "./fees";

describe("fazerFee", () => {
  it("charges 0% platform fee on Arc transactions", () => {
    expect(FEE_BPS).toBe(0n);
    expect(fazerFee(100_000_000n)).toBe(0n); // 100 USDC -> 0 fee
    expect(fazerFee(25_000_000n)).toBe(0n); // 25 USDC -> 0 fee
    expect(fazerFee(1_000_001n)).toBe(0n);
    expect(fazerFee(124n)).toBe(0n);
  });

  it("never exceeds the contract's on-chain cap", () => {
    expect(FEE_BPS).toBeLessThanOrEqual(MAX_FEE_BPS);
    for (const total of [1n, 99n, 12_345n, 10_000_000_000n, 2n ** 128n]) {
      expect(fazerFee(total) * 10_000n).toBeLessThanOrEqual(total * MAX_FEE_BPS);
    }
  });

  it("refuses a non-positive total", () => {
    expect(() => fazerFee(0n)).toThrow();
    expect(() => fazerFee(-1n)).toThrow();
  });
});


describe("mainnet send fee (single constant)", () => {
  it("is 5 bps (0.05%) on Base mainnet and 0 on Arc and testnet", () => {
    expect(FAZER_MAINNET_SEND_FEE_BPS).toBe(5n);
    expect(fazerSendFeeBps("mainnet", "base")).toBe(FAZER_MAINNET_SEND_FEE_BPS);
    expect(fazerSendFeeBps("mainnet", "arc")).toBe(0n);
    expect(fazerSendFeeBps("testnet", "arc")).toBe(0n);
    expect(fazerSendFeeBps("testnet", "base")).toBe(0n);
  });

  it("floors: 0.05 USDC pays exactly 25 units, dust below 2000 units pays 0", () => {
    expect(fee(50_000n, "mainnet", "base")).toBe(25n);
    expect(fee(1_999n, "mainnet")).toBe(0n);
    expect(fee(2_000n, "mainnet")).toBe(1n);
    expect(fee(50_000n, "testnet")).toBe(0n);
    expect(fee(50_000n)).toBe(0n);
  });

  it("stays within the contract cap, also at 0.5% (50 bps)", () => {
    expect(FAZER_MAINNET_SEND_FEE_BPS).toBeLessThanOrEqual(CAP);
    for (const total of [1n, 2_000n, 50_025n, 12_345_678n, 2n ** 100n]) {
      const f = fee(total, "mainnet", "base");
      expect(f * 10_000n).toBeLessThanOrEqual(total * FAZER_MAINNET_SEND_FEE_BPS);
      expect(feeWithinContractCap(total, f)).toBe(true);
      // The same arithmetic at 50 bps still fits the 100 bps cap.
      expect(feeWithinContractCap(total, (total * 50n) / 10_000n)).toBe(true);
    }
    expect(feeWithinContractCap(50_000n, 3_000n)).toBe(false);
  });

  it("split identity: total = recipient + fee, for add-on-top and full-balance deduct", () => {
    for (let amount = 1n; amount < 3_000n; amount += 7n) {
      for (const balance of [amount, amount + 1n, amount * 2n + 10_000n]) {
        const s = splitSendAmount(amount, balance, "mainnet", "base");
        expect(s.totalUnits).toBe(s.recipientUnits + s.feeUnits);
        expect(s.totalUnits).toBeLessThanOrEqual(balance);
        expect(feeWithinContractCap(s.totalUnits, s.feeUnits)).toBe(true);
      }
    }
    const added = splitSendAmount(50_000n, 450_000n, "mainnet", "base");
    expect(added).toMatchObject({ totalUnits: 50_025n, recipientUnits: 50_000n, feeUnits: 25n, feeMode: "added_on_top" });
    const deducted = splitSendAmount(50_000n, 50_000n, "mainnet", "base");
    expect(deducted).toMatchObject({ totalUnits: 50_000n, recipientUnits: 49_975n, feeUnits: 25n, feeMode: "deducted_from_amount" });
  });
});

describe("mainnet claim fee (configurable)", () => {
  it("defaults to 0 bps (free for recipients) on Base mainnet, Arc, and testnet", () => {
    expect(FAZER_MAINNET_CLAIM_FEE_BPS).toBe(0n);
    expect(fazerClaimFeeBps("mainnet", "base", {})).toBe(0n);
    expect(fazerClaimFeeBps("mainnet", "arc", {})).toBe(0n);
    expect(fazerClaimFeeBps("testnet", "base", {})).toBe(0n);
    expect(fazerClaimFeeBps("testnet", "arc", {})).toBe(0n);
  });

  it("honors the FAZER_CLAIM_FEE_BPS env override and clamps to MAX_FEE_BPS", () => {
    expect(fazerClaimFeeBps("mainnet", "base", { FAZER_CLAIM_FEE_BPS: "10" })).toBe(10n);
    expect(fazerClaimFeeBps("mainnet", "base", { FAZER_CLAIM_FEE_BPS: "100" })).toBe(100n);
    expect(fazerClaimFeeBps("mainnet", "base", { FAZER_CLAIM_FEE_BPS: "150" })).toBe(MAX_FEE_BPS);
    expect(fazerClaimFeeBps("mainnet", "base", { FAZER_CLAIM_FEE_BPS: "0" })).toBe(0n);
    expect(fazerClaimFeeBps("mainnet", "base", { FAZER_CLAIM_FEE_BPS: "abc" })).toBe(FAZER_MAINNET_CLAIM_FEE_BPS);
    expect(fazerClaimFeeBps("mainnet", "base", { FAZER_CLAIM_FEE_BPS: "-5" })).toBe(FAZER_MAINNET_CLAIM_FEE_BPS);
    expect(fazerClaimFeeBps("testnet", "base", { FAZER_CLAIM_FEE_BPS: "50" })).toBe(0n);
  });

  it("computeClaimFee returns 0 by default and splits gross when env override is set", () => {
    expect(computeClaimFee(100_000_000n, "mainnet", "base", {})).toEqual({
      feeBps: 0n,
      feeUnits: 0n,
      netUnits: 100_000_000n,
    });
    expect(computeClaimFee(0n, "mainnet", "base", {})).toEqual({ feeBps: 0n, feeUnits: 0n, netUnits: 0n });
    expect(computeClaimFee(-5n, "mainnet", "base", {})).toEqual({ feeBps: 0n, feeUnits: 0n, netUnits: 0n });
    expect(computeClaimFee(1_999n, "mainnet", "base", { FAZER_CLAIM_FEE_BPS: "5" }).feeUnits).toBe(0n);
    expect(computeClaimFee(50_000n, "testnet", "base", { FAZER_CLAIM_FEE_BPS: "10" }).feeUnits).toBe(0n);
    expect(computeClaimFee(100_000_000n, "mainnet", "base", { FAZER_CLAIM_FEE_BPS: "10" })).toEqual({
      feeBps: 10n,
      feeUnits: 100_000n,
      netUnits: 99_900_000n,
    });
  });
});
