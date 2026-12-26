import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { and, count, eq, gt } from "drizzle-orm";
import type { Database } from "@/db/client";
import { approvalPasswords, passkeys, userMfaSettings, verifications } from "@/db/schema";
import { isPinHash, PIN_HASH_PREFIX } from "./pin-rules";

/**
 * The Payment PIN (or legacy approval password) that approves payments and settings changes beside
 * passkeys (#122). Only a slow scrypt hash is kept (Better Auth's hashPassword). Payment PIN hashes
 * are prefixed with `pin:v1:` so legacy passwords and 6-digit PINs are cleanly distinguished without
 * schema downtime. Five wrong guesses in a row lock it for 15 minutes (then longer each round).
 */

export const MAX_TRIES = 5;
/** How long each round of wrong guesses locks the PIN/password: 15 minutes, an hour, 4 hours, then a day each time. */
const LOCK_MINUTES = [15, 60, 240, 1440];
export const RESET_WAIT_MS = 24 * 60 * 60 * 1000;
/** 24-hour outbound transfer cooldown applied after a Payment PIN reset. */
export const PIN_RESET_COOLDOWN_MS = 24 * 60 * 60 * 1000;
/** A reset starts only this soon after signing in with Google. */
export const RESET_SIGN_IN_MS = 15 * 60 * 1000;
export const PIN_RESET_OTP_TTL_MS = 10 * 60 * 1000;

