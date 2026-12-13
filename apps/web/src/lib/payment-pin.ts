import { count, eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { passkeys, userMfaSettings } from "@/db/schema";
import {
  approvalStatus,
  checkPassword,
  createPinResetOtp,
  markPinResetEnrollmentRestriction,
  PIN_RESET_COOLDOWN_MS,
  storePin,
  verifyAndConsumePinResetOtp,
  type ApprovalStatus,
} from "./approval-password";
import { FIRST_PASSWORD_SIGN_IN_MS } from "./approvals";
import { renderPinResetCooldownAlertEmail, renderPinResetOtpEmail } from "./email-templates";
import { log } from "./log";
import { MFA_LOCKOUT_MS, MFA_MAX_FAILED_ATTEMPTS, verifyMfaPasswordHash } from "./mfa";
import { notifySafe } from "./notifications";
import { pinProblem } from "./pin-rules";
import { verifyStepUp, type StepUpRp } from "./step-up";

const DEFAULT_FROM = "Fazer <login@fazer.pro>";

export type PinMutationResult =
  | { ok: true; status: ApprovalStatus }
  | { ok: false; reason: "weak_pin"; message: string }
  | { ok: false; reason: "same_pin"; message: string }
  | { ok: false; reason: "already_set"; message: string }
  | { ok: false; reason: "pin_not_set"; message: string }
  | { ok: false; reason: "password_not_set"; message: string }
  | { ok: false; reason: "invalid_current"; message: string; attemptsLeft?: number }
  | { ok: false; reason: "locked"; message: string; lockedUntil: Date }
  | { ok: false; reason: "fresh_sign_in_required"; message: string }
  | { ok: false; reason: "invalid_verification"; message: string };

function lockedMessage(lockedUntil: Date, now: Date): string {
  const mins = Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 60_000));
  return `Too many incorrect attempts. Try again in ${mins} minute${mins === 1 ? "" : "s"}, or use Reset PIN.`;
}

/** Sets a new user's initial 6-digit Payment PIN during onboarding. */
export async function setInitialPin(
  db: Database,
  p: { userId: string; pin: string; signedInAt: Date; now?: Date },
): Promise<PinMutationResult> {
  const now = p.now ?? new Date();
  const problem = pinProblem(p.pin);
  if (problem) return { ok: false, reason: "weak_pin", message: problem };

  const status = await approvalStatus(db, p.userId, now);
  if (status.password) {
    return { ok: false, reason: "already_set", message: "A Payment PIN or password is already set on this account." };
  }
  if (now.getTime() - p.signedInAt.getTime() > FIRST_PASSWORD_SIGN_IN_MS) {
    return {
      ok: false,
      reason: "fresh_sign_in_required",
      message: "Sign in again to set your Payment PIN.",
    };
  }

  await storePin(db, { userId: p.userId, pin: p.pin, now });
  await notifySafe(db, {
    userId: p.userId,
    type: "security",
    title: "Payment PIN Set",
    body: "Your 6-digit Payment PIN is now active.",
    dedupeKey: `security:pin-init:${p.userId}`,
  });
  return { ok: true, status: await approvalStatus(db, p.userId, now) };
}

/** Verifies the user's current 6-digit Payment PIN (with strict 5-attempt lockout). */
export async function verifyCurrentPin(
  db: Database,
  p: { userId: string; pin: string; now?: Date },
): Promise<
  | { ok: true }
  | { ok: false; reason: "pin_not_set" | "invalid_current" | "locked"; message: string; attemptsLeft?: number; lockedUntil?: Date }
> {
  const now = p.now ?? new Date();
  const checked = await checkPassword(db, {
    userId: p.userId,
    password: p.pin,
    expectedKind: "pin",
    now,
  });
  if (checked.ok) return { ok: true };
  if (checked.reason === "password_not_set") {
    return { ok: false, reason: "pin_not_set", message: "No Payment PIN is set on this account." };
  }
  if (checked.reason === "password_locked") {
    return {
      ok: false,
      reason: "locked",
      message: lockedMessage(checked.lockedUntil, now),
      lockedUntil: checked.lockedUntil,
    };
  }
  return {
    ok: false,
    reason: "invalid_current",
    attemptsLeft: checked.attemptsLeft,
    message: `Incorrect PIN. ${checked.attemptsLeft} attempt${checked.attemptsLeft === 1 ? "" : "s"} remaining.`,
  };
}

