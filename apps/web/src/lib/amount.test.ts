import { describe, expect, it } from "vitest";
import { afterFee, FEE_RATE, feeSplit, normalizeAmount, normalizeBalance, showUsdc, subtractDisplayAmounts, sumUsdc } from "./amount";

describe("sumUsdc", () => {
  it("adds in base units, so no float error creeps in", () => {
    expect(sumUsdc(["24.8", "4.96"])).toBe("29.76");
    expect(sumUsdc(["0.1", "0.2"])).toBe("0.3");
    expect(sumUsdc(["0.000001", "0.000002"])).toBe("0.000003");
    expect(sumUsdc([])).toBe("0");
  });
});

describe("showUsdc", () => {
  it("preserves the last base unit on large and high precision balances", () => {
    expect(showUsdc("9007199254740993.000001")).toBe("9,007,199,254,740,993.000001");
    expect(showUsdc("1.000000000000000001")).toBe("1.000000000000000001");
  });
  it("shows at least two decimals, and up to USDC's six", () => {
    expect(showUsdc("24.8")).toBe("24.80");
    expect(showUsdc("25")).toBe("25.00");
    expect(showUsdc("0.2")).toBe("0.20");
    expect(showUsdc("0.000001")).toBe("0.000001");
    expect(showUsdc("1234.5")).toBe("1,234.50");
  });
});

describe("normalizeAmount", () => {
  it("keeps fractional commas after zero and grouped spaces", () => {
    expect(normalizeAmount("0,001")).toBe("0.001");
    expect(normalizeAmount("1 000,125")).toBe("1000.125");
  });

  it("rejects misplaced separators in payments and limits", () => {
    for (const input of ["12,34.56", "1.2,3", "1 2", "1\n000", "1.0 01", "1,,000.50"]) {
      expect(normalizeAmount(input)).toBeNull();
      expect(normalizeBalance(input)).toBeNull();
    }
  });
  it("keeps plain amounts", () => {
    expect(normalizeAmount("25")).toBe("25");
    expect(normalizeAmount("12.5")).toBe("12.5");
    expect(normalizeAmount("0.000001")).toBe("0.000001");
  });

  it("tidies what people type", () => {
    expect(normalizeAmount(" 25 ")).toBe("25");
    expect(normalizeAmount("25.")).toBe("25");
    expect(normalizeAmount(".5")).toBe("0.5");
    expect(normalizeAmount("007")).toBe("7");
    expect(normalizeAmount("1 000")).toBe("1000");
  });

  it("reads unambiguous decimal commas and thousands separators, and rejects ambiguous 1,234", () => {
    expect(normalizeAmount("12,5")).toBe("12.5");
    expect(normalizeAmount("1,000")).toBeNull();
    expect(normalizeAmount("1,234")).toBeNull();
    expect(normalizeAmount("12,345,678")).toBe("12345678");
    expect(normalizeAmount("1,000.50")).toBe("1000.50");
  });

  it("refuses anything that isn't a positive USDC amount", () => {
    for (const bad of ["", "0", "0.0", "-5", "1e3", "abc", "1.2.3", "12,5,1", "0.0000001", "$5", "Infinity"]) {
      expect(normalizeAmount(bad), bad).toBeNull();
    }
  });
});

describe("feeSplit", () => {
  it("charges 0% platform fee on Arc and gives the recipient the full amount", () => {
    expect(feeSplit("25")).toEqual({ fee: "0", net: "25" });
    expect(feeSplit("1000.50")).toEqual({ fee: "0", net: "1000.5" });
    expect(FEE_RATE).toBe("0%");
  });

  it("handles tiny payments without charging a fee", () => {
    expect(feeSplit("0.000001")).toEqual({ fee: "0", net: "0.000001" });
    expect(feeSplit("0.0002")).toEqual({ fee: "0", net: "0.0002" });
  });
});

describe("normalizeBalance", () => {
  it("allows zero, unlike a payment", () => {
    expect(normalizeBalance("0")).toBe("0");
    expect(normalizeBalance("0.0")).toBe("0.0");
    expect(normalizeBalance("1,000.00")).toBe("1000.00");
    expect(normalizeBalance("1,000")).toBeNull();
    expect(normalizeBalance("-1")).toBeNull();
    expect(normalizeBalance("")).toBeNull();
  });
});

describe("afterFee", () => {
  it("takes the fee off exactly, in base units", () => {
    expect(afterFee("50", "0.4")).toBe("49.6");
    expect(afterFee("40", "0.32")).toBe("39.68");
    expect(afterFee("0.000001", "0")).toBe("0.000001");
  });
});

describe("subtractDisplayAmounts", () => {
  it("subtracts exactly at the wider precision", () => {
    expect(subtractDisplayAmounts("1.5", "0.00000025")).toBe("1.49999975");
    expect(subtractDisplayAmounts("0.00101156", "0.00000049")).toBe("0.00101107");
  });

  it("keeps USDC behavior unchanged", () => {
    expect(subtractDisplayAmounts("10", "0.005")).toBe("9.995");
    expect(subtractDisplayAmounts("12.5", "0.5")).toBe("12");
  });

  it("handles whole strings, equal values and zero fees", () => {
    expect(subtractDisplayAmounts("5", "0")).toBe("5");
    expect(subtractDisplayAmounts("5", "5")).toBe("0");
    expect(subtractDisplayAmounts("0.0005", "0.00000000")).toBe("0.0005");
  });

  it("never goes negative", () => {
    expect(subtractDisplayAmounts("0.005", "10")).toBe("0");
  });
});
