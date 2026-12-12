import { createHash, randomBytes, randomInt } from "node:crypto";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { and, desc, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import type { Database } from "@/db/client";
import { apiError } from "./http";
import {
  sessions,
  telegram2svOtps,
  telegram2svSetupTokens,
  userTwoStep,
  type TwoStepOtpPurpose,
  type TwoStepSetupPurpose,
} from "@/db/schema";

/**
 * Telegram-style Two-Step Verification (2SV): a login password asked after email/Google sign-in.
 * Even with the user's mailbox (and cloud-synced authenticator) compromised, an attacker cannot pass
 * this gate, cannot reset it through email, and cannot reach any protected API - recovery exists only
 * through the bound Telegram account (permanent numeric user ID) or a one-time backup recovery code.
 *
 * - Passwords and OTPs are stored hashed only (scrypt for the password, SHA-256 for high-entropy codes).
 * - Five wrong guesses in a row - password, Telegram OTP, or backup code - lock verification for 15 minutes.
 * - Deep-link setup tokens live 10 minutes, are single-use, and carry the pending password hash so
 *   nothing half-enabled is written before the Telegram OTP completes.
 * - Telegram OTPs live 5 minutes, allow at most 5 guesses, and are single-use.
 */

export const TWO_STEP_PASSWORD_MIN_LENGTH = 8;
export const TWO_STEP_PASSWORD_MAX_LENGTH = 128;
export const TWO_STEP_HINT_MAX_LENGTH = 60;
export const TWO_STEP_MAX_FAILED_ATTEMPTS = 5;
export const TWO_STEP_LOCKOUT_MS = 15 * 60 * 1000;
export const TWO_STEP_SETUP_TOKEN_TTL_MS = 10 * 60 * 1000;
export const TWO_STEP_OTP_TTL_MS = 5 * 60 * 1000;
export const TWO_STEP_OTP_MAX_ATTEMPTS = 5;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

// --- Password hashing (scrypt via better-auth/crypto, same as every other Fazer secret) ------------

export async function hashTwoStepPassword(password: string): Promise<string> {
  return hashPassword(password);
}

export async function verifyTwoStepPasswordHash(password: string, storedHash: string): Promise<boolean> {
  return verifyPassword({ hash: storedHash, password }).catch(() => false);
}

/** Validates a new 2SV password client- and server-side: a length, nothing else (hints do the reminding). */
export function twoStepPasswordProblem(password: string): string | null {
  if (password.length < TWO_STEP_PASSWORD_MIN_LENGTH) return `Use at least ${TWO_STEP_PASSWORD_MIN_LENGTH} characters.`;
  if (password.length > TWO_STEP_PASSWORD_MAX_LENGTH) return `Use at most ${TWO_STEP_PASSWORD_MAX_LENGTH} characters.`;
  return null;
}

export function cleanTwoStepHint(hint: unknown): string | null {
  if (typeof hint !== "string") return null;
  const trimmed = hint.trim().slice(0, TWO_STEP_HINT_MAX_LENGTH);
  return trimmed.length > 0 ? trimmed : null;
}

// --- Backup recovery code --------------------------------------------------------------------------

const BACKUP_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no I/L/O/0/1, read aloud without confusion

/**
 * A one-time backup recovery code: 16 base32 chars (80 bits) in `XXXX-XXXX-XXXX-XXXX` form.
 * Only its SHA-256 hash is stored; the plaintext is shown exactly once.
 */
export function generateBackupRecoveryCode(): string {
  const bytes = randomBytes(16);
  let chars = "";
  for (let i = 0; i < 16; i++) chars += BACKUP_ALPHABET[bytes[i] % BACKUP_ALPHABET.length];
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

/** Uppercases and strips everything but alphabet characters, so pasted formatting never matters. */
export function normalizeBackupRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function hashBackupRecoveryCode(code: string): string {
  return sha256(`2sv-backup:${normalizeBackupRecoveryCode(code)}`);
}

// --- Status ----------------------------------------------------------------------------------------

export type TwoStepRow = typeof userTwoStep.$inferSelect;

export async function getTwoStepRow(database: Database, userId: string): Promise<TwoStepRow | null> {
  const [row] = await database.select().from(userTwoStep).where(eq(userTwoStep.userId, userId)).limit(1);
  return row ?? null;
}

export async function isTwoStepEnabled(database: Database, userId: string): Promise<boolean> {
  const [row] = await database
    .select({ enabled: userTwoStep.enabled, passwordHash: userTwoStep.passwordHash })
    .from(userTwoStep)
    .where(eq(userTwoStep.userId, userId))
    .limit(1);
  return row?.enabled === true && row.passwordHash !== null;
}

export type TwoStepStatus = {
  enabled: boolean;
  hint: string | null;
  telegramUserId: string | null;
  telegramUsername: string | null;
  hasRecoveryCode: boolean;
  lockedUntil: Date | null;
};

export async function getTwoStepStatus(database: Database, userId: string, now: Date = new Date()): Promise<TwoStepStatus> {
  const row = await getTwoStepRow(database, userId);
  const enabled = row?.enabled === true && row.passwordHash !== null;
  return {
    enabled,
    hint: enabled ? (row?.passwordHint ?? null) : null,
    telegramUserId: enabled ? (row?.telegramUserId ?? null) : null,
    telegramUsername: enabled ? (row?.telegramUsername ?? null) : null,
    hasRecoveryCode: enabled && typeof row?.recoveryCodeHash === "string",
    lockedUntil: row?.lockedUntil && row.lockedUntil > now ? row.lockedUntil : null,
  };
}

// --- Lockout state machine -------------------------------------------------------------------------

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function recordTwoStepFailureTx(
  tx: Tx,
  userId: string,
  prevFailures: number,
  now: Date,
): Promise<{ lockedUntil: Date | null; attemptsLeft: number }> {
  const failures = prevFailures + 1;
  const shouldLock = failures >= TWO_STEP_MAX_FAILED_ATTEMPTS;
  const lockedUntil = shouldLock ? new Date(now.getTime() + TWO_STEP_LOCKOUT_MS) : null;
  await tx
    .update(userTwoStep)
    .set({
      failedAttempts: shouldLock ? 0 : failures,
      ...(lockedUntil ? { lockedUntil } : {}),
      updatedAt: now,
    })
    .where(eq(userTwoStep.userId, userId));
  return {
    lockedUntil,
    attemptsLeft: shouldLock ? 0 : TWO_STEP_MAX_FAILED_ATTEMPTS - failures,
  };
}

export type TwoStepVerifyFailure =
  | { ok: false; reason: "not_enabled" }
  | { ok: false; reason: "locked"; lockedUntil: Date }
  | { ok: false; reason: "invalid"; attemptsLeft: number };

/**
 * Verifies the 2SV login password at the login gate. Five wrong guesses in a row lock verification
 * for 15 minutes; a right guess clears the counter.
 */
export async function verifyTwoStepLoginPassword(
  database: Database,
  p: { userId: string; password: string; now?: Date },
): Promise<{ ok: true } | TwoStepVerifyFailure> {
  const now = p.now ?? new Date();
  return database.transaction(async (tx): Promise<{ ok: true } | TwoStepVerifyFailure> => {
    const [row] = await tx.select().from(userTwoStep).where(eq(userTwoStep.userId, p.userId)).for("update");
    if (!row || !row.enabled || !row.passwordHash) return { ok: false, reason: "not_enabled" };
    if (row.lockedUntil && row.lockedUntil > now) {
      return { ok: false, reason: "locked", lockedUntil: row.lockedUntil };
    }

    const valid = await verifyTwoStepPasswordHash(p.password, row.passwordHash);
    if (valid) {
      if (row.failedAttempts > 0 || row.lockedUntil) {
        await tx
          .update(userTwoStep)
          .set({ failedAttempts: 0, lockedUntil: null, updatedAt: now })
          .where(eq(userTwoStep.userId, p.userId));
      }
      return { ok: true };
    }

    const fail = await recordTwoStepFailureTx(tx, p.userId, row.failedAttempts, now);
    if (fail.lockedUntil) return { ok: false, reason: "locked", lockedUntil: fail.lockedUntil };
    return { ok: false, reason: "invalid", attemptsLeft: fail.attemptsLeft };
  });
}

// --- Setup deep-link tokens ------------------------------------------------------------------------

function hashSetupToken(rawToken: string): string {
  return sha256(`2sv-setup:${rawToken}`);
}

/**
 * Mints a single-use deep-link token for `https://t.me/<bot>?start=2sv_<token>`. Only one live token
 * per user at a time: minting expires every earlier unfinished one, so a stale QR/deep link can never
 * bind an unexpected Telegram account later. For "setup" the pending password hash rides on the token;
 * nothing touches `user_two_step` until the Telegram OTP completes.
 */
export async function createTwoStepSetupToken(
  database: Database,
  p: {
    userId: string;
    purpose: TwoStepSetupPurpose;
    passwordHash?: string | null;
    passwordHint?: string | null;
    now?: Date;
  },
): Promise<{ token: string; expiresAt: Date }> {
  const now = p.now ?? new Date();
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + TWO_STEP_SETUP_TOKEN_TTL_MS);
  await database.transaction(async (tx) => {
    await tx
      .update(telegram2svSetupTokens)
      .set({ expiresAt: now })
      .where(
        and(
          eq(telegram2svSetupTokens.userId, p.userId),
          isNull(telegram2svSetupTokens.completedAt),
          gt(telegram2svSetupTokens.expiresAt, now),
        ),
      );
    await tx.insert(telegram2svSetupTokens).values({
      userId: p.userId,
      tokenHash: hashSetupToken(token),
      purpose: p.purpose,
      passwordHash: p.passwordHash ?? null,
      passwordHint: cleanTwoStepHint(p.passwordHint),
      expiresAt,
      createdAt: now,
    });
  });
  return { token, expiresAt };
}

export type SetupTokenConsumeResult =
  | { ok: true; token: typeof telegram2svSetupTokens.$inferSelect }
  | { ok: false; reason: "invalid" | "expired" | "used" };

/**
 * The bot's half of the deep link: validates `2sv_<token>` and burns it in one transaction, capturing
 * the permanent numeric Telegram user ID of whoever opened it. A token validates exactly once - later
 * opens (even by the same person) answer "used", so a leaked link can't rebind anyone else.
 */
export async function consumeSetupTokenForTelegram(
  database: Database,
  p: { token: string; telegramUserId: string; telegramUsername?: string | null; now?: Date },
): Promise<SetupTokenConsumeResult> {
  const now = p.now ?? new Date();
  return database.transaction(async (tx): Promise<SetupTokenConsumeResult> => {
    const [row] = await tx
      .select()
      .from(telegram2svSetupTokens)
      .where(eq(telegram2svSetupTokens.tokenHash, hashSetupToken(p.token)))
      .for("update")
      .limit(1);
    if (!row) return { ok: false, reason: "invalid" };
    if (row.consumedAt || row.completedAt) return { ok: false, reason: "used" };
    if (row.expiresAt <= now) return { ok: false, reason: "expired" };
    await tx
      .update(telegram2svSetupTokens)
      .set({
        consumedAt: now,
        telegramUserId: p.telegramUserId,
        telegramUsername: p.telegramUsername ?? null,
      })
      .where(eq(telegram2svSetupTokens.id, row.id));
    return { ok: true, token: { ...row, consumedAt: now, telegramUserId: p.telegramUserId } };
  });
}

/** The user's in-flight (consumed by the bot, not yet completed/expired) setup token, for OTP resends. */
export async function getLiveSetupToken(
  database: Database,
  userId: string,
  now: Date = new Date(),
): Promise<typeof telegram2svSetupTokens.$inferSelect | null> {
  const [row] = await database
    .select()
    .from(telegram2svSetupTokens)
    .where(
      and(
        eq(telegram2svSetupTokens.userId, userId),
        isNull(telegram2svSetupTokens.completedAt),
        gt(telegram2svSetupTokens.expiresAt, now),
      ),
    )
    .orderBy(desc(telegram2svSetupTokens.createdAt))
    .limit(1);
  return row ?? null;
}

// --- Telegram OTPs ---------------------------------------------------------------------------------

function hashOtp(otp: string): string {
  return sha256(`2sv-otp:${otp}`);
}

export function generateTwoStepOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/**
 * Creates a 5-minute 6-digit OTP and expires every earlier unconsumed one for the same user+purpose,
 * so at most one live code exists per flow. The plaintext is returned once for delivery through the bot.
 */
export async function createTwoStepOtp(
  database: Database,
  p: {
    userId: string;
    telegramUserId: string;
    purpose: TwoStepOtpPurpose;
    setupTokenId?: string | null;
    now?: Date;
  },
): Promise<{ otp: string; expiresAt: Date }> {
  const now = p.now ?? new Date();
  const otp = generateTwoStepOtp();
  const expiresAt = new Date(now.getTime() + TWO_STEP_OTP_TTL_MS);
  await database.transaction(async (tx) => {
    await tx
      .update(telegram2svOtps)
      .set({ expiresAt: now })
      .where(
        and(
          eq(telegram2svOtps.userId, p.userId),
          eq(telegram2svOtps.purpose, p.purpose),
          isNull(telegram2svOtps.consumedAt),
          gt(telegram2svOtps.expiresAt, now),
        ),
      );
    await tx.insert(telegram2svOtps).values({
      userId: p.userId,
      telegramUserId: p.telegramUserId,
      purpose: p.purpose,
      otpHash: hashOtp(otp),
      setupTokenId: p.setupTokenId ?? null,
      expiresAt,
      createdAt: now,
    });
  });
  return { otp, expiresAt };
}

export type OtpVerifyFailure =
  | { ok: false; reason: "no_otp" }
  | { ok: false; reason: "expired" }
  | { ok: false; reason: "too_many_attempts" }
  | { ok: false; reason: "invalid"; attemptsLeft: number };

/**
 * Verifies a 6-digit Telegram OTP inside `tx`, consuming it on success. Wrong guesses increment the
 * OTP's own attempt counter (5 kills it) AND the user's 2SV lockout counter when a `user_two_step`
 * row exists - so recovery/disable OTPs can't be brute-forced around the login lockout either.
 */
async function verifyOtpTx(
  tx: Tx,
  p: { userId: string; purpose: TwoStepOtpPurpose; otp: string; now: Date; consume?: boolean },
): Promise<{ ok: true; otpRow: typeof telegram2svOtps.$inferSelect } | OtpVerifyFailure> {
  const [row] = await tx
    .select()
    .from(telegram2svOtps)
    .where(
      and(
        eq(telegram2svOtps.userId, p.userId),
        eq(telegram2svOtps.purpose, p.purpose),
        isNull(telegram2svOtps.consumedAt),
      ),
    )
    .orderBy(desc(telegram2svOtps.createdAt))
    .for("update")
    .limit(1);

  if (!row) return { ok: false, reason: "no_otp" };
  if (row.expiresAt <= p.now) return { ok: false, reason: "expired" };

  // Recovery/disable OTPs die with the binding they were sent to: after a re-link, the code sitting
  // in the old Telegram account must no longer reset or disable anything.
  if (p.purpose === "recovery" || p.purpose === "disable") {
    const [binding] = await tx
      .select({ telegramUserId: userTwoStep.telegramUserId })
      .from(userTwoStep)
      .where(eq(userTwoStep.userId, p.userId))
      .for("update");
    if (!binding || binding.telegramUserId !== row.telegramUserId) return { ok: false, reason: "no_otp" };
  }
  if (row.attempts >= TWO_STEP_OTP_MAX_ATTEMPTS) return { ok: false, reason: "too_many_attempts" };

  if (row.otpHash === hashOtp(p.otp)) {
    if (p.consume !== false) {
      await tx.update(telegram2svOtps).set({ consumedAt: p.now }).where(eq(telegram2svOtps.id, row.id));
    }
    return { ok: true, otpRow: { ...row, consumedAt: p.now } };
  }

  const attempts = row.attempts + 1;
  await tx.update(telegram2svOtps).set({ attempts }).where(eq(telegram2svOtps.id, row.id));

  // Count recovery/disable failures toward the same 5-in-a-row lockout the login password uses.
  if (p.purpose === "recovery" || p.purpose === "disable") {
    const [twoStep] = await tx
      .select()
      .from(userTwoStep)
      .where(eq(userTwoStep.userId, p.userId))
      .for("update");
    if (twoStep?.enabled) {
      if (twoStep.lockedUntil && twoStep.lockedUntil > p.now) {
        return { ok: false, reason: "too_many_attempts" };
      }
      await recordTwoStepFailureTx(tx, p.userId, twoStep.failedAttempts, p.now);
    }
  }

  return { ok: false, reason: "invalid", attemptsLeft: Math.max(0, TWO_STEP_OTP_MAX_ATTEMPTS - attempts) };
}

/** Standalone OTP verification (recovery/disable flows read it before deciding their own writes). */
export async function verifyTwoStepOtp(
  database: Database,
  p: { userId: string; purpose: TwoStepOtpPurpose; otp: string; now?: Date },
): Promise<{ ok: true } | OtpVerifyFailure> {
  const now = p.now ?? new Date();
  return database.transaction(async (tx) => {
    const result = await verifyOtpTx(tx, { ...p, now });
    return result.ok ? { ok: true } : result;
  });
}

// --- Setup / re-link completion --------------------------------------------------------------------

export type TwoStepCompletion =
  | { ok: true; purpose: TwoStepSetupPurpose; recoveryCode: string | null; telegramUsername: string | null; telegramUserId: string | null }
  | { ok: false; reason: "no_otp" | "expired" | "too_many_attempts" | "invalid"; attemptsLeft?: number }
  | { ok: false; reason: "token_missing" };

/**
 * Completes a setup or re-link: verifies the Telegram OTP of the token's purpose, then writes
 * `user_two_step` atomically. Setup enables 2SV with the pending password and returns the one-time
 * backup recovery code (only its hash is stored); re-link keeps the existing password and code and
 * only rebinds the Telegram account.
 */
export async function completeTwoStepSetup(
  database: Database,
  p: { userId: string; otp: string; now?: Date },
): Promise<TwoStepCompletion> {
  const now = p.now ?? new Date();
  return database.transaction(async (tx): Promise<TwoStepCompletion> => {
    // The live setup token decides the OTP's purpose, so a recovery/disable code can never complete setup.
    const token = await getLiveSetupTokenTx(tx, p.userId, now);
    if (!token || !token.consumedAt || !token.telegramUserId) return { ok: false, reason: "token_missing" };

    const verified = await verifyOtpTx(tx, { userId: p.userId, purpose: token.purpose, otp: p.otp, now });
    if (!verified.ok) {
      return {
        ok: false,
        reason: verified.reason,
        ...(verified.reason === "invalid" ? { attemptsLeft: verified.attemptsLeft } : {}),
      };
    }
    if (verified.otpRow.setupTokenId !== token.id) return { ok: false, reason: "token_missing" };

    const recoveryCode = token.purpose === "setup" ? generateBackupRecoveryCode() : null;
    const telegramUsername = token.telegramUsername ?? null;

    if (token.purpose === "setup") {
      if (!token.passwordHash) return { ok: false, reason: "token_missing" };
      await tx
        .insert(userTwoStep)
        .values({
          userId: p.userId,
          enabled: true,
          passwordHash: token.passwordHash,
          passwordHint: token.passwordHint,
          telegramUserId: token.telegramUserId,
          telegramUsername,
          recoveryCodeHash: recoveryCode ? hashBackupRecoveryCode(recoveryCode) : null,
          failedAttempts: 0,
          lockedUntil: null,
          enabledAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: userTwoStep.userId,
          set: {
            enabled: true,
            passwordHash: token.passwordHash,
            passwordHint: token.passwordHint,
            telegramUserId: token.telegramUserId,
            telegramUsername,
            recoveryCodeHash: recoveryCode ? hashBackupRecoveryCode(recoveryCode) : null,
            failedAttempts: 0,
            lockedUntil: null,
            enabledAt: now,
            updatedAt: now,
          },
        });
    } else {
      await tx
        .update(userTwoStep)
        .set({ telegramUserId: token.telegramUserId, telegramUsername, updatedAt: now })
        .where(eq(userTwoStep.userId, p.userId));
      // The old Telegram account is no longer the owner: every recovery/disable code ever sent to it
      // is dead the moment the re-link lands (the binding check above is the backstop).
      await tx
        .update(telegram2svOtps)
        .set({ consumedAt: now })
        .where(
          and(
            eq(telegram2svOtps.userId, p.userId),
            inArray(telegram2svOtps.purpose, ["recovery", "disable"]),
            isNull(telegram2svOtps.consumedAt),
          ),
        );
    }

    await tx
      .update(telegram2svSetupTokens)
      .set({ completedAt: now })
      .where(eq(telegram2svSetupTokens.id, token.id));

    return { ok: true, purpose: token.purpose, recoveryCode, telegramUsername, telegramUserId: token.telegramUserId ?? null };
  });
}

async function getLiveSetupTokenTx(tx: Tx, userId: string, now: Date) {
  const [row] = await tx
    .select()
    .from(telegram2svSetupTokens)
    .where(
      and(
        eq(telegram2svSetupTokens.userId, userId),
        isNull(telegram2svSetupTokens.completedAt),
        gt(telegram2svSetupTokens.expiresAt, now),
      ),
    )
    .orderBy(desc(telegram2svSetupTokens.createdAt))
    .for("update")
    .limit(1);
  return row ?? null;
}

// --- Forgot-password reset -------------------------------------------------------------------------

/**
 * Resets the 2SV password after a verified Telegram recovery OTP: new password, rotated backup
 * recovery code (the plaintext is returned once), lockout cleared. Rotation inherently consumes any
 * previous backup code.
 */
/**
 * Validates a recovery proof - a Telegram OTP or the backup recovery code - WITHOUT consuming it,
 * so the forgot-password flow can confirm the code before asking for a new password. Wrong guesses
 * cost exactly what the consuming reset costs (OTP attempts and the user-level lockout), so this
 * check is no softer an oracle than the reset itself; the reset still re-verifies and consumes.
 */
export async function checkTwoStepRecoveryProof(
  database: Database,
  p: { userId: string; otp?: string; recoveryCode?: string; now?: Date },
): Promise<{ ok: true } | OtpVerifyFailure | TwoStepVerifyFailure> {
  const now = p.now ?? new Date();
  return database.transaction(async (tx): Promise<{ ok: true } | OtpVerifyFailure | TwoStepVerifyFailure> => {
    const [row] = await tx.select().from(userTwoStep).where(eq(userTwoStep.userId, p.userId)).for("update");
    if (!row || !row.enabled) return { ok: false, reason: "not_enabled" };
    if (row.lockedUntil && row.lockedUntil > now) {
      return { ok: false, reason: "locked", lockedUntil: row.lockedUntil };
    }

    if (p.otp !== undefined) {
      const verified = await verifyOtpTx(tx, { userId: p.userId, purpose: "recovery", otp: p.otp, now, consume: false });
      return verified.ok ? { ok: true } : verified;
    }

    if (!row.recoveryCodeHash || p.recoveryCode === undefined) return { ok: false, reason: "not_enabled" };
    if (hashBackupRecoveryCode(p.recoveryCode) !== row.recoveryCodeHash) {
      const fail = await recordTwoStepFailureTx(tx, p.userId, row.failedAttempts, now);
      if (fail.lockedUntil) return { ok: false, reason: "locked", lockedUntil: fail.lockedUntil };
      return { ok: false, reason: "invalid", attemptsLeft: fail.attemptsLeft };
    }
    return { ok: true };
  });
}

export async function resetTwoStepWithOtp(
  database: Database,
  p: { userId: string; otp: string; passwordHash: string; passwordHint?: string | null; now?: Date },
): Promise<{ ok: true; recoveryCode: string } | OtpVerifyFailure | { ok: false; reason: "not_enabled" }> {
  const now = p.now ?? new Date();
  return database.transaction(async (tx) => {
    const [row] = await tx.select().from(userTwoStep).where(eq(userTwoStep.userId, p.userId)).for("update");
    if (!row || !row.enabled) return { ok: false as const, reason: "not_enabled" as const };
    if (row.lockedUntil && row.lockedUntil > now) {
      return { ok: false as const, reason: "too_many_attempts" as const };
    }
    const verified = await verifyOtpTx(tx, { userId: p.userId, purpose: "recovery", otp: p.otp, now });
    if (!verified.ok) return verified;

    const recoveryCode = generateBackupRecoveryCode();
    await tx
      .update(userTwoStep)
      .set({
        passwordHash: p.passwordHash,
        ...(p.passwordHint !== undefined ? { passwordHint: cleanTwoStepHint(p.passwordHint) } : {}),
        recoveryCodeHash: hashBackupRecoveryCode(recoveryCode),
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      })
      .where(eq(userTwoStep.userId, p.userId));
    return { ok: true as const, recoveryCode };
  });
}

/**
 * Resets the 2SV password with the one-time backup recovery code instead of Telegram (the user lost
 * Telegram access). A wrong code counts toward the same lockout as a wrong password; a right one is
 * consumed by the rotation, so it can never be used twice.
 */
export async function resetTwoStepWithBackupCode(
  database: Database,
  p: { userId: string; code: string; passwordHash: string; passwordHint?: string | null; now?: Date },
): Promise<{ ok: true; recoveryCode: string } | TwoStepVerifyFailure> {
  const now = p.now ?? new Date();
  return database.transaction(async (tx): Promise<{ ok: true; recoveryCode: string } | TwoStepVerifyFailure> => {
    const [row] = await tx.select().from(userTwoStep).where(eq(userTwoStep.userId, p.userId)).for("update");
    if (!row || !row.enabled || !row.recoveryCodeHash) return { ok: false, reason: "not_enabled" };
    if (row.lockedUntil && row.lockedUntil > now) {
      return { ok: false, reason: "locked", lockedUntil: row.lockedUntil };
    }

    if (hashBackupRecoveryCode(p.code) !== row.recoveryCodeHash) {
      const fail = await recordTwoStepFailureTx(tx, p.userId, row.failedAttempts, now);
      if (fail.lockedUntil) return { ok: false, reason: "locked", lockedUntil: fail.lockedUntil };
      return { ok: false, reason: "invalid", attemptsLeft: fail.attemptsLeft };
    }

    const recoveryCode = generateBackupRecoveryCode();
    await tx
      .update(userTwoStep)
      .set({
        passwordHash: p.passwordHash,
        ...(p.passwordHint !== undefined ? { passwordHint: cleanTwoStepHint(p.passwordHint) } : {}),
        recoveryCodeHash: hashBackupRecoveryCode(recoveryCode),
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      })
      .where(eq(userTwoStep.userId, p.userId));
    return { ok: true, recoveryCode };
  });
}

// --- Manage: change password, regenerate backup code, disable --------------------------------------

/** Changes the 2SV password (and optionally the hint) after the current one verified. */
export async function changeTwoStepPassword(
  database: Database,
  p: { userId: string; passwordHash?: string; passwordHint?: string | null; now?: Date },
): Promise<void> {
  const now = p.now ?? new Date();
  await database
    .update(userTwoStep)
    .set({
      passwordHash: p.passwordHash,
      ...(p.passwordHint !== undefined ? { passwordHint: cleanTwoStepHint(p.passwordHint) } : {}),
      updatedAt: now,
    })
    .where(eq(userTwoStep.userId, p.userId));
}

/** Rotates the backup recovery code; the plaintext is returned once and only its hash is stored. */
export async function regenerateTwoStepBackupCode(
  database: Database,
  p: { userId: string; now?: Date },
): Promise<string> {
  const now = p.now ?? new Date();
  const recoveryCode = generateBackupRecoveryCode();
  await database
    .update(userTwoStep)
    .set({ recoveryCodeHash: hashBackupRecoveryCode(recoveryCode), updatedAt: now })
    .where(eq(userTwoStep.userId, p.userId));
  return recoveryCode;
}

/**
 * Turns 2SV off after the current password + a Telegram OTP verified: wipes every secret, expires
 * in-flight tokens and OTPs, and invalidates all other sessions - as disabling 2FA does.
 */
export async function disableTwoStep(
  database: Database,
  p: { userId: string; currentSessionId: string; now?: Date },
): Promise<void> {
  const now = p.now ?? new Date();
  await database.transaction(async (tx) => {
    await tx
      .update(userTwoStep)
      .set({
        enabled: false,
        passwordHash: null,
        passwordHint: null,
        telegramUserId: null,
        telegramUsername: null,
        recoveryCodeHash: null,
        failedAttempts: 0,
        lockedUntil: null,
        enabledAt: null,
        updatedAt: now,
      })
      .where(eq(userTwoStep.userId, p.userId));
    await tx
      .update(telegram2svSetupTokens)
      .set({ expiresAt: now })
      .where(and(eq(telegram2svSetupTokens.userId, p.userId), isNull(telegram2svSetupTokens.completedAt)));
    await tx
      .update(telegram2svOtps)
      .set({ expiresAt: now })
      .where(and(eq(telegram2svOtps.userId, p.userId), isNull(telegram2svOtps.consumedAt)));
    // Security invariant: disabling 2SV invalidates all other active sessions.
    await tx.delete(sessions).where(and(eq(sessions.userId, p.userId), ne(sessions.id, p.currentSessionId)));
  });
}

/** Marks the session row 2SV-verified after the login password checks out (mirrors markSessionMfaVerified). */
export async function markSessionTwoStepVerified(database: Database, sessionId: string): Promise<void> {
  await database.update(sessions).set({ twoStepVerified: true }).where(eq(sessions.id, sessionId));
}

/** Every session of the user but the current one - invalidated on a password reset, as a stolen-password response. */
export async function invalidateOtherSessions(database: Database, userId: string, currentSessionId: string): Promise<void> {
  await database.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, currentSessionId)));
}