/** Changes an existing 6-digit Payment PIN after verifying the current PIN. */
export async function changePin(
  db: Database,
  p: { userId: string; currentPin: string; newPin: string; now?: Date },
): Promise<PinMutationResult> {
  const now = p.now ?? new Date();
  const problem = pinProblem(p.newPin);
  if (problem) return { ok: false, reason: "weak_pin", message: problem };
  if (p.currentPin === p.newPin) {
    return { ok: false, reason: "same_pin", message: "New PIN must be different from your current PIN." };
  }

  const verified = await verifyCurrentPin(db, { userId: p.userId, pin: p.currentPin, now });
  if (!verified.ok) {
    if (verified.reason === "locked") {
      return { ok: false, reason: "locked", message: verified.message, lockedUntil: verified.lockedUntil! };
    }
    if (verified.reason === "pin_not_set") {
      return { ok: false, reason: "pin_not_set", message: verified.message };
    }
    return {
      ok: false,
      reason: "invalid_current",
      message: verified.message,
      attemptsLeft: verified.attemptsLeft,
    };
  }

  await storePin(db, { userId: p.userId, pin: p.newPin, now });
  await notifySafe(db, {
    userId: p.userId,
    type: "security",
    title: "Payment PIN Changed",
    body: "Your 6-digit Payment PIN was updated.",
    dedupeKey: `security:pin-changed:${p.userId}:${now.getTime()}`,
  });
  return { ok: true, status: await approvalStatus(db, p.userId, now) };
}

/**
 * Migrates a legacy Security Password account to a 6-digit Payment PIN.
 * Verifies the user's current legacy password (approval password or 2FA security password),
 * replaces it with the hashed 6-digit PIN, and IMMEDIATELY nullifies any legacy password hashes.
 */
