import { describe, expect, it } from "vitest";
import {
  initialMfaMethodView,
  resolveEnrolledMfaMethods,
  type ActiveMfaMethod,
} from "./use-two-factor-status";

const multi = (list: ActiveMfaMethod[]) => list.length >= 2;

describe("resolveEnrolledMfaMethods + initialMfaMethodView (smart-default 2FA UX)", () => {
  it("passkey + password enabled -> defaults straight into passkey and offers 'Verify another way'", () => {
    const list = resolveEnrolledMfaMethods({ passkey: true, totp: false, password: true }, true);
    expect(list).toEqual(["passkey", "password"]);
    expect(initialMfaMethodView(list)).toBe("passkey");
    expect(multi(list)).toBe(true);
  });

  it("only password enabled -> defaults straight into password and hides 'Verify another way'", () => {
    const list = resolveEnrolledMfaMethods({ passkey: false, totp: false, password: true }, true);
    expect(list).toEqual(["password"]);
    expect(initialMfaMethodView(list)).toBe("password");
    expect(multi(list)).toBe(false);
  });

  it("totp + password (no passkey) -> defaults into Google Authenticator with fallback link", () => {
    const list = resolveEnrolledMfaMethods({ passkey: false, totp: true, password: true }, true);
    expect(list).toEqual(["totp", "password"]);
    expect(initialMfaMethodView(list)).toBe("totp");
    expect(multi(list)).toBe(true);
  });

  it("all three methods -> passkey wins the smart default and every method stays choosable", () => {
    const list = resolveEnrolledMfaMethods({ passkey: true, totp: true, password: true }, true);
    expect(initialMfaMethodView(list)).toBe("passkey");
    // 'Verify another way' opens the chooser, which renders one row per enrolled method.
    expect(list).toEqual(["passkey", "totp", "password"]);
  });

  it("passkey enrolled but platform WebAuthn unsupported -> falls through to totp", () => {
    const list = resolveEnrolledMfaMethods({ passkey: true, totp: true, password: true }, false);
    expect(list).toEqual(["totp", "password"]);
    expect(initialMfaMethodView(list)).toBe("totp");
  });

  it("passkey + 6-digit PIN enabled -> defaults straight into passkey and offers 'Verify another way'", () => {
    const list = resolveEnrolledMfaMethods({ passkey: true, totp: false, pin: true, password: false }, true);
    expect(list).toEqual(["passkey", "pin"]);
    expect(initialMfaMethodView(list)).toBe("passkey");
    expect(multi(list)).toBe(true);
  });

  it("only 6-digit PIN enabled -> defaults straight into PIN pad and hides 'Verify another way'", () => {
    const list = resolveEnrolledMfaMethods({ passkey: false, totp: false, pin: true, password: false }, true);
    expect(list).toEqual(["pin"]);
    expect(initialMfaMethodView(list)).toBe("pin");
    expect(multi(list)).toBe(false);
  });

  it("once migrated to PIN, legacy password is suppressed even if flag lingers", () => {
    const list = resolveEnrolledMfaMethods({ passkey: false, totp: true, pin: true, password: true }, true);
    expect(list).toEqual(["totp", "pin"]);
    expect(list).not.toContain("password");
    expect(initialMfaMethodView(list)).toBe("totp");
  });

  it("unhydrated list stays on loading; zero usable methods maps to the empty fallback", () => {
    expect(initialMfaMethodView(null)).toBe("loading");
    const list = resolveEnrolledMfaMethods({ passkey: false, totp: false, password: false }, true);
    expect(initialMfaMethodView(list)).toBe("empty");
  });

  it("excludes Google Authenticator (TOTP) from Tier 2 outbound scopes while preserving it for Tier 3 account security", async () => {
    const { resolveStepUpMethodsForScope } = await import("./use-two-factor-status");
    const allEnrolled = { passkey: true, totp: true, pin: true, password: false };

    // Tier 2 outbound payments: Passkey -> 6-Digit PIN ONLY (no Google Authenticator)
    for (const scope of ["send", "bridge", "gateway"]) {
      expect(resolveStepUpMethodsForScope(allEnrolled, true, scope)).toEqual(["passkey", "pin"]);
      expect(resolveStepUpMethodsForScope(allEnrolled, false, scope)).toEqual(["pin"]);
    }

    // Tier 3 account security: Google Authenticator stays available
    for (const scope of ["settings", "security", "2fa_manage"]) {
      expect(resolveStepUpMethodsForScope(allEnrolled, true, scope)).toEqual(["passkey", "totp", "pin"]);
      expect(resolveStepUpMethodsForScope(allEnrolled, false, scope)).toEqual(["totp", "pin"]);
    }
  });
});
