import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { hashPassword } from "better-auth/crypto";
import { resolveDeleteVerificationMode } from "@/app/(app)/settings/delete-account-wizard";
import { applyPinKey, pinDotClass } from "@/components/pin-pad";
import { ApiError } from "@/lib/api/client";
import type { ApprovalsResponse } from "@/lib/api/contract";
import type { Remote } from "@/lib/api/use-api";
import { formatCooldownRemaining, hashPin, lockMinutes, MAX_TRIES, PIN_RESET_COOLDOWN_MS, verifyStoredSecret } from "./approval-password";
import { renderPinResetCooldownAlertEmail } from "./email-templates";
import { spendFailureResponse } from "./outbound-spend";
import { isPinHash, isSixDigitPin, PIN_HASH_PREFIX, pinProblem } from "./pin-rules";
import { sendErrorResponse } from "./send-errors";

describe("6-Digit Payment PIN rules & weak-PIN blocklist", () => {
  it("rejects non-6-digit inputs", () => {
    expect(isSixDigitPin("12345")).toBe(false);
    expect(isSixDigitPin("1234567")).toBe(false);
    expect(isSixDigitPin("12345a")).toBe(false);
    expect(pinProblem("12345")).toContain("6 digits");
  });

  it("rejects trivial, repeated, and sequential weak PINs", () => {
    for (const weak of ["000000", "111111", "999999", "123456", "654321", "012345", "987654", "121212", "112233"]) {
      expect(pinProblem(weak), `${weak} should be rejected`).not.toBeNull();
    }
  });

  it("accepts strong 6-digit PINs", () => {
    for (const strong of ["482910", "739204", "851936", "294017"]) {
      expect(pinProblem(strong), `${strong} should be accepted`).toBeNull();
    }
  });
});

describe("Payment PIN hashing, migration separation, and 5-attempt lockout", () => {
  it("prefixes PIN hashes with pin:v1:, verifies PINs, and distinguishes them from legacy passwords", async () => {
    const legacyHash = await hashPassword("correct horse battery staple");
    const pinHash = await hashPin("482910");

    expect(isPinHash(legacyHash)).toBe(false);
    expect(isPinHash(pinHash)).toBe(true);
    expect(pinHash.startsWith(PIN_HASH_PREFIX)).toBe(true);
    expect(pinHash).not.toContain("482910");

    expect(await verifyStoredSecret("482910", pinHash)).toBe(true);
    expect(await verifyStoredSecret("739204", pinHash)).toBe(false);
    // Once migrated to PIN, the old legacy password string fails verification against the new PIN hash
    expect(await verifyStoredSecret("correct horse battery staple", pinHash)).toBe(false);
    // Legacy password still verifies against a legacy hash
    expect(await verifyStoredSecret("correct horse battery staple", legacyHash)).toBe(true);
  });

  it("enforces 5-attempt lockout with a 15-minute initial cooldown", () => {
    expect(MAX_TRIES).toBe(5);
    expect(lockMinutes(1)).toBeNull();
    expect(lockMinutes(4)).toBeNull();
    expect(lockMinutes(5)).toBe(15);
    expect(lockMinutes(10)).toBe(60);
  });
});

describe("PinPad key reducer", () => {
  it("accepts digits up to 6, handles Backspace, and ignores non-digits", () => {
    let v = "";
    for (const k of ["4", "8", "a", ".", "2", "9", "1", "0", "7"]) {
      v = applyPinKey(v, k);
    }
    expect(v).toBe("482910");
    expect(applyPinKey(v, "Backspace")).toBe("48291");
    expect(applyPinKey("48291", "backspace")).toBe("4829");
  });
});

describe("PinPad dot indicators", () => {
  it("dots reflect only digits typed - an error never paints six red dots on an empty PIN", () => {
    expect(pinDotClass(null, false)).toBe("bg-muted-foreground/25 dark:bg-white/20 scale-100");
    expect(pinDotClass(null, true)).toBe("bg-foreground scale-110");
    // Error with digits still entered: only those dots go red.
    expect(pinDotClass("The passkey check didn't work.", true)).toBe("bg-destructive scale-100");
    // Error with cleared/empty PIN: neutral dots, the shake + message carry the feedback -
    // the numpad stays visually unlocked and ready to type again.
    expect(pinDotClass("The passkey check didn't work.", false)).toBe(
      "bg-muted-foreground/25 dark:bg-white/20 scale-100",
    );
  });
});