export async function migrateLegacyPasswordToPin(
  db: Database,
  p: { userId: string; currentPassword: string; newPin: string; now?: Date },
): Promise<PinMutationResult> {
  const now = p.now ?? new Date();
  const problem = pinProblem(p.newPin);
  if (problem) return { ok: false, reason: "weak_pin", message: problem };

  const status = await approvalStatus(db, p.userId, now);
  if (status.pin) {
    return { ok: false, reason: "already_set", message: "Your account is already using a 6-digit Payment PIN." };
  }

  // Try legacy approval password first (enforces 5-attempt lockout on approval_passwords).
  let verified = false;
  if (status.kind === "password") {
    const check = await checkPassword(db, {
      userId: p.userId,
      password: p.currentPassword,
      expectedKind: "password",
      now,
    });
    if (check.ok) {
      verified = true;
    } else if (check.reason === "password_locked") {
      return {
        ok: false,
        reason: "locked",
        message: lockedMessage(check.lockedUntil, now),
        lockedUntil: check.lockedUntil,
      };
    } else if (check.reason === "password_invalid") {
      // Fall through to check if user typed their 2FA security password instead
      const [mfa] = await db
        .select({ securityPasswordHash: userMfaSettings.securityPasswordHash })
        .from(userMfaSettings)
        .where(eq(userMfaSettings.userId, p.userId))
        .limit(1);
      if (mfa?.securityPasswordHash && (await verifyMfaPasswordHash(p.currentPassword, mfa.securityPasswordHash))) {
        verified = true;
      } else {
        return {
          ok: false,
          reason: "invalid_current",
          attemptsLeft: check.attemptsLeft,
          message: `Incorrect Security Password. ${check.attemptsLeft} attempt${check.attemptsLeft === 1 ? "" : "s"} remaining.`,
        };
      }
    }
  } else {
    // No approval_passwords row: check 2FA securityPasswordHash inside a row-locked transaction
    // so 5-attempt account lockout is strictly enforced against brute-force guesses.
    const mfaCheck = await db.transaction(async (tx) => {
      const [mfa] = await tx
        .select({
          securityPasswordHash: userMfaSettings.securityPasswordHash,
          failedAttempts: userMfaSettings.failedAttempts,
          lockedUntil: userMfaSettings.lockedUntil,
        })
        .from(userMfaSettings)
        .where(eq(userMfaSettings.userId, p.userId))
        .for("update");
      if (!mfa?.securityPasswordHash) {
        return { kind: "not_set" as const };
      }
      if (mfa.lockedUntil && mfa.lockedUntil > now) {
        return { kind: "locked" as const, lockedUntil: mfa.lockedUntil };
      }
      const ok = await verifyMfaPasswordHash(p.currentPassword, mfa.securityPasswordHash);
      if (ok) {
        if (mfa.failedAttempts > 0 || mfa.lockedUntil) {
          await tx
            .update(userMfaSettings)
            .set({ failedAttempts: 0, lockedUntil: null, updatedAt: now })
            .where(eq(userMfaSettings.userId, p.userId));
        }
        return { kind: "ok" as const };
      }
      const nextFailures = mfa.failedAttempts + 1;
      const shouldLock = nextFailures >= MFA_MAX_FAILED_ATTEMPTS;
      const nextLockedUntil = shouldLock ? new Date(now.getTime() + MFA_LOCKOUT_MS) : null;
      await tx
        .update(userMfaSettings)
        .set({
          failedAttempts: shouldLock ? 0 : nextFailures,
          ...(nextLockedUntil ? { lockedUntil: nextLockedUntil } : {}),
          updatedAt: now,
        })
        .where(eq(userMfaSettings.userId, p.userId));
      return nextLockedUntil
        ? { kind: "locked" as const, lockedUntil: nextLockedUntil }
        : { kind: "invalid" as const, attemptsLeft: MFA_MAX_FAILED_ATTEMPTS - nextFailures };
    });
    if (mfaCheck.kind === "not_set") {
      return { ok: false, reason: "password_not_set", message: "No legacy Security Password found on this account." };
    }
    if (mfaCheck.kind === "locked") {
      return {
        ok: false,
        reason: "locked",
        message: lockedMessage(mfaCheck.lockedUntil, now),
        lockedUntil: mfaCheck.lockedUntil,
      };
    }
    if (mfaCheck.kind === "invalid") {
      return {
        ok: false,
        reason: "invalid_current",
        attemptsLeft: mfaCheck.attemptsLeft,
        message: `Incorrect Security Password. ${mfaCheck.attemptsLeft} attempt${mfaCheck.attemptsLeft === 1 ? "" : "s"} remaining.`,
      };
    }
    verified = true;
  }

  if (!verified) {
    return { ok: false, reason: "invalid_current", message: "Incorrect Security Password." };
  }

  // Atomically store the 6-digit PIN hash AND wipe legacy user_mfa_settings.securityPasswordHash
  await storePin(db, { userId: p.userId, pin: p.newPin, now });
  await notifySafe(db, {
    userId: p.userId,
    type: "security",
    title: "Migrated to 6-Digit Payment PIN",
    body: "Your legacy Security Password was removed and replaced with a 6-digit Payment PIN.",
    dedupeKey: `security:pin-migrated:${p.userId}:${now.getTime()}`,
  });

  return { ok: true, status: await approvalStatus(db, p.userId, now) };
}

/** Whether the user has any enrolled passkey; when true, PIN reset must go through passkey, not email OTP. */
export async function userHasPasskey(db: Database, userId: string): Promise<boolean> {
  const [row] = await db.select({ count: count() }).from(passkeys).where(eq(passkeys.userId, userId));
  return Number(row?.count ?? 0) > 0;
}

/** Sends a 6-digit PIN reset OTP to the user's verified email address via Resend. */
export async function sendPinResetOtpEmail(
  db: Database,
  p: {
    userId: string;
    email: string;
    env?: { RESEND_API_KEY?: string; EMAIL_FROM?: string };
    fetchImpl?: typeof fetch;
    now?: Date;
  },
): Promise<{ sent: true }> {
  const env = p.env ?? { RESEND_API_KEY: process.env.RESEND_API_KEY, EMAIL_FROM: process.env.EMAIL_FROM };
  if (!env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not set");

  const code = await createPinResetOtp(db, p.userId, p.now);
  const rendered = renderPinResetOtpEmail({ otp: code, expiresMinutes: 10 });
  const fetchImpl = p.fetchImpl ?? fetch;

  const res = await fetchImpl("https://api.resend.com/emails", {
    signal: AbortSignal.timeout(10_000),
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM || DEFAULT_FROM,
      to: [p.email],
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
    }),
  });
  await res.text().catch(() => "");
  if (!res.ok) {
    log.error("Resend refused the PIN reset code email", { status: res.status });
    throw new Error(`Resend send failed (${res.status})`);
  }
  return { sent: true };
}

