import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyKeypadKey, computePercentageAmount } from "./numeric-keypad";

const SRC = join(__dirname, "..");

describe("applyKeypadKey (shared Send / Bridge / Gateway keypad)", () => {
  it("appends digits and prevents leading '00'", () => {
    expect(applyKeypadKey("", "5")).toBe("5");
    expect(applyKeypadKey("5", "2")).toBe("52");
    expect(applyKeypadKey("0", "0")).toBe("0");
    expect(applyKeypadKey("0", "7")).toBe("7");
  });

  it("handles decimal point cleanly and rejects duplicates", () => {
    expect(applyKeypadKey("", ".")).toBe("0.");
    expect(applyKeypadKey("12", ".")).toBe("12.");
    expect(applyKeypadKey("12.", ".")).toBe("12.");
    expect(applyKeypadKey("12.3", ".")).toBe("12.3");
  });

  it("enforces max 6 decimal places for USDC", () => {
    expect(applyKeypadKey("1.12345", "6")).toBe("1.123456");
    expect(applyKeypadKey("1.123456", "7")).toBe("1.123456");
  });

  it("handles backspace cleanly", () => {
    expect(applyKeypadKey("12.3", "backspace")).toBe("12.");
    expect(applyKeypadKey("1", "Backspace")).toBe("");
    expect(applyKeypadKey("", "backspace")).toBe("");
  });
});

describe("computePercentageAmount (precision-safe Max / percentage chips)", () => {
  it("never rounds Max up above actual micro-USDC balance", () => {
    expect(computePercentageAmount(129.3658, 1)).toBe("129.3658");
    expect(computePercentageAmount(0, 1, 229_539_629n)).toBe("229.539629");
    expect(computePercentageAmount(0.000001, 1)).toBe("0.000001");
    expect(computePercentageAmount(0, 1)).toBe("0");
  });

  it("computes floored 25% / 50% / 75% amounts cleanly", () => {
    expect(computePercentageAmount(100, 0.25)).toBe("25.00");
    expect(computePercentageAmount(100, 0.5)).toBe("50.00");
    expect(computePercentageAmount(100, 0.75)).toBe("75.00");
  });

  it("never inflates 18-decimal ETH percentages by 10^12 when using keypad decimal clamping", () => {
    const keypadSrc = readFileSync(join(SRC, "components/numeric-keypad.tsx"), "utf8");
    expect(keypadSrc).toContain("const pctDecimals = Number.isFinite(decimals) && decimals >= 0 && decimals <= 8 ? Math.floor(decimals) : 6;");
    expect(keypadSrc).toContain("assetBalanceUnits(balance, pctDecimals)");
    expect(computePercentageAmount(0.02335, 1, undefined, 8)).toBe("0.02335");
  });
});

describe("CCTP Bridge & Gateway shared NumericKeypad wiring", () => {
  const bridge = readFileSync(join(SRC, "components/cctp-bridge-view.tsx"), "utf8");
  const gwDeposit = readFileSync(
    join(SRC, "features/gateway/components/gateway-deposit-form.tsx"),
    "utf8",
  );
  const gwClaim = readFileSync(
    join(SRC, "features/gateway/components/gateway-claim-form.tsx"),
    "utf8",
  );
  const sendWizard = readFileSync(join(SRC, "app/(app)/send/send-wizard.tsx"), "utf8");

  it("all four flows render the shared NumericKeypad component", () => {
    expect(bridge).toContain("<NumericKeypad");
    expect(gwDeposit).toContain("<NumericKeypad");
    expect(gwClaim).toContain("<NumericKeypad");
    expect(sendWizard).toContain("<NumericKeypad");
  });

  it("Bridge and Gateway no longer use native <input inputMode='decimal'> for hero amount", () => {
    expect(bridge).not.toContain('inputMode="decimal"');
    expect(gwDeposit).not.toContain('inputMode="decimal"');
    expect(gwClaim).not.toContain('inputMode="decimal"');
  });

  it("Bridge and Gateway Max buttons use exact computePercentageAmount", () => {
    expect(bridge).toContain("computePercentageAmount(liveSourceBalance, 1)");
    expect(gwDeposit).toContain("computePercentageAmount(walletBalance, 1)");
    expect(gwClaim).toContain("computePercentageAmount(maxClickableAmount, 1)");
  });
});
