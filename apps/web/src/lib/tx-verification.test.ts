import { describe, expect, it } from "vitest";
import { isEvmTxHash, isSolanaTxSignature, isValidTxHash, truncateTxHash } from "./tx-verification";

const REAL_EVM = "0x" + "a1".repeat(32);
const REAL_SOL = "5j7sxK2nVbYzWuPqR3tXcFmN4hDgG6vB9eA1oS8kH2jQ5wT7yU3iP9xC4rE6nM1a2b3c4d5e6f7g8hjkmnpqrst";

describe("transaction hash validation - nothing synthetic ever passes", () => {
  it("accepts exactly 32-byte hex EVM hashes", () => {
    expect(isEvmTxHash(REAL_EVM)).toBe(true);
    expect(isEvmTxHash(REAL_EVM.toUpperCase().replace("0X", "0x"))).toBe(true);
  });

  it("rejects every shape of fake or broken hash", () => {
    for (const bad of [
      "",
      "...",
      "0x",
      "0x1234",
      REAL_EVM.slice(0, 20),
      REAL_EVM + "ff",
      REAL_EVM.replace("0x", ""),
      "0x" + "zz".repeat(32),
      "pending",
      "null",
      "0x" + "0".repeat(63) + "g",
    ]) {
      expect(isEvmTxHash(bad)).toBe(false);
    }
    expect(isEvmTxHash(null)).toBe(false);
    expect(isEvmTxHash(undefined)).toBe(false);
  });

  it("accepts valid base58 Solana signatures and rejects EVM-shaped or short input", () => {
    expect(isSolanaTxSignature(REAL_SOL)).toBe(true);
    expect(isSolanaTxSignature(REAL_EVM)).toBe(false);
    expect(isSolanaTxSignature("abc")).toBe(false);
    expect(isSolanaTxSignature("0OIl".repeat(22))).toBe(false);
    expect(isSolanaTxSignature("")).toBe(false);
  });

  it("isValidTxHash unions both families", () => {
    expect(isValidTxHash(REAL_EVM)).toBe(true);
    expect(isValidTxHash(REAL_SOL)).toBe(true);
    expect(isValidTxHash("...")).toBe(false);
  });

  it("truncateTxHash returns null - never dots - for anything that is not a real hash", () => {
    expect(truncateTxHash(REAL_EVM)).toBe(`${REAL_EVM.slice(0, 8)}...${REAL_EVM.slice(-6)}`);
    expect(truncateTxHash(REAL_SOL)).toBe(`${REAL_SOL.slice(0, 6)}...${REAL_SOL.slice(-5)}`);
    expect(truncateTxHash("")).toBeNull();
    expect(truncateTxHash(null)).toBeNull();
    expect(truncateTxHash("...")).toBeNull();
    expect(truncateTxHash("0x1234")).toBeNull();
  });
});
