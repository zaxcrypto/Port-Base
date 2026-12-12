import { describe, expect, it } from "vitest";
import { parseAssetUnits } from "./parse-asset-units";

describe("parseAssetUnits", () => {
  it("accepts amounts within the asset precision exactly", () => {
    expect(parseAssetUnits("1.23456789", 8)).toBe(123456789n);
    expect(parseAssetUnits("0.123456789012345678", 18)).toBe(123456789012345678n);
    expect(parseAssetUnits("12.5", 6)).toBe(12500000n);
    expect(parseAssetUnits("1.000000", 6)).toBe(1000000n);
  });

  it("rejects digits past the asset precision instead of rounding them away", () => {
    expect(() => parseAssetUnits("0.1234567890123456789", 18)).toThrow(/at most 18 decimal places/);
    expect(() => parseAssetUnits("1.234567891", 8)).toThrow(/at most 8 decimal places/);
    expect(() => parseAssetUnits("0.0000001", 6)).toThrow(/at most 6 decimal places/);
  });

  it("still rejects malformed input like parseUnits", () => {
    expect(() => parseAssetUnits("abc", 6)).toThrow();
    expect(() => parseAssetUnits("1.2.3", 6)).toThrow();
  });
});