describe("Bridge verification unified on the Smart-Default sheet", () => {
  const ctx = readFileSync(resolve(process.cwd(), "src/lib/bridge-context.tsx"), "utf8");
  const modal = readFileSync(resolve(process.cwd(), "src/components/mfa-step-up-modal.tsx"), "utf8");

  it("the non-framed burn approves through the canonical MFA step-up sheet, not the cramped combo prompt", () => {
    // A consumed stepUpToken satisfies the spend approval (verifiedMfaMethod) - the same sheet
    // as Confirm Transfer handles passkey / TOTP / PIN, one focused view at a time.
    const normalBranch = ctx.slice(ctx.indexOf("} else {"));
    expect(normalBranch).toContain('requestMfaStepUp("bridge", "Confirm Bridge")');
    expect(normalBranch).toContain("ApprovalStopped");
    // The legacy passkey-assertion approver only survives for the framed passkeyOnly path.
    const framedBranch = ctx.slice(ctx.indexOf("if (onAnotherSite)"), ctx.indexOf("} else {"));
    expect(framedBranch).toContain("bridgeApprover.run");
    expect(normalBranch).not.toContain("bridgeApprover.run");
  });

  it("the shared sheet shows one task per screen and clears a wrong PIN back to a live numpad", () => {
    expect(modal).toContain("initialMfaMethodView");
    expect(modal).toContain("Verify another way");
    expect(modal).toContain("Try Passkey again");
    // Wrong PIN: error surfaces, pin clears immediately, busy releases - never a locked red pad.
    expect(modal).toContain('setError(body?.error?.message ?? "Incorrect PIN. Try again.")');
    expect(modal).toContain('setPin("")');
    expect(modal).toContain("disabled={busy}");
    // Passkey + PIN numpad are never on screen together: pin view owns its block exclusively.
    expect(modal).toContain('view === "pin" ? (');
    expect(modal).not.toMatch(/view === "pin"[\s\S]{0,200}view === "passkey" \? \(/);
  });

  it("own-wallet self-bridge executes directly with zero auth friction; Send uses the same unified Smart-Default sheet", () => {
    expect(ctx).toContain("if (!isInternalBridge && !onAnotherSite)");
    const sendWizard = readFileSync(resolve(process.cwd(), "src/app/(app)/send/send-wizard.tsx"), "utf8");
    expect(sendWizard).toContain("runWithTier2Verification");
    expect(sendWizard).toContain('requestMfaStepUp("send", "Confirm Transfer", stepUpOpts)');
    expect(sendWizard).toContain("OutboundCooldownBanner");
    const bridgeView = readFileSync(resolve(process.cwd(), "src/components/cctp-bridge-view.tsx"), "utf8");
    expect(bridgeView).toContain("isExternalWallet ? <OutboundCooldownBanner /> : null");
  });
});

describe("24-Hour Outbound Cooldown on Payment PIN Reset", () => {
  it("computes 24h cooldown constant, formats remaining duration, and renders security alert email", () => {
    expect(PIN_RESET_COOLDOWN_MS).toBe(24 * 60 * 60 * 1000);

    const now = new Date("2026-11-26T10:00:00Z");
    expect(formatCooldownRemaining(new Date("2026-11-27T09:45:00Z"), now)).toBe("23h 45m");
    expect(formatCooldownRemaining(new Date("2026-11-26T12:00:00Z"), now)).toBe("2 hours");
    expect(formatCooldownRemaining(new Date("2026-11-26T10:15:00Z"), now)).toBe("15 minutes");

    const email = renderPinResetCooldownAlertEmail({ cooldownHours: 24 });
    expect(email.subject).toContain("24h");
    expect(email.html).toContain("24-Hour Outbound Transfer Cooldown Active");
    expect(email.text).toContain("paused for 24 hours");
  });

  it("returns 403 OUTBOUND_COOLDOWN with remaining time for blocked Tier 2 transfers and sends", async () => {
    const now = new Date("2026-11-26T10:00:00Z");
    const cooldownUntil = new Date("2026-11-27T08:30:00Z");

    const res1 = spendFailureResponse({ ok: false, reason: "outbound_cooldown", cooldownUntil }, now);
    expect(res1.status).toBe(403);
    const body1 = (await res1.json()) as { error: { code: string; message: string } };
    expect(body1.error.code).toBe("OUTBOUND_COOLDOWN");
    expect(body1.error.message).toContain("22h 30m");
    expect(body1.error.message).toContain("Self-moves and incoming claims are still available");

    const res2 = sendErrorResponse({ ok: false, reason: "outbound_cooldown", cooldownUntil });
    expect(res2.status).toBe(403);
    const body2 = (await res2.json()) as { error: { code: string; message: string } };
    expect(body2.error.code).toBe("OUTBOUND_COOLDOWN");
    expect(body2.error.message).toContain("Payment PIN reset");
  });

  it("enforces cooldown only on Tier 2 external transfers while keeping Tier 1 internal self-moves zero-friction", () => {
    const spendSrc = readFileSync(resolve(process.cwd(), "src/lib/outbound-spend.ts"), "utf8");
    expect(spendSrc).toContain('if (p.scope === "external")');
    expect(spendSrc).toContain("getActiveOutboundCooldown");
    expect(spendSrc).toContain('p.scope === "external" ? decision.needsPasskey || p.alwaysPasskey : Boolean(p.alwaysPasskey)');

    const pinSrc = readFileSync(resolve(process.cwd(), "src/lib/payment-pin.ts"), "utf8");
    expect(pinSrc).toContain("const outboundCooldownUntil = new Date(now.getTime() + PIN_RESET_COOLDOWN_MS)");
    expect(pinSrc).toContain("sendPinResetCooldownAlertEmail");
    expect(pinSrc).toContain("Payment PIN Reset - 24h Transfer Cooldown");
  });
});

describe("Onboarding, Settings PIN management & Migration wiring", () => {
  it("implements 3-step onboarding (Wallet -> 6-Digit PIN -> Passkey) with no legacy password form", () => {
    const src = readFileSync(resolve(process.cwd(), "src/app/setup/setup-flow.tsx"), "utf8");
    expect(src).toContain("OnboardingProgress");
    expect(src).toContain("New PIN");
    expect(src).toContain("Re-enter Again");
    expect(src).toContain("Enable Passkey");
    expect(src).toContain("Skip for now");
    expect(src).toContain("/api/pin");
    expect(src).not.toContain("NewPasswordForm");
  });

  it("wires Settings Migrate to PIN, Change PIN, and Reset PIN flows cleanly", () => {
    const rowSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/settings/password.tsx"), "utf8");
    expect(rowSrc).toContain("Migrate to PIN code");
    expect(rowSrc).toContain("Change PIN");
    expect(rowSrc).toContain("Reset PIN");
    expect(rowSrc).toContain("PinManagementSheet");

    const sheetSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/settings/pin-management-sheet.tsx"), "utf8");
    expect(sheetSrc).toContain("Current PIN");
    expect(sheetSrc).toContain("New PIN");
    expect(sheetSrc).toContain("Re-enter Again");
    expect(sheetSrc).toContain("/api/pin/verify");
    expect(sheetSrc).toContain("/api/pin/migrate");
    expect(sheetSrc).toContain("/api/pin/reset");
    expect(sheetSrc).not.toContain("<hr");
  });

  it("wipes legacy securityPasswordHash atomically when storing/migrating to PIN", () => {
    const storeSrc = readFileSync(resolve(process.cwd(), "src/lib/approval-password.ts"), "utf8");
    expect(storeSrc).toContain("securityPasswordHash: null");
    expect(storeSrc).toContain("securityPasswordSetAt: null");
  });

  it("never falls back to legacy password UI in DeleteAccountWizard when /api/approvals is loading or failed", () => {
    const loading: Remote<ApprovalsResponse> = { status: "loading" };
    const failed: Remote<ApprovalsResponse> = {
      status: "failed",
      error: new ApiError(500, "INTERNAL", "boom"),
    };
    const stalePassword: Remote<ApprovalsResponse> = {
      status: "ready",
      refreshing: false,
      data: {
        password: { set: true, kind: "password", lockedUntil: null, resetAfter: null },
        pin: false,
        passkeys: 0,
      },
    };
    const pinReady: Remote<ApprovalsResponse> = {
      status: "ready",
      refreshing: false,
      data: {
        password: { set: true, kind: "pin", lockedUntil: null, resetAfter: null },
        pin: true,
        passkeys: 0,
      },
    };

    // Live delete-check approvalKind="pin" wins even if /api/approvals failed, is loading, or is stale.
    expect(resolveDeleteVerificationMode("pin", loading)).toBe("pin");
    expect(resolveDeleteVerificationMode("pin", failed)).toBe("pin");
    expect(resolveDeleteVerificationMode("pin", stalePassword)).toBe("pin");

    // Without delete-check approvalKind, loading/failed never silently render "password".
    expect(resolveDeleteVerificationMode(undefined, loading)).toBe("loading");
    expect(resolveDeleteVerificationMode(undefined, failed)).toBe("failed");
    expect(resolveDeleteVerificationMode(undefined, pinReady)).toBe("pin");
    expect(resolveDeleteVerificationMode(undefined, stalePassword)).toBe("password");
    expect(resolveDeleteVerificationMode(null, stalePassword)).toBe("unset");

    const deleteCheckSrc = readFileSync(resolve(process.cwd(), "src/app/api/account/delete-check/route.ts"), "utf8");
    expect(deleteCheckSrc).toContain("approvalKind");
  });
});