/** The API error for a failed password/OTP/backup-code verification, mirroring mfaVerifyErrorResponse. */
/** Structural input covering every password/OTP/backup-code/completion failure shape. */
export type TwoStepFailureInput = {
  reason: "not_enabled" | "locked" | "invalid" | "no_otp" | "expired" | "too_many_attempts" | "token_missing";
  lockedUntil?: Date;
  attemptsLeft?: number;
};

/** The API error for a failed password/OTP/backup-code verification, mirroring mfaVerifyErrorResponse. */
export function twoStepVerifyErrorResponse(result: TwoStepFailureInput): Response {
  switch (result.reason) {
    case "not_enabled":
      return apiError(400, "BAD_REQUEST", "Two-Step Verification is not enabled on this account.");
    case "token_missing":
      return apiError(400, "BAD_REQUEST", "No verification is in progress. Start again from Settings → Login Protection.");
    case "locked": {
      const retryAfter = Math.max(1, Math.ceil(((result.lockedUntil?.getTime() ?? Date.now()) - Date.now()) / 1000));
      return apiError(429, "MFA_LOCKED", `Too many failed attempts. Try again in ${Math.ceil(retryAfter / 60)} min.`, {
        retryAfter,
      });
    }
    case "no_otp":
      return apiError(400, "BAD_REQUEST", "No verification code was sent yet. Request a new one first.");
    case "expired":
      return apiError(401, "MFA_INVALID_CODE", "That code expired. Request a new one.");
    case "too_many_attempts":
      return apiError(429, "MFA_LOCKED", "Too many failed attempts. Request a new code or try again later.");
    case "invalid":
      return apiError(
        401,
        "MFA_INVALID_CODE",
        (result.attemptsLeft ?? 0) > 0
          ? `Invalid. ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? "" : "s"} remaining.`
          : "Invalid.",
      );
  }
}
