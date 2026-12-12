import { describe, expect, it } from "vitest";
import { mainnetTreasuryAddress } from "./treasury";

const TREASURY = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";

describe("mainnetTreasuryAddress", () => {
  it("reads TREASURY_ADDRESS first and accepts legacy aliases", () => {
    expect(mainnetTreasuryAddress({ TREASURY_ADDRESS: TREASURY })).toBe(TREASURY);
    expect(mainnetTreasuryAddress({ FAZER_GAS_TREASURY: TREASURY })).toBe(TREASURY);
    expect(mainnetTreasuryAddress({ FAZER_TREASURY_EVM_ADDRESS: TREASURY })).toBe(TREASURY);
    expect(mainnetTreasuryAddress({ TREASURY_ADDRESS: TREASURY, FAZER_GAS_TREASURY: TREASURY })).toBe(TREASURY);
  });

  it("fails closed when no valid treasury is configured", () => {
    expect(() => mainnetTreasuryAddress({})).toThrow(/Mainnet fees are not configured/);
    expect(() => mainnetTreasuryAddress({ TREASURY_ADDRESS: "not-an-address" })).toThrow(/Mainnet fees are not configured/);
    expect(() => mainnetTreasuryAddress({ TREASURY_ADDRESS: "0x0000000000000000000000000000000000000000" })).toThrow(
      /Mainnet fees are not configured/,
    );
  });

  it("throws when two aliases disagree", () => {
    expect(() => mainnetTreasuryAddress({ TREASURY_ADDRESS: TREASURY, FAZER_TREASURY_EVM_ADDRESS: OTHER })).toThrow(/disagree/);
    expect(() => mainnetTreasuryAddress({ FAZER_GAS_TREASURY: TREASURY, FAZER_TREASURY_EVM_ADDRESS: OTHER })).toThrow(/disagree/);
  });
});
