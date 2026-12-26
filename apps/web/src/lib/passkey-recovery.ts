import { randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import type { Database } from "@/db/client";
import { passkeys, verifications } from "@/db/schema";
import {
  markPinResetEnrollmentRestriction,
  PIN_RESET_COOLDOWN_MS,
  RESET_SIGN_IN_MS,
  storePin,
  verifyAndConsumePinResetOtp,
} from "./approval-password";
import { log } from "./log";
import { notifySafe } from "./notifications";
import { userHasPasskey } from "./payment-pin";
import { pinProblem } from "./pin-rules";

/** Mandatory 48-hour waiting window before a lost-passkey recovery can revoke passkeys & reset PIN. */
export const PASSKEY_RECOVERY_WAIT_MS = 48 * 60 * 60 * 1000;
const PASSKEY_RECOVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESEND_URL = "https://api.resend.com/emails";
const DEFAULT_FROM = "Fazer <security@fazer.pro>";

function recoveryIdentifier(userId: string): string {
  return `passkey-recovery:${userId}`;
}

export interface PasskeyRecoveryStatus {
  active: boolean;
  ready: boolean;
  startedAt: string | null;
  readyAt: string | null;
}

export async function getPasskeyRecoveryStatus(
  db: Database,
  userId: string,
  now: Date = new Date(),
): Promise<PasskeyRecoveryStatus> {
  const [row] = await db
    .select({ value: verifications.value })
    .from(verifications)
    .where(and(eq(verifications.identifier, recoveryIdentifier(userId)), gt(verifications.expiresAt, now)))
    .limit(1);
  if (!row) return { active: false, ready: false, startedAt: null, readyAt: null };
  try {
    const parsed = JSON.parse(row.value) as { startedAt?: string; readyAt?: string };
    const readyAtMs = parsed.readyAt ? Date.parse(parsed.readyAt) : Number.NaN;
    if (!Number.isFinite(readyAtMs)) return { active: false, ready: false, startedAt: null, readyAt: null };
    return {
      active: true,
      ready: readyAtMs <= now.getTime(),
      startedAt: parsed.startedAt ?? null,
      readyAt: parsed.readyAt ?? null,
    };
  } catch {
    return { active: false, ready: false, startedAt: null, readyAt: null };
  }
}

async function sendPasskeyRecoveryAlertEmail(p: {
  email?: string;
  readyAt: Date;
  fetchImpl?: typeof fetch;
  env?: { RESEND_API_KEY?: string; EMAIL_FROM?: string };
}): Promise<boolean> {
  const env = p.env ?? process.env;
  if (!p.email || !env.RESEND_API_KEY) return false;
  const fetchFn = p.fetchImpl ?? fetch;
  const readyIso = p.readyAt.toUTCString();
  const subject = "Security Alert: Lost-Passkey Recovery Started on Fazer";
  const text =
    `A 48-hour lost-passkey recovery was started for your Fazer account.\n\n` +
    `If completed after ${readyIso}, your enrolled passkeys will be revoked and a new Payment PIN will be set (followed by a 24-hour outbound transfer cooldown).\n\n` +
    `If you did NOT request this, sign in to Fazer and cancel recovery immediately.`;
  const html = `<p>A <strong>48-hour lost-passkey recovery</strong> was started for your Fazer account.</p><p>If completed after <strong>${readyIso}</strong>, your enrolled passkeys will be revoked and a new Payment PIN will be set (followed by a 24-hour outbound transfer cooldown).</p><p>If you did not request this, sign in to Fazer and cancel recovery immediately.</p>`;
  try {
    const res = await fetchFn(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || DEFAULT_FROM,
        to: [p.email],
        subject,
        html,
        text,
      }),
    });
    await res.text().catch(() => "");
    return res.ok;
  } catch (err) {
    log.error("Failed to send passkey recovery alert email", {
      reason: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export async function startPasskeyRecovery(
  db: Database,
  p: {
    userId: string;
    email?: string;
    signedInAt: Date;
    otp: string;
    now?: Date;
    fetchImpl?: typeof fetch;
    env?: { RESEND_API_KEY?: string; EMAIL_FROM?: string };
  },
): Promise<
  | { ok: true; status: PasskeyRecoveryStatus }
  | { ok: false; reason: "fresh_sign_in_required" | "no_passkey" | "invalid_otp" }
> {
  const now = p.now ?? new Date();
  if (now.getTime() - p.signedInAt.getTime() > RESET_SIGN_IN_MS) {
    return { ok: false, reason: "fresh_sign_in_required" };
  }
  if (!(await userHasPasskey(db, p.userId))) {
    return { ok: false, reason: "no_passkey" };
  }
  const otpValid = await verifyAndConsumePinResetOtp(db, { userId: p.userId, code: p.otp, now });
  if (!otpValid) return { ok: false, reason: "invalid_otp" };

  // Idempotent: if a timer is already active, do not restart the 48h clock.
  const existing = await getPasskeyRecoveryStatus(db, p.userId, now);
  if (existing.active) return { ok: true, status: existing };

  const readyAt = new Date(now.getTime() + PASSKEY_RECOVERY_WAIT_MS);
  const identifier = recoveryIdentifier(p.userId);
  const payload = JSON.stringify({ startedAt: now.toISOString(), readyAt: readyAt.toISOString() });
  await db.transaction(async (tx) => {
    await tx.delete(verifications).where(eq(verifications.identifier, identifier));
    await tx.insert(verifications).values({
      id: randomBytes(16).toString("hex"),
      identifier,
      value: payload,
      expiresAt: new Date(now.getTime() + PASSKEY_RECOVERY_TTL_MS),
      createdAt: now,
      updatedAt: now,
    });
  });

  await notifySafe(db, {
    userId: p.userId,
    type: "security",
    title: "Passkey Recovery Started",
    body: "A 48-hour lost-passkey recovery timer was started. Cancel it immediately if this was not you.",
    dedupeKey: `security:passkey-recovery-started:${p.userId}:${now.getTime()}`,
  });
  await sendPasskeyRecoveryAlertEmail({ email: p.email, readyAt, fetchImpl: p.fetchImpl, env: p.env });

  return {
    ok: true,
    status: { active: true, ready: false, startedAt: now.toISOString(), readyAt: readyAt.toISOString() },
  };
}

export async function cancelPasskeyRecovery(db: Database, userId: string): Promise<void> {
  await db.delete(verifications).where(eq(verifications.identifier, recoveryIdentifier(userId)));
  await notifySafe(db, {
    userId,
    type: "security",
    title: "Passkey Recovery Cancelled",
    body: "The pending lost-passkey recovery request was cancelled. Your passkeys remain unchanged.",
    dedupeKey: `security:passkey-recovery-cancelled:${userId}:${Date.now()}`,
  });
}

export async function completePasskeyRecovery(
  db: Database,
  p: { userId: string; signedInAt: Date; newPin: string; now?: Date },
): Promise<
  | { ok: true }
  | { ok: false; reason: "fresh_sign_in_required" | "not_started" | "cooldown_active" | "weak_pin"; message: string; readyAt?: string | null }
> {
  const now = p.now ?? new Date();
  if (now.getTime() - p.signedInAt.getTime() > RESET_SIGN_IN_MS) {
    return { ok: false, reason: "fresh_sign_in_required", message: "Sign in again to complete passkey recovery." };
  }
  const problem = pinProblem(p.newPin);
  if (problem) return { ok: false, reason: "weak_pin", message: problem };

  const status = await getPasskeyRecoveryStatus(db, p.userId, now);
  if (!status.active) {
    return { ok: false, reason: "not_started", message: "No active passkey recovery request was found." };
  }
  if (!status.ready) {
    return {
      ok: false,
      reason: "cooldown_active",
      message: "The 48-hour security waiting period has not completed yet.",
      readyAt: status.readyAt,
    };
  }

  const outboundCooldownUntil = new Date(now.getTime() + PIN_RESET_COOLDOWN_MS);
  await db.delete(passkeys).where(eq(passkeys.userId, p.userId));
  await storePin(db, { userId: p.userId, pin: p.newPin, now, outboundCooldownUntil });
  await markPinResetEnrollmentRestriction(db, p.userId, now);
  await db.delete(verifications).where(eq(verifications.identifier, recoveryIdentifier(p.userId)));

  await notifySafe(db, {
    userId: p.userId,
    type: "security",
    title: "Passkey Recovery Completed",
    body: "Old passkeys were revoked and a new Payment PIN was set. Outbound transfers are paused for 24 hours.",
    dedupeKey: `security:passkey-recovery-completed:${p.userId}:${now.getTime()}`,
  });
  return { ok: true };
}
