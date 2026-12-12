import { describe, expect, it } from "vitest";
import { checkSpend, DEFAULT_POLICY, type SpendPolicy } from "./policy";

const usdc = (n: number) => BigInt(Math.round(n * 1_000_000));

describe("checkSpend", () => {
  it("needs an approval on every payment a person initiates, even 0.01 USDC", () => {
    // DEFAULT_POLICY pins the threshold to 0: no "below $X" bypass, like Google Pay.
    expect(checkSpend(DEFAULT_POLICY, usdc(5), 0n)).toEqual({ ok: true, needsPasskey: true });
    expect(checkSpend(DEFAULT_POLICY, usdc(0.01), 0n)).toEqual({ ok: true, needsPasskey: true });
  });

  it("still honors an explicit nonzero threshold as a cap for verified agent sends", () => {
    const agentCap: SpendPolicy = { ...DEFAULT_POLICY, passkeyThreshold: usdc(10) };
    expect(checkSpend(agentCap, usdc(10), 0n)).toEqual({ ok: true, needsPasskey: false });
    expect(checkSpend(agentCap, usdc(10.01), 0n)).toEqual({ ok: true, needsPasskey: true });
  });

  it("blocks payments past the daily limit", () => {
    expect(checkSpend(DEFAULT_POLICY, usdc(10), usdc(495))).toEqual({ ok: false, reason: "over_daily_limit" });
  });

  it("rejects zero amounts", () => {
    expect(checkSpend(DEFAULT_POLICY, 0n, 0n)).toEqual({ ok: false, reason: "non_positive_amount" });
  });
});
