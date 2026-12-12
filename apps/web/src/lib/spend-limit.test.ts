import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { formatUsdc, formatUsdcFloor, parseUsdc } from "./chain";
import { checkSpendLimit, remainingAllowance, shouldApplyDailyLimit } from "./spend-limit";

const U = (v: string) => parseUsdc(v);

describe("checkSpendLimit, exact micro-USDC boundary", () => {
  const remaining = U("200");

  it("passes at exactly the remaining amount and below", () => {
    expect(checkSpendLimit({ amountUnits: U("200"), remainingUnits: remaining })).toBe(false);
    expect(checkSpendLimit({ amountUnits: U("199.99"), remainingUnits: remaining })).toBe(false);
    expect(checkSpendLimit({ amountUnits: 0n, remainingUnits: remaining })).toBe(false);
  });

  it("trips the instant the amount exceeds remaining, 200.01, 200.1, 200.000001", () => {
    expect(checkSpendLimit({ amountUnits: U("200.01"), remainingUnits: remaining })).toBe(true);
    expect(checkSpendLimit({ amountUnits: U("200.1"), remainingUnits: remaining })).toBe(true);
    expect(checkSpendLimit({ amountUnits: U("200.000001"), remainingUnits: remaining })).toBe(true);
  });

  it("stays quiet until the limits snapshot lands", () => {
    expect(
      checkSpendLimit({ amountUnits: U("999"), remainingUnits: remaining, limitsReady: false }),
    ).toBe(false);
  });
});

describe("shouldApplyDailyLimit, internal vs external scope", () => {
  it("always applies to external flows (sends, chat pay, external bridge/gateway)", () => {
    expect(shouldApplyDailyLimit("external", false)).toBe(true);
    expect(shouldApplyDailyLimit("external", true)).toBe(true);
  });

  it("applies to internal flows only when the user opted limits in", () => {
    expect(shouldApplyDailyLimit("internal", false)).toBe(false);
    expect(shouldApplyDailyLimit("internal", true)).toBe(true);
  });

  it("internal scope is exempt when applyLimitsInternal is off, even over limit", () => {
    expect(
      checkSpendLimit({
        amountUnits: U("500"),
        remainingUnits: U("10"),
        scope: "internal",
        applyLimitsInternal: false,
      }),
    ).toBe(false);
    expect(
      checkSpendLimit({
        amountUnits: U("500"),
        remainingUnits: U("10"),
        scope: "internal",
        applyLimitsInternal: true,
      }),
    ).toBe(true);
  });
});

describe("formatUsdcFloor, clean limit copy", () => {
  it("floors to 2 decimals and groups thousands, never a 6-decimal tail", () => {
    expect(formatUsdcFloor(U("44.826206"))).toBe("44.82");
    expect(formatUsdcFloor(U("10000"))).toBe("10,000");
    expect(formatUsdcFloor(U("44.999"))).toBe("44.99");
    expect(formatUsdcFloor(0n)).toBe("0");
    expect(formatUsdcFloor(U("200"))).toBe("200");
  });

  it("keeps sub-cent dust real instead of reading as 0", () => {
    expect(formatUsdcFloor(U("0.0034"))).toBe("0.0034");
  });
});

describe("instant limit guard wiring, zero keystroke network calls", () => {
  const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

  it("every outbound flow checks the cached limit before submit", () => {
    for (const rel of [
      "src/app/(app)/send/send-wizard.tsx",
      "src/features/chat/chat-pay-wizard.tsx",
      "src/components/cctp-bridge-view.tsx",
      "src/features/gateway/components/gateway-deposit-form.tsx",
      "src/features/gateway/components/gateway-claim-form.tsx",
    ]) {
      const file = src(rel);
      expect(file, `${rel} uses the shared settings cache`).toContain("useSpendSettings");
      expect(file, `${rel} computes an over-limit flag`).toMatch(/isOverDailyLimit|isCryptoOverDailyLimit/);
      expect(file, `${rel} renders the floating limit card`).toContain("<SpendLimitAlert");
    }
  });

  it("chat pay gates the quote fetch and the CTA on the cached check", () => {
    const file = src("src/features/chat/chat-pay-wizard.tsx");
    expect(file).toContain("!isOverDailyLimit");
    expect(file).toContain("checkSpendLimit");
    expect(file).toContain("isOverDailyLimit ||");
    // The amount input's onChange must never fetch, the guard reads cached state only.
    expect(file).not.toMatch(/onChange=\{[^}]*fetch\(/);
  });

  it("the settings cache fetches once, dedupes in-flight, and reloads only on events", () => {
    const api = src("src/lib/api/use-api.ts");
    expect(api).toContain("apiInflight");
    const hook = src("src/lib/use-spend-settings.ts");
    expect(hook).toContain("fazer:settings-updated");
    expect(hook).not.toContain("setInterval");
  });
});

describe("remainingAllowance (use-spend-settings math)", () => {
  const limit = U("50000");

  it("0.05 USDC against a 50,000 limit with nothing spent is not over", () => {
    const { spentTodayUnits, remainingUnits } = remainingAllowance(limit, "0");
    expect(spentTodayUnits).toBe(0n);
    expect(remainingUnits).toBe(limit);
    expect(checkSpendLimit({ amountUnits: U("0.05"), remainingUnits })).toBe(false);
    expect(formatUsdcFloor(remainingUnits)).toBe("50,000");
  });

  it("passes at the exact remaining boundary and trips one unit above", () => {
    const { remainingUnits } = remainingAllowance(limit, "49999.95");
    expect(remainingUnits).toBe(U("0.05"));
    expect(checkSpendLimit({ amountUnits: U("0.05"), remainingUnits })).toBe(false);
    expect(checkSpendLimit({ amountUnits: U("0.050001"), remainingUnits })).toBe(true);
  });

  it("treats a missing or empty spentToday as 0, never NaN", () => {
    expect(remainingAllowance(limit, undefined).remainingUnits).toBe(limit);
    expect(remainingAllowance(limit, "").remainingUnits).toBe(limit);
  });

  it("keeps a genuine overage at 0 remaining", () => {
    expect(remainingAllowance(limit, "50000").remainingUnits).toBe(0n);
    expect(remainingAllowance(limit, "60000").remainingUnits).toBe(0n);
  });

  it("round-trips server decimals (no comma formatting reaches parseUsdc)", () => {
    expect(parseUsdc(formatUsdc(U("50000")))).toBe(U("50000"));
    expect(parseUsdc(formatUsdc(U("1234.5")))).toBe(U("1234.5"));
    expect(formatUsdcFloor(U("1234.5"))).toBe("1,234.50");
  });
});

describe("/api/settings network mode", () => {
  it("passes the request network mode to getTodaySpentUnits on GET and PUT", () => {
    const src = readFileSync(resolve(__dirname, "../app/api/settings/route.ts"), "utf8");
    expect(src).toContain("networkModeFromRequest");
    const bare = src.match(/getTodaySpentUnits\(/g) ?? [];
    const withMode = src.match(/getTodaySpentUnits\(db\(\), user\.id, new Date\(\), networkModeFromRequest\(request\)\)/g) ?? [];
    expect(bare.length).toBeGreaterThanOrEqual(2);
    expect(withMode).toHaveLength(bare.length);
  });
});
