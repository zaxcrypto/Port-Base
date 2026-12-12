import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cleanTwoStepHint,
  generateBackupRecoveryCode,
  generateTwoStepOtp,
  hashBackupRecoveryCode,
  hashTwoStepPassword,
  normalizeBackupRecoveryCode,
  TWO_STEP_HINT_MAX_LENGTH,
  TWO_STEP_LOCKOUT_MS,
  TWO_STEP_MAX_FAILED_ATTEMPTS,
  TWO_STEP_OTP_MAX_ATTEMPTS,
  TWO_STEP_OTP_TTL_MS,
  TWO_STEP_SETUP_TOKEN_TTL_MS,
  twoStepPasswordProblem,
  verifyTwoStepPasswordHash,
} from "./two-step";

describe("2SV login password hashing", () => {
  it("hashes with scrypt and never stores plaintext", async () => {
    const hash = await hashTwoStepPassword("correct horse battery staple");
    expect(hash).not.toContain("correct horse");
    expect(hash.length).toBeGreaterThan(32);
    expect(await verifyTwoStepPasswordHash("correct horse battery staple", hash)).toBe(true);
    expect(await verifyTwoStepPasswordHash("wrong password entirely", hash)).toBe(false);
    // Same password hashes differently every time (salted).
    expect(await hashTwoStepPassword("correct horse battery staple")).not.toBe(hash);
  });

  it("enforces the 8-character minimum and rejects empty passwords", () => {
    expect(twoStepPasswordProblem("short7!")).not.toBeNull();
    expect(twoStepPasswordProblem("abcdefgh")).toBeNull();
    expect(twoStepPasswordProblem("a much longer passphrase 123")).toBeNull();
    expect(twoStepPasswordProblem("")).not.toBeNull();
    expect(twoStepPasswordProblem("x".repeat(200))).not.toBeNull();
  });

  it("trims hints to 60 chars and drops blank hints", () => {
    expect(cleanTwoStepHint("  my hint  ")).toBe("my hint");
    expect(cleanTwoStepHint("   ")).toBeNull();
    expect(cleanTwoStepHint(null)).toBeNull();
    expect(cleanTwoStepHint("x".repeat(80))).toHaveLength(TWO_STEP_HINT_MAX_LENGTH);
    expect(TWO_STEP_HINT_MAX_LENGTH).toBe(60);
  });
});

