import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("PinPad verifying feedback guards", () => {
  const src = readFileSync(path.resolve(__dirname, "pin-pad.tsx"), "utf8");

  it("shows the busy/verifying status ahead of any stale error message", () => {
    // Regression: the passkey failure error stayed visible during PIN verification and masked
    // the "Verifying PIN..." spinner, so the sheet looked frozen after entering the PIN.
    const busyBranch = src.indexOf("{busyLabel ? (");
    const errorBranch = src.indexOf(") : error ? (");
    expect(busyBranch).toBeGreaterThan(-1);
    expect(errorBranch).toBeGreaterThan(busyBranch);
  });

  it("renders a spinner with the busy label", () => {
    expect(src).toContain('role="status"');
    expect(src).toContain("animate-spin");
    expect(src).toContain("{busyLabel}");
  });

  it("dims the keypad keys while disabled", () => {
    expect(src).toContain('disabled ? "opacity-40 cursor-not-allowed"');
  });
});