/** Sends a best-effort security alert email when a Payment PIN reset activates the 24h outbound cooldown. */
export async function sendPinResetCooldownAlertEmail(p: {
  email: string;
  env?: { RESEND_API_KEY?: string; EMAIL_FROM?: string };
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const env = p.env ?? { RESEND_API_KEY: process.env.RESEND_API_KEY, EMAIL_FROM: process.env.EMAIL_FROM };
  if (!env.RESEND_API_KEY || !p.email) return false;
  const rendered = renderPinResetCooldownAlertEmail({ cooldownHours: 24 });
  const fetchImpl = p.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
    signal: AbortSignal.timeout(10_000),
      method: "POST",
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || DEFAULT_FROM,
        to: [p.email],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      }),
    });
    await res.text().catch(() => "");
    if (!res.ok) {
      log.error("Resend refused the PIN reset cooldown alert email", { status: res.status });
      return false;
    }
    return true;
  } catch (err) {
    log.error("Failed to send PIN reset cooldown alert email", {
      reason: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Completes a Payment PIN reset verified via either a Passkey step-up assertion OR Email OTP.
 * Sets a mandatory 24-hour `outbound_cooldown_until` pause on Tier 2 outbound transfers/external
 * bridges (while keeping Tier 1 self-moves & incoming claims available) and dispatches both an
 * in-app security notification and a security alert email.
 */
export async function completePinReset(
  db: Database,
  p: {
    userId: string;
    email?: string;
    newPin: string;
    otp?: string;
    passkeyAssertion?: string;
    rp: StepUpRp;
    now?: Date;
    fetchImpl?: typeof fetch;
    env?: { RESEND_API_KEY?: string; EMAIL_FROM?: string };
  },
): Promise<PinMutationResult> {
  const now = p.now ?? new Date();
  const problem = pinProblem(p.newPin);
  if (problem) return { ok: false, reason: "weak_pin", message: problem };

  // An enrolled passkey is stronger than an emailed code, so it becomes the only accepted reset
  // proof: the OTP branch is unreachable for passkey users.
  if (!p.passkeyAssertion && (await userHasPasskey(db, p.userId))) {
    return { ok: false, reason: "invalid_verification", message: "A passkey is enrolled on this account. Verify with your passkey to reset the PIN." };
  }

  let verified = false;
  let verifiedByEmailOtp = false;
  if (p.passkeyAssertion) {
    const check = await verifyStepUp(db, {
      userId: p.userId,
      action: { type: "password" },
      assertion: p.passkeyAssertion,
      rp: p.rp,
      now,
    });
    verified = check.ok;
  } else if (p.otp) {
    verified = await verifyAndConsumePinResetOtp(db, {
      userId: p.userId,
      code: p.otp,
      now,
    });
    verifiedByEmailOtp = verified;
  }

  if (!verified) {
    return {
      ok: false,
      reason: "invalid_verification",
      message: p.passkeyAssertion
        ? "Passkey verification failed. Try again."
        : "Invalid or expired verification code. Request a new code and try again.",
    };
  }

  const outboundCooldownUntil = new Date(now.getTime() + PIN_RESET_COOLDOWN_MS);
  await storePin(db, { userId: p.userId, pin: p.newPin, now, outboundCooldownUntil });
  if (verifiedByEmailOtp) {
    // An emailed code proves only inbox access, so for the same 24h window the reset PIN cannot
    // enroll passkeys, 2FA or 2SV - the lockout chain an inbox intruder would otherwise complete.
    // Passkey-verified resets already proved a stronger credential and stay exempt.
    await markPinResetEnrollmentRestriction(db, p.userId, now);
  }
  await notifySafe(db, {
    userId: p.userId,
    type: "security",
    title: "Payment PIN Reset - 24h Transfer Cooldown",
    body: verifiedByEmailOtp
      ? "Your 6-digit Payment PIN was reset by email code. Outbound transfers are paused for 24 hours, and passkey/2FA changes stay closed for the same window; self-moves and incoming claims remain available."
      : "Your 6-digit Payment PIN was reset. Outbound transfers and external bridges are paused for 24 hours; self-moves and incoming claims remain available.",
    dedupeKey: `security:pin-reset:${p.userId}:${now.getTime()}`,
  });
  if (p.email) {
    await sendPinResetCooldownAlertEmail({ email: p.email, env: p.env, fetchImpl: p.fetchImpl });
  }
  return { ok: true, status: await approvalStatus(db, p.userId, now) };
}