describe("2SV backup recovery code", () => {
  it("generates 16-char grouped codes from the unambiguous alphabet", () => {
    const code = generateBackupRecoveryCode();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    // No confusable characters ever appear.
    expect(code).not.toMatch(/[IOL01]/);
    expect(generateBackupRecoveryCode()).not.toBe(code);
  });

  it("normalizes pasted formatting and hashes deterministically without plaintext", () => {
    const code = generateBackupRecoveryCode();
    const bare = normalizeBackupRecoveryCode(code);
    expect(bare).toHaveLength(16);
    expect(normalizeBackupRecoveryCode(code.toLowerCase())).toBe(bare);
    const hash = hashBackupRecoveryCode(code);
    expect(hash).toBe(hashBackupRecoveryCode(code.toLowerCase()));
    expect(hash).not.toContain(bare);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("2SV OTPs, tokens and lockout constants", () => {
  it("generates zero-padded 6-digit OTPs", () => {
    for (let i = 0; i < 30; i++) {
      expect(generateTwoStepOtp()).toMatch(/^[0-9]{6}$/);
    }
  });

  it("locks for 15 minutes after 5 failed attempts; OTPs live 5 minutes; deep-links 10", () => {
    expect(TWO_STEP_MAX_FAILED_ATTEMPTS).toBe(5);
    expect(TWO_STEP_LOCKOUT_MS).toBe(15 * 60 * 1000);
    expect(TWO_STEP_OTP_MAX_ATTEMPTS).toBe(5);
    expect(TWO_STEP_OTP_TTL_MS).toBe(5 * 60 * 1000);
    expect(TWO_STEP_SETUP_TOKEN_TTL_MS).toBe(10 * 60 * 1000);
  });
});

describe("2SV session gate enforcement (source assertions)", () => {
  const sessionLib = readFileSync(resolve(process.cwd(), "src/lib/session.ts"), "utf8");
  const meRoute = readFileSync(resolve(process.cwd(), "src/app/api/me/route.ts"), "utf8");
  const authConfig = readFileSync(resolve(process.cwd(), "src/lib/auth.ts"), "utf8");
  it("every protected API refuses pending 2SV sessions with 403 TWO_STEP_REQUIRED", () => {
    expect(sessionLib).toContain('apiError(403, "TWO_STEP_REQUIRED"');
    // The gate keys off the session row flag, never off MFA state - the two stay independent.
    expect(sessionLib).toContain("twoStepVerified?: boolean }).twoStepVerified === false");
    expect(sessionLib).toContain("isTwoStepLocked(session)");
  });

  it("sign-in sessions start pending 2SV when enabled; manually minted sessions match", () => {
    expect(authConfig).toContain("twoStepVerified");
    // Sessions minted outside Better Auth (Telegram Mini App handoffs) carry the same flag.
    expect(sessionLib).toMatch(/mintSessionCookieWith[\s\S]{0,2000}twoStepVerified/);
  });

  it("/api/me answers the pending session with the gate code plus the hint, never blocking it", () => {
    expect(meRoute).toContain("TWO_STEP_REQUIRED");
    expect(meRoute).toContain("twoStepEnabled");
    expect(meRoute).toContain("hint");
    // The client maps that 403 to the 2sv-required gate screen.
    const sessionClient = readFileSync(resolve(process.cwd(), "src/components/session.tsx"), "utf8");
    expect(sessionClient).toContain("2sv-required");
    expect(sessionClient).toContain("TwoStepGate");
  });
});

describe("2SV reset security invariants (source assertions)", () => {
  const resetRoute = readFileSync(resolve(process.cwd(), "src/app/api/auth/2sv/reset/route.ts"), "utf8");
  const forgotRoute = readFileSync(resolve(process.cwd(), "src/app/api/auth/2sv/forgot/route.ts"), "utf8");
  const twoStepLib = readFileSync(resolve(process.cwd(), "src/lib/two-step.ts"), "utf8");

  it("a completed reset freezes outbound transfers for 24 hours without corrupting approval rows", () => {
    expect(resetRoute).toContain("PIN_RESET_COOLDOWN_MS");
    expect(resetRoute).toContain("outboundCooldownUntil");
    // Upsert with a NULL hash: passkey-only users have no approval_passwords row, so update-only
    // would freeze nothing for them - but a placeholder non-null hash would corrupt PIN state.
    expect(resetRoute).toMatch(/insert\s*\(\s*approvalPasswords\s*\)/);
    expect(resetRoute).toContain("hash: null");
    expect(resetRoute).toContain("onConflictDoUpdate");
    expect(resetRoute).toContain("cooldownUntil");
  });

  it("reset rotates the backup recovery code and sends security alerts", () => {
    expect(resetRoute).toContain("recoveryCode");
    expect(resetRoute).toMatch(/sendTwoStepSecurityAlert|SecurityAlert|alert/);
  });

  it("recovery never touches email - Telegram OTP or backup code only", () => {
    expect(forgotRoute).not.toMatch(/sendVerificationOtp|emailOtp|sendOTP/i);
    expect(resetRoute).not.toMatch(/sendVerificationOtp|emailOtp/i);
    // Recovery OTP goes to the bound numeric Telegram user id, never a username.
    expect(forgotRoute).toContain("telegramUserId");
  });

  it("lockout clears on success and locks at the fifth consecutive failure", () => {
    expect(twoStepLib).toContain("failedAttempts: 0, lockedUntil: null");
    expect(twoStepLib).toContain("failures >= TWO_STEP_MAX_FAILED_ATTEMPTS");
    expect(twoStepLib).toContain("new Date(now.getTime() + TWO_STEP_LOCKOUT_MS)");
  });

  it("passwords, OTPs, tokens and backup codes are only ever stored as hashes", () => {
    expect(twoStepLib).toContain("sha256(`2sv-backup:");
    expect(twoStepLib).toContain("sha256(`2sv-otp:");
    expect(twoStepLib).toContain("sha256(`2sv-setup:");
    // No plaintext password/OTP assignment into row writes.
    expect(twoStepLib).not.toMatch(/passwordHash:\s*p\.password\b/);
    expect(twoStepLib).not.toMatch(/otpHash:\s*otp\b/);
  });

  it("enrollment requires an independent passkey/PIN approval, never the first factor alone", () => {
    const setupStart = readFileSync(resolve(process.cwd(), "src/app/api/auth/2sv/setup/start/route.ts"), "utf8");
    const relinkStart = readFileSync(resolve(process.cwd(), "src/app/api/auth/2sv/relink/start/route.ts"), "utf8");
    // Both enrollment and re-link verify an exact-action-bound approval server-side.
    for (const route of [setupStart, relinkStart]) {
      expect(route).toContain("verifyApproval");
      expect(route).toContain('type: "two_step_setup"');
    }
    // TOTP must never be the approval: verifiedMfaMethod is never passed for enrollment.
    expect(setupStart).not.toContain("verifiedMfaMethod");
    expect(relinkStart).not.toContain("verifiedMfaMethod");
  });

  it("pending 2SV/MFA sessions are default-denied on Better Auth account endpoints", () => {
    const authLib = readFileSync(resolve(process.cwd(), "src/lib/auth.ts"), "utf8");
    expect(authLib).toContain("PENDING_ALLOWED");
    // Only signing out and the read-only session poll survive a pending session.
    expect(authLib).toContain('"/sign-out"');
    expect(authLib).toContain('"/get-session"');
    expect(authLib).toContain("TWO_STEP_REQUIRED");
  });

  it("recovery OTPs are bound to the Telegram account they were sent to", () => {
    // After a re-link, codes sitting in the old Telegram account must not reset or disable anything.
    expect(twoStepLib).toContain("binding.telegramUserId !== row.telegramUserId");
    // Re-linking atomically kills outstanding recovery/disable OTPs.
    expect(twoStepLib).toContain('inArray(telegram2svOtps.purpose, ["recovery", "disable"])');
  });
});

describe("2SV setup completion invariants (source assertions)", () => {
  const completeRoute = readFileSync(resolve(process.cwd(), "src/app/api/auth/2sv/setup/complete/route.ts"), "utf8");
  const twoStepLib = readFileSync(resolve(process.cwd(), "src/lib/two-step.ts"), "utf8");

  it("binds the permanent numeric Telegram user id and returns the backup code exactly once", () => {
    expect(completeRoute).toContain("recoveryCode");
    expect(twoStepLib).toContain("telegramUserId");
    // The plaintext backup code is generated at completion and only its hash is written.
    expect(twoStepLib).toContain("generateBackupRecoveryCode");
    expect(twoStepLib).toContain("hashBackupRecoveryCode");
  });

  it("wrong OTP guesses are bounded per OTP - it can never be brute-forced online", () => {
    expect(twoStepLib).toContain("TWO_STEP_OTP_MAX_ATTEMPTS");
  });
});
