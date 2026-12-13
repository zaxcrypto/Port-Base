import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { actionHash, stepUpActionFromRequest } from "./step-up";

const src = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("Batch 2A: 2FA enrollment escalation guards", () => {
  const route = src("src/app/api/auth/2fa/enroll/complete/route.ts");

  it("enrollment completion demands the existing payment credential, never TOTP, with a fresh-sign-in floor", () => {
    // The exact action the approval binds: passkeys sign two-factor-setup, so an approval captured
    // for a payment or a password change can never be replayed into enrollment.
    expect(route).toContain('action: { type: "two_factor_setup" }');
    expect(route).toContain("approvalStatus");
    expect(route).toContain("verifyApproval");
    // Accounts with no payment credential at all need a Google sign-in from the last 24 hours.
    expect(route).toContain("FRESH_SIGN_IN_REQUIRED");
    expect(route).toContain("ENROLL_FRESH_SIGN_IN_MS = 24 * 60 * 60 * 1000");
    // Telegram-minted sessions never count as fresh Google sign-ins.
    expect(route).toContain("viaTelegram");
  });

  it("already-enabled accounts are refused with 409 before anything can be overwritten", () => {
    expect(route).toContain('result.reason === "already_enabled"');
    expect(route).toContain('apiError(409, "CONFLICT"');
    const mfaSrc = src("src/lib/mfa.ts");
    expect(mfaSrc).toContain('reason: "already_enabled"');
    expect(mfaSrc).toContain("if (mfa?.enabled)");
  });

  it("the email-code PIN-reset window closes enrollment server-side", () => {
    expect(route).toContain("isPinResetEnrollmentRestricted");
    const startRoute = src("src/app/api/auth/2fa/enroll/totp/start/route.ts");
    expect(startRoute).toContain("isPinResetEnrollmentRestricted");
  });

  it("the enrollment wizard runs the completion through the exact-action approval prompt", () => {
    const wizard = src("src/features/profile/two-factor-wizard.tsx");
    expect(wizard).toContain('approver.run({ type: "two_factor_setup" }');
    expect(wizard).toContain("passkeyAssertion: approval.passkeyAssertion");
    expect(wizard).toContain("approvalPassword: approval.password");
    // The proof never carries a TOTP code: the authenticator being enrolled cannot vouch for itself.
    expect(wizard).not.toContain("approvalTotp");
  });
});

describe("Batch 2A: passkey and 2SV enrollment restriction after email-code PIN reset", () => {
  it("the passkey grant route refuses while the restriction window is open", () => {
    const grant = src("src/app/api/passkey/grant/route.ts");
    expect(grant).toContain("isPinResetEnrollmentRestricted");
    expect(grant).toContain("Passkey changes are paused for 24 hours");
  });

  it("Better Auth's passkey write guard re-checks the restriction inside the grant window", () => {
    const authSrc = src("src/lib/auth.ts");
    expect(authSrc).toContain("isPinResetEnrollmentRestricted(database, userId)");
    expect(authSrc).toContain("PIN_RESET_COOLDOWN");
  });

  it("2SV setup and re-link both refuse while the restriction window is open", () => {
    const setup = src("src/app/api/auth/2sv/setup/start/route.ts");
    expect(setup).toContain("isPinResetEnrollmentRestricted");
    const relink = src("src/app/api/auth/2sv/relink/start/route.ts");
    expect(relink).toContain("isPinResetEnrollmentRestricted");
  });

  it("the restriction marker is written only for email-OTP resets, passkey resets stay exempt", () => {
    const pin = src("src/lib/payment-pin.ts");
    expect(pin).toContain("verifiedByEmailOtp");
    expect(pin).toContain("markPinResetEnrollmentRestriction");
    // The marker write sits behind the OTP-verified branch, never the passkey one.
    const markerIdx = pin.indexOf("markPinResetEnrollmentRestriction(db, p.userId, now)");
    const guardIdx = pin.indexOf("if (verifiedByEmailOtp)");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(markerIdx).toBeGreaterThan(guardIdx);
  });
});

describe("Batch 2A: TMA handoff freshness", () => {
  it("refuses stale or Telegram-only browser sessions at handoff completion", () => {
    const route = src("src/app/api/auth/tma/complete/route.ts");
    expect(route).toContain("TMA_COMPLETE_FRESH_SIGN_IN_MS = 15 * 60 * 1000");
    expect(route).toContain("viaTelegram");
    expect(route).toContain("session.session.createdAt");
    // The half-authenticated states (MFA / 2SV pending) cannot bind a handoff either.
    expect(route).toContain("mfaVerified");
    expect(route).toContain("twoStepVerified");
  });
});

describe("Batch 2A: two-factor-setup step-up action binding", () => {
  it("maps and hashes the exact action, distinct from password and passkeys actions", () => {
    const action = stepUpActionFromRequest({ type: "two_factor_setup" }, "mainnet");
    expect(action).toEqual({ type: "two_factor_setup" });
    const hash = actionHash(action);
    expect(hash).not.toBe(actionHash({ type: "password" }));
    expect(hash).not.toBe(actionHash({ type: "passkeys" }));
    expect(hash).not.toBe(actionHash({ type: "two_step_setup" }));
    // Deterministic: the same action always hashes the same, so client and server agree.
    expect(actionHash({ type: "two_factor_setup" })).toBe(hash);
  });
});

describe("Batch 2A: PIN-reset OTP brute-force ceiling", () => {
  it("counts wrong guesses inside the row lock and destroys the code at the fifth", () => {
    const lib = src("src/lib/approval-password.ts");
    expect(lib).toContain("PIN_RESET_OTP_MAX_GUESSES = 5");
    expect(lib).toContain("failures + 1 >= PIN_RESET_OTP_MAX_GUESSES");
    // Destruction is a delete, not a soft flag: no further guessing inside the validity window.
    expect(lib).toContain("await tx.delete(verifications).where(eq(verifications.id, row.id))");
  });
});