/** Formats remaining cooldown time cleanly for consumer-facing banners and API errors (e.g. "23h 45m", "42 minutes"). */
export function formatCooldownRemaining(until: Date, now: Date = new Date()): string {
  const totalMinutes = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 60_000));
  if (totalMinutes < 60) {
    return `${totalMinutes} ${totalMinutes === 1 ? "minute" : "minutes"}`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/** Returns the active outbound cooldown timestamp if the user is within a 24h PIN-reset pause, else null. */
export async function getActiveOutboundCooldown(
  db: Database,
  userId: string,
  now: Date = new Date(),
): Promise<Date | null> {
  const [row] = await db
    .select({ outboundCooldownUntil: approvalPasswords.outboundCooldownUntil })
    .from(approvalPasswords)
    .where(eq(approvalPasswords.userId, userId))
    .limit(1);
  return row?.outboundCooldownUntil && row.outboundCooldownUntil > now ? row.outboundCooldownUntil : null;
}

export async function hashPin(pin: string): Promise<string> {
  return `${PIN_HASH_PREFIX}${await hashPassword(pin)}`;
}

export async function verifyStoredSecret(secret: string, storedHash: string): Promise<boolean> {
  const rawHash = isPinHash(storedHash) ? storedHash.slice(PIN_HASH_PREFIX.length) : storedHash;
  return verifyPassword({ hash: rawHash, password: secret });
}

/** How long `failures` wrong guesses in a row lock the password for, in minutes, or null when they don't. */
export function lockMinutes(failures: number): number | null {
  if (failures <= 0 || failures % MAX_TRIES !== 0) return null;
  return LOCK_MINUTES[Math.min(failures / MAX_TRIES, LOCK_MINUTES.length) - 1];
}

export type ApprovalSecretKind = "pin" | "password" | null;

export interface ApprovalStatus {
  password: boolean;
  /** `"pin"` when the user is on a 6-digit Payment PIN, `"password"` for legacy accounts, `null` when unset. */
  kind: ApprovalSecretKind;
  /** Convenience boolean: true only when a 6-digit Payment PIN is active. */
  pin: boolean;
  passkeys: number;
  /** Set while wrong guesses keep the PIN/password locked. */
  lockedUntil: Date | null;
  /** Set while a reset is under way: from then on, a new password can be set without the old one. */
  resetAfter: Date | null;
  /** Set to now + 24h after a Payment PIN reset; pauses Tier 2 outbound transfers/external bridges. */
  outboundCooldownUntil: Date | null;
}

export async function approvalStatus(db: Database, userId: string, now: Date = new Date()): Promise<ApprovalStatus> {
  const [[row], [keys]] = await Promise.all([
    db.select().from(approvalPasswords).where(eq(approvalPasswords.userId, userId)),
    db.select({ count: count() }).from(passkeys).where(eq(passkeys.userId, userId)),
  ]);
  const kind: ApprovalSecretKind = !row?.hash ? null : isPinHash(row.hash) ? "pin" : "password";
  return {
    password: Boolean(row?.hash),
    kind,
    pin: kind === "pin",
    passkeys: keys.count,
    lockedUntil: row?.lockedUntil && row.lockedUntil > now ? row.lockedUntil : null,
    resetAfter: row?.resetAfter ?? null,
    outboundCooldownUntil: row?.outboundCooldownUntil && row.outboundCooldownUntil > now ? row.outboundCooldownUntil : null,
  };
}

export type PasswordCheck =
  | { ok: true; kind: "pin" | "password" }
  | { ok: false; reason: "password_not_set" }
  | { ok: false; reason: "password_invalid"; attemptsLeft: number }
  | { ok: false; reason: "password_locked"; lockedUntil: Date };

/**
 * Is this the user's Payment PIN / legacy approval password? Guesses are checked one at a time per
 * user (the row stays locked while one is), so requests sent together can't each get a free try.
 * A locked PIN/password isn't checked at all.
 */
export async function checkPassword(
  db: Database,
  p: { userId: string; password: string; expectedKind?: "pin" | "password"; now?: Date },
): Promise<PasswordCheck> {
  const now = p.now ?? new Date();
  return db.transaction(async (tx): Promise<PasswordCheck> => {
    const [row] = await tx.select().from(approvalPasswords).where(eq(approvalPasswords.userId, p.userId)).for("update");
    if (!row?.hash) return { ok: false, reason: "password_not_set" };
    const rowKind: "pin" | "password" = isPinHash(row.hash) ? "pin" : "password";
    if (p.expectedKind && rowKind !== p.expectedKind) {
      return { ok: false, reason: "password_not_set" };
    }
    if (row.lockedUntil && row.lockedUntil > now) return { ok: false, reason: "password_locked", lockedUntil: row.lockedUntil };

    if (await verifyStoredSecret(p.password, row.hash)) {
      if (row.failedAttempts > 0 || row.lockedUntil) {
        await tx.update(approvalPasswords).set({ failedAttempts: 0, lockedUntil: null }).where(eq(approvalPasswords.userId, p.userId));
      }
      return { ok: true, kind: rowKind };
    }

    const failures = row.failedAttempts + 1;
    const minutes = lockMinutes(failures);
    const lockedUntil = minutes === null ? null : new Date(now.getTime() + minutes * 60_000);
    await tx
      .update(approvalPasswords)
      .set({ failedAttempts: failures, ...(lockedUntil ? { lockedUntil } : {}) })
      .where(eq(approvalPasswords.userId, p.userId));
    return lockedUntil
      ? { ok: false, reason: "password_locked", lockedUntil }
      : { ok: false, reason: "password_invalid", attemptsLeft: MAX_TRIES - (failures % MAX_TRIES) };
  });
}

/** Keeps a new legacy password's hash. It ends any reset under way, and any lock. */
export async function storePassword(db: Database, p: { userId: string; password: string }): Promise<void> {
  const fresh = { hash: await hashPassword(p.password), failedAttempts: 0, lockedUntil: null, resetAfter: null };
  await db
    .insert(approvalPasswords)
    .values({ userId: p.userId, ...fresh })
    .onConflictDoUpdate({ target: approvalPasswords.userId, set: fresh });
}

/**
 * Transactional core of `storePin` so callers (such as atomic passkey recovery) can commit
 * PIN replacement inside an existing database transaction without nested transactions.
 */
export async function storePinInTx(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  p: { userId: string; pinHash: string; now: Date; outboundCooldownUntil?: Date | null },
): Promise<void> {
  const fresh = {
    hash: p.pinHash,
    failedAttempts: 0,
    lockedUntil: null,
    resetAfter: null,
    ...(p.outboundCooldownUntil !== undefined ? { outboundCooldownUntil: p.outboundCooldownUntil } : {}),
  };
  await tx
    .insert(approvalPasswords)
    .values({ userId: p.userId, ...fresh })
    .onConflictDoUpdate({ target: approvalPasswords.userId, set: fresh });
  await tx
    .update(userMfaSettings)
    .set({ securityPasswordHash: null, securityPasswordSetAt: null, updatedAt: p.now })
    .where(eq(userMfaSettings.userId, p.userId));
}

/**
 * Stores a 6-digit Payment PIN hash (`pin:v1:<scrypt>`) and atomically clears any legacy
 * 2FA Security Password so the account is 100% on the 6-digit PIN.
 */
export async function storePin(
  db: Database,
  p: { userId: string; pin: string; now?: Date; outboundCooldownUntil?: Date | null },
): Promise<void> {
  const now = p.now ?? new Date();
  const pinHash = await hashPin(p.pin);
  await db.transaction(async (tx) => {
    await storePinInTx(tx, { userId: p.userId, pinHash, now, outboundCooldownUntil: p.outboundCooldownUntil });
  });
}

// --- Reset PIN Email OTP (stored hashed in Better Auth's `verifications` table) -----------------

function pinResetIdentifier(userId: string): string {
  return `pin-reset:${userId}`;
}

function hashResetOtp(code: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${code}`).digest("hex");
}

/** Generates a 6-digit Reset-PIN OTP, stores its salted SHA-256 hash for 10 minutes, and returns the raw code. */
export async function createPinResetOtp(db: Database, userId: string, now: Date = new Date()): Promise<string> {
  const code = String(randomInt(100_000, 1_000_000));
  const salt = randomBytes(16).toString("hex");
  const digest = hashResetOtp(code, salt);
  const identifier = pinResetIdentifier(userId);
  const expiresAt = new Date(now.getTime() + PIN_RESET_OTP_TTL_MS);

  await db.transaction(async (tx) => {
    await tx.delete(verifications).where(eq(verifications.identifier, identifier));
    await tx.insert(verifications).values({
      id: randomBytes(16).toString("hex"),
      identifier,
      value: `${salt}:${digest}`,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    });
  });

  return code;
}

/** Wrong guesses a Reset-PIN OTP survives before it is destroyed: matches the sign-in OTP and MFA budgets. */
export const PIN_RESET_OTP_MAX_GUESSES = 5;

/**
 * Verifies and consumes a 6-digit Reset-PIN OTP. Single-use; expires after 10 minutes.
 * Wrong guesses are counted inside the same row lock: the fifth one destroys the code outright,
 * so the ten-minute window can never be brute-forced through the route's rate limit, and the
 * owner simply requests a fresh code.
 */
export async function verifyAndConsumePinResetOtp(
  db: Database,
  p: { userId: string; code: string; now?: Date },
): Promise<boolean> {
  const now = p.now ?? new Date();
  const clean = p.code.replace(/\D/g, "");
  if (clean.length !== 6) return false;
  const identifier = pinResetIdentifier(p.userId);

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(verifications)
      .where(and(eq(verifications.identifier, identifier), gt(verifications.expiresAt, now)))
      .limit(1)
      .for("update");
    if (!row) return false;
    const [salt, expectedHex, failuresRaw] = row.value.split(":");
    if (!salt || !expectedHex) return false;
    const computed = Buffer.from(hashResetOtp(clean, salt), "hex");
    const expected = Buffer.from(expectedHex, "hex");
    if (computed.length !== expected.length || !timingSafeEqual(computed, expected)) {
      const failures = Number.parseInt(failuresRaw ?? "0", 10) || 0;
      if (failures + 1 >= PIN_RESET_OTP_MAX_GUESSES) {
        // The code is dead: guessing it further is impossible even inside its own validity window.
        await tx.delete(verifications).where(eq(verifications.id, row.id));
      } else {
        await tx
          .update(verifications)
          .set({ value: `${salt}:${expectedHex}:${failures + 1}`, updatedAt: now })
          .where(eq(verifications.id, row.id));
      }
      return false;
    }
    const deleted = await tx.delete(verifications).where(eq(verifications.id, row.id)).returning({ id: verifications.id });
    return deleted.length > 0;
  });
}

function pinResetRestrictIdentifier(userId: string): string {
  return `pin-reset-restrict:${userId}`;
}

/**
 * Marks that this user's Payment PIN was just reset by emailed code (never by passkey): for the
 * reset's 24h outbound cooldown window, credential-enrolling changes - adding or removing passkeys,
 * enrolling 2FA, setting up or re-linking 2SV - stay closed, so an inbox-only intruder cannot turn
 * a freshly reset PIN into a permanent account lockout before the owner's alert email lands.
 */
/** Transactional core of `markPinResetEnrollmentRestriction` for atomic credential-recovery commits. */
export async function markPinResetEnrollmentRestrictionInTx(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  const identifier = pinResetRestrictIdentifier(userId);
  const expiresAt = new Date(now.getTime() + PIN_RESET_COOLDOWN_MS);
  await tx.delete(verifications).where(eq(verifications.identifier, identifier));
  await tx.insert(verifications).values({
    id: randomBytes(16).toString("hex"),
    identifier,
    value: "1",
    expiresAt,
    createdAt: now,
    updatedAt: now,
  });
}

export async function markPinResetEnrollmentRestriction(db: Database, userId: string, now: Date = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    await markPinResetEnrollmentRestrictionInTx(tx, userId, now);
  });
}

/** Whether the email-code PIN-reset credential-enrollment restriction is still active for this user. */
export async function isPinResetEnrollmentRestricted(db: Database, userId: string, now: Date = new Date()): Promise<boolean> {
  const [row] = await db
    .select({ id: verifications.id })
    .from(verifications)
    .where(and(eq(verifications.identifier, pinResetRestrictIdentifier(userId)), gt(verifications.expiresAt, now)))
    .limit(1);
  return Boolean(row);
}

export type ResetStart = { ok: true; resetAfter: Date } | { ok: false; reason: "password_not_set" | "fresh_sign_in_required" };

/**
 * Starts replacing a forgotten password with no passkey to approve it: a new one can be set once
 * RESET_WAIT_MS has passed. Starting again changes nothing, so the wait never restarts.
 */
export async function startReset(db: Database, p: { userId: string; signedInAt: Date; now?: Date }): Promise<ResetStart> {
  const now = p.now ?? new Date();
  if (now.getTime() - p.signedInAt.getTime() > RESET_SIGN_IN_MS) return { ok: false, reason: "fresh_sign_in_required" };
  const [row] = await db.select().from(approvalPasswords).where(eq(approvalPasswords.userId, p.userId));
  if (!row) return { ok: false, reason: "password_not_set" };
  if (row.resetAfter) return { ok: true, resetAfter: row.resetAfter };
  const resetAfter = new Date(now.getTime() + RESET_WAIT_MS);
  await db.update(approvalPasswords).set({ resetAfter }).where(eq(approvalPasswords.userId, p.userId));
  return { ok: true, resetAfter };
}

/** Stops a reset under way. Anyone signed in may: it only keeps the current password. */
export async function cancelReset(db: Database, userId: string): Promise<void> {
  await db.update(approvalPasswords).set({ resetAfter: null }).where(eq(approvalPasswords.userId, userId));
}
