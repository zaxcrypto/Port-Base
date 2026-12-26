import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { and, count, eq, gt, isNull, ne } from "drizzle-orm";
import { db as getDb, type Database } from "@/db/client";
import {
  approvalPasswords,
  mfaStepUpTokens,
  passkeys,
  sessions,
  settings,
  settingsAudit,
  userMfaRecoveryCodes,
  userMfaSettings,
  type MfaPreferredMethod,
} from "@/db/schema";
import { checkPassword } from "./approval-password";
import { apiError } from "./http";
import { log } from "./log";
import { isPinHash } from "./pin-rules";
import { isTwoStepEnabled } from "./two-step";

/**
 * Core Two-Factor Authentication (2FA) engine:
 * - RFC 6238 TOTP (SHA-1, 6 digits, 30s period, +/- 1 step skew, strict step replay protection)
 * - AES-256-GCM encryption at rest for TOTP secrets
 * - Scrypt-hashed optional 2FA Security Password (separate from payment approval password)
 * - 8 single-use salted scrypt recovery codes
 * - 60-second single-use step-up proof tokens bound to userId + actionScope
 * - Per-user lockout (5 failures -> 15 min lock)
 */

export const TOTP_PERIOD_S = 30;
export const TOTP_DIGITS = 6;
export const MFA_MAX_FAILED_ATTEMPTS = 5;
export const MFA_LOCKOUT_MS = 15 * 60 * 1000;
export const MFA_STEP_UP_TTL_MS = 120 * 1000;
export const MFA_STEP_UP_HEADER = "x-fazer-step-up-token";
export const MFA_RECOVERY_CODE_COUNT = 8;
export const MFA_PASSWORD_MIN_LENGTH = 8;
export const MFA_PASSWORD_MAX_LENGTH = 128;

export const MFA_ACTION_SCOPES = [
  "send",
  "bridge",
  "swap",
  "gateway",
  "vault",
  "settings",
  "security",
  "2fa_manage",
] as const;
export type MfaActionScope = (typeof MFA_ACTION_SCOPES)[number];

/** Tier 2 outbound fund scopes: Passkey -> 6-Digit Payment PIN ONLY (Google Authenticator is strictly forbidden). */
export const TIER2_PAYMENT_SCOPES: ReadonlySet<MfaActionScope> = new Set([
  "send",
  "bridge",
  "swap",
  "gateway",
  "vault",
]);

export function isTier2PaymentScope(scope: MfaActionScope): boolean {
  return TIER2_PAYMENT_SCOPES.has(scope);
}

/** How a step-up challenge was answered; recorded on each minted token. */
export type MfaStepUpMethod = "passkey" | "totp" | "pin" | "password";

/** Scopes where a step-up changes the account's own security posture rather than moving funds. */
const SECURITY_POSTURE_SCOPES: ReadonlySet<MfaActionScope> = new Set(["security", "2fa_manage", "settings"]);

/**
 * Returns false when Google Authenticator (TOTP) is attempted on a Tier 2 outbound payment scope or
 * a security-posture scope. TOTP is a single synchronized-secret factor: on its own it must never
 * mint payment approvals, add or remove passkeys, change the 2FA security password, or loosen spend
 * limits - those demand possession proof (passkey, Payment PIN or security/approval password).
 */
export function isStepUpMethodAllowedForScope(
  scope: MfaActionScope,
  method: MfaStepUpMethod,
): boolean {
  if ((isTier2PaymentScope(scope) || SECURITY_POSTURE_SCOPES.has(scope)) && method === "totp") return false;
  return true;
}

// --- Base32 (RFC 4648) --------------------------------------------------------------------------

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error("Invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// --- RFC 6238 TOTP ------------------------------------------------------------------------------

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function buildTotpUri(p: { secret: string; accountName: string; issuer?: string }): string {
  const issuer = p.issuer ?? "Fazer";
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(p.accountName)}`;
  const params = new URLSearchParams({
    secret: p.secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_S),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function computeTotpCode(secretBase32: string, step: bigint): string {
  const key = base32Decode(secretBase32);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(step);
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const mod = 10 ** TOTP_DIGITS;
  return String(binary % mod).padStart(TOTP_DIGITS, "0");
}

export function currentTotpStep(now: Date = new Date()): bigint {
  return BigInt(Math.floor(now.getTime() / 1000 / TOTP_PERIOD_S));
}

export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  opts: { now?: Date; window?: number; lastStep?: bigint | null } = {},
): { ok: true; step: bigint } | { ok: false; reason: "invalid" | "replayed" } {
  const code = rawCode.replace(/[\s-]/g, "");
  if (!/^\d{6}$/.test(code)) return { ok: false, reason: "invalid" };
  const baseStep = currentTotpStep(opts.now);
  const win = opts.window ?? 1;
  const codeBuf = Buffer.from(code, "utf8");

  for (let delta = -win; delta <= win; delta++) {
    const candidateStep = baseStep + BigInt(delta);
    if (candidateStep < 0n) continue;
    const expected = computeTotpCode(secretBase32, candidateStep);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (expectedBuf.length === codeBuf.length && timingSafeEqual(expectedBuf, codeBuf)) {
      if (opts.lastStep !== null && opts.lastStep !== undefined && candidateStep <= opts.lastStep) {
        return { ok: false, reason: "replayed" };
      }
      return { ok: true, step: candidateStep };
    }
  }
  return { ok: false, reason: "invalid" };
}

// --- AES-256-GCM Secret Encryption --------------------------------------------------------------

/**
 * Resolves the 32-byte AES-256-GCM key for encrypting TOTP secrets at rest.
 * Prefers `MFA_ENCRYPTION_KEY` when set; otherwise derives a dedicated 256-bit HKDF subkey from
 * `BETTER_AUTH_SECRET` so deployments never break while failing closed if neither secret exists.
 */
function deriveMfaKeyFromRaw(raw: string): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return Buffer.from(hkdfSync("sha256", raw, "fazer:mfa-key:v1", "aes-256-gcm", 32));
}

export function resolveMfaEncryptionKey(env: Record<string, string | undefined> = process.env): Buffer {
  const explicit = env.MFA_ENCRYPTION_KEY?.trim();
  if (explicit) return deriveMfaKeyFromRaw(explicit);
  const authSecret = env.BETTER_AUTH_SECRET?.trim();
  if (authSecret && authSecret.length >= 32) {
    return Buffer.from(hkdfSync("sha256", authSecret, "fazer:mfa-totp-aes-256-gcm:v1", "totp-secret", 32));
  }
  throw new Error("MFA_ENCRYPTION_KEY (or BETTER_AUTH_SECRET >= 32 chars) must be configured");
}

/** Optional previous encryption key (`MFA_ENCRYPTION_KEY_PREVIOUS`) for zero-downtime key rotation. */
export function resolvePreviousMfaEncryptionKey(
  env: Record<string, string | undefined> = process.env,
): Buffer | null {
  const previous = env.MFA_ENCRYPTION_KEY_PREVIOUS?.trim();
  return previous ? deriveMfaKeyFromRaw(previous) : null;
}

export function encryptTotpSecret(plaintext: string, key: Buffer = resolveMfaEncryptionKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

function decryptTotpWithKey(iv: Buffer, tag: Buffer, ciphertext: Buffer, key: Buffer): string {
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function decryptTotpSecret(
  encoded: string,
  key: Buffer = resolveMfaEncryptionKey(),
  previousKey: Buffer | null = resolvePreviousMfaEncryptionKey(),
): string {
  const parts = encoded.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted TOTP payload format");
  }
  const iv = Buffer.from(parts[1], "base64");
  const tag = Buffer.from(parts[2], "base64");
  const ciphertext = Buffer.from(parts[3], "base64");
  try {
    return decryptTotpWithKey(iv, tag, ciphertext, key);
  } catch (primaryErr) {
    if (!previousKey) throw primaryErr;
    return decryptTotpWithKey(iv, tag, ciphertext, previousKey);
  }
}

// --- Recovery Codes -----------------------------------------------------------------------------

const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function normalizeRecoveryCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

export function generateRecoveryCodes(countToMake: number = MFA_RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  for (let i = 0; i < countToMake; i++) {
    const bytes = randomBytes(8);
    let raw = "";
    for (let j = 0; j < 8; j++) {
      raw += RECOVERY_ALPHABET[bytes[j] % RECOVERY_ALPHABET.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

export function hashRecoveryCode(rawCode: string, saltHex: string): string {
  const normalized = normalizeRecoveryCode(rawCode);
  return scryptSync(normalized, saltHex, 32, { N: 16384, r: 8, p: 1 }).toString("hex");
}

export function verifyRecoveryCodeHash(rawCode: string, saltHex: string, expectedHashHex: string): boolean {
  const computed = Buffer.from(hashRecoveryCode(rawCode, saltHex), "hex");
  const expected = Buffer.from(expectedHashHex, "hex");
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

// --- Security Password --------------------------------------------------------------------------

export function validateMfaPassword(password: string): string | null {
  if (password.length < MFA_PASSWORD_MIN_LENGTH) {
    return `Security password must be at least ${MFA_PASSWORD_MIN_LENGTH} characters`;
  }
  if (password.length > MFA_PASSWORD_MAX_LENGTH) {
    return `Security password must be at most ${MFA_PASSWORD_MAX_LENGTH} characters`;
  }
  return null;
}

export async function hashMfaPassword(password: string): Promise<string> {
  return hashPassword(password);
}

export async function verifyMfaPasswordHash(password: string, hash: string): Promise<boolean> {
  return verifyPassword({ hash, password });
}

// --- Database Operations ------------------------------------------------------------------------

export interface MfaStatus {
  enabled: boolean;
  totpConfigured: boolean;
  hasPasskey: boolean;
  passkeyCount: number;
  hasPin: boolean;
  hasSecurityPassword: boolean;
  preferredMethod: MfaPreferredMethod;
  requireInternal2fa: boolean;
  recoveryCodesRemaining: number;
  lockedUntil: Date | null;
}

export async function isTwoFactorEnabled(database: Database, userId: string): Promise<boolean> {
  const [row] = await database
    .select({ enabled: userMfaSettings.enabled })
    .from(userMfaSettings)
    .where(eq(userMfaSettings.userId, userId))
    .limit(1);
  return row?.enabled === true;
}

/**
 * The mfaVerified/twoStepVerified flags a fresh session row is minted with. Fails closed: when
 * either policy query errors, the flag is false (not "verified"), so a degraded read can never
 * mint a session that slips past the 2FA/2SV login gates - a user with nothing configured still
 * clears them, because the gates re-check the live policy once the read recovers.
 */
export async function sessionMfaVerificationFlags(
  database: Database,
  userId: string,
): Promise<{ mfaVerified: boolean; twoStepVerified: boolean }> {
  const [mfa, twoStep] = await Promise.all([
    isTwoFactorEnabled(database, userId).then((v) => ({ ok: true as const, enabled: v })).catch(() => ({ ok: false as const })),
    isTwoStepEnabled(database, userId).then((v) => ({ ok: true as const, enabled: v })).catch(() => ({ ok: false as const })),
  ]);
  if (!mfa.ok || !twoStep.ok) {
    log.warn("session minted with unverified MFA/2SV flags: policy read failed", { mfaRead: mfa.ok, twoStepRead: twoStep.ok });
  }
  return {
    mfaVerified: mfa.ok ? !mfa.enabled : false,
    twoStepVerified: twoStep.ok ? !twoStep.enabled : false,
  };
}

export async function getTwoFactorPolicy(
  database: Database,
  userId: string,
): Promise<{ enabled: boolean; requireInternal2fa: boolean }> {
  const [row] = await database
    .select({
      enabled: userMfaSettings.enabled,
      requireInternal2fa: userMfaSettings.requireInternal2fa,
    })
    .from(userMfaSettings)
    .where(eq(userMfaSettings.userId, userId))
    .limit(1);
  return {
    enabled: row?.enabled === true,
    requireInternal2fa: row?.requireInternal2fa === true,
  };
}

export async function setRequireInternal2fa(
  database: Database,
  userId: string,
  requireInternal2fa: boolean,
): Promise<void> {
  await database
    .update(userMfaSettings)
    .set({ requireInternal2fa, updatedAt: new Date() })
    .where(eq(userMfaSettings.userId, userId));
}

export async function getMfaStatus(database: Database, userId: string, now: Date = new Date()): Promise<MfaStatus> {
  const [[settings], [pkRow], [rcRow], [apRow]] = await Promise.all([
    database.select().from(userMfaSettings).where(eq(userMfaSettings.userId, userId)).limit(1),
    database.select({ count: count() }).from(passkeys).where(eq(passkeys.userId, userId)),
    database
      .select({ count: count() })
      .from(userMfaRecoveryCodes)
      .where(and(eq(userMfaRecoveryCodes.userId, userId), isNull(userMfaRecoveryCodes.usedAt))),
    database.select({ hash: approvalPasswords.hash }).from(approvalPasswords).where(eq(approvalPasswords.userId, userId)).limit(1),
  ]);
  const passkeyCount = Number(pkRow?.count ?? 0);
  const hasPasskey = passkeyCount > 0;
  const hasPin = typeof apRow?.hash === "string" && isPinHash(apRow.hash);
  const hasSecurityPassword = !hasPin && Boolean(settings?.securityPasswordHash);
  return {
    enabled: settings?.enabled === true,
    totpConfigured: Boolean(settings?.totpSecretEnc && settings?.totpVerifiedAt),
    hasPasskey,
    passkeyCount,
    hasPin,
    hasSecurityPassword,
    preferredMethod: settings?.preferredMethod ?? (hasPasskey ? "passkey" : "totp"),
    requireInternal2fa: settings?.requireInternal2fa === true,
    recoveryCodesRemaining: Number(rcRow?.count ?? 0),
    lockedUntil: settings?.lockedUntil && settings.lockedUntil > now ? settings.lockedUntil : null,
  };
}

/** The `/api/me` slice of `MfaStatus`; passkey count and the PIN flag already ride `approvalStatus`. */
export type MeMfaSummary = Pick<
  MfaStatus,
  "enabled" | "totpConfigured" | "hasPasskey" | "hasPin" | "hasSecurityPassword" | "requireInternal2fa"
>;

/** Build the `/api/me` MFA fields from a `userMfaSettings` row plus facts `approvalStatus` already read. */
export function meMfaSummaryFromRow(
  settingsRow: Pick<typeof userMfaSettings.$inferSelect,
    "enabled" | "totpSecretEnc" | "totpVerifiedAt" | "securityPasswordHash" | "requireInternal2fa"
  > | undefined,
  known: { hasPasskey: boolean; hasPin: boolean },
): MeMfaSummary {
  return {
    enabled: settingsRow?.enabled === true,
    totpConfigured: Boolean(settingsRow?.totpSecretEnc && settingsRow?.totpVerifiedAt),
    hasPasskey: known.hasPasskey,
    hasPin: known.hasPin,
    hasSecurityPassword: !known.hasPin && Boolean(settingsRow?.securityPasswordHash),
    requireInternal2fa: settingsRow?.requireInternal2fa === true,
  };
}

/**
 * Lean `/api/me` MFA lookup: one `userMfaSettings` read instead of `getMfaStatus`'s four
 * (the passkey count and PIN flag arrive via `known`; the recovery-code count is unused there).
 */
export async function getMeMfaSummary(
  database: Database,
  userId: string,
  known: { hasPasskey: boolean; hasPin: boolean },
): Promise<MeMfaSummary> {
  const [settingsRow] = await database
    .select()
    .from(userMfaSettings)
    .where(eq(userMfaSettings.userId, userId))
    .limit(1);
  return meMfaSummaryFromRow(settingsRow, known);
}

export async function getMfaMethods(
  database: Database,
  userId: string,
): Promise<{ totp: boolean; passkey: boolean; pin: boolean; password: boolean }> {
  const status = await getMfaStatus(database, userId);
  return {
    totp: status.totpConfigured || status.enabled,
    passkey: status.hasPasskey,
    pin: status.hasPin,
    password: status.hasSecurityPassword,
  };
}

export async function savePendingTotpSecret(
  database: Database,
  userId: string,
  secretBase32: string,
  key?: Buffer,
): Promise<void> {
  const encrypted = encryptTotpSecret(secretBase32, key);
  await database
    .insert(userMfaSettings)
    .values({
      userId,
      enabled: false,
      totpSecretEnc: encrypted,
      totpVerifiedAt: null,
      lastTotpStep: null,
    })
    .onConflictDoUpdate({
      target: userMfaSettings.userId,
      set: {
        totpSecretEnc: encrypted,
        totpVerifiedAt: null,
        lastTotpStep: null,
        updatedAt: new Date(),
      },
    });
}

export async function verifyPendingTotpSetup(
  database: Database,
  userId: string,
  code: string,
  opts: { now?: Date; key?: Buffer } = {},
): Promise<{ ok: true } | { ok: false; reason: "not_started" | "invalid" | "replayed" }> {
  const now = opts.now ?? new Date();
  const [row] = await database
    .select()
    .from(userMfaSettings)
    .where(eq(userMfaSettings.userId, userId))
    .limit(1);
  if (!row?.totpSecretEnc) return { ok: false, reason: "not_started" };
  const secret = decryptTotpSecret(row.totpSecretEnc, opts.key);
  const check = verifyTotpCode(secret, code, { now, lastStep: row.lastTotpStep });
  if (!check.ok) return { ok: false, reason: check.reason };
  await database
    .update(userMfaSettings)
    .set({ totpVerifiedAt: now, lastTotpStep: check.step, updatedAt: now })
    .where(eq(userMfaSettings.userId, userId));
  return { ok: true };
}

export async function storeRecoveryCodes(database: Database, userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes(MFA_RECOVERY_CODE_COUNT);
  const rows = codes.map((code) => {
    const salt = randomBytes(16).toString("hex");
    return {
      userId,
      codeSalt: salt,
      codeHash: hashRecoveryCode(code, salt),
    };
  });
  await database.transaction(async (tx) => {
    await tx.delete(userMfaRecoveryCodes).where(eq(userMfaRecoveryCodes.userId, userId));
    await tx.insert(userMfaRecoveryCodes).values(rows);
  });
  return codes;
}

export async function completeTwoFactorEnrollment(
  database: Database,
  p: {
    userId: string;
    sessionId?: string;
    securityPassword?: string;
    preferredMethod?: MfaPreferredMethod;
    now?: Date;
  },
): Promise<
  | { ok: true; recoveryCodes: string[] }
  | { ok: false; reason: "already_enabled" | "totp_not_verified" | "second_method_required" | "weak_password"; message: string }
> {
  const now = p.now ?? new Date();
  const [mfa] = await database
    .select()
    .from(userMfaSettings)
    .where(eq(userMfaSettings.userId, p.userId))
    .limit(1);
  // Enrollment is a one-way door: re-completing it on an active account used to silently rewrite
  // the security password and regenerate (invalidating) the recovery codes. Once enabled, the only
  // path back is an explicit disable, which already invalidates every other session.
  if (mfa?.enabled) {
    return { ok: false, reason: "already_enabled", message: "Two-factor authentication is already enabled. Disable it first to set it up again." };
  }
  if (!mfa?.totpSecretEnc || !mfa.totpVerifiedAt) {
    return { ok: false, reason: "totp_not_verified", message: "Verify your authenticator app first" };
  }

  let passwordHash = mfa.securityPasswordHash;
  let passwordSetAt = mfa.securityPasswordSetAt;

  if (p.securityPassword !== undefined) {
    const problem = validateMfaPassword(p.securityPassword);
    if (problem) return { ok: false, reason: "weak_password", message: problem };
    passwordHash = await hashMfaPassword(p.securityPassword);
    passwordSetAt = now;
  }

  const [pkRow] = await database
    .select({ count: count() })
    .from(passkeys)
    .where(eq(passkeys.userId, p.userId));
  const hasPasskey = Number(pkRow?.count ?? 0) > 0;

  if (!hasPasskey && !passwordHash) {
    return {
      ok: false,
      reason: "second_method_required",
      message: "Add a passkey or set a 2FA security password to finish setup",
    };
  }

  const preferred: MfaPreferredMethod = p.preferredMethod ?? (hasPasskey ? "passkey" : "password");
  const recoveryCodes = generateRecoveryCodes(MFA_RECOVERY_CODE_COUNT);
  const recoveryRows = recoveryCodes.map((code) => {
    const salt = randomBytes(16).toString("hex");
    return {
      userId: p.userId,
      codeSalt: salt,
      codeHash: hashRecoveryCode(code, salt),
    };
  });

  await database.transaction(async (tx) => {
    await tx
      .update(userMfaSettings)
      .set({
        enabled: true,
        enabledAt: now,
        securityPasswordHash: passwordHash,
        securityPasswordSetAt: passwordSetAt,
        preferredMethod: preferred,
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      })
      .where(eq(userMfaSettings.userId, p.userId));

    await tx.delete(userMfaRecoveryCodes).where(eq(userMfaRecoveryCodes.userId, p.userId));
    await tx.insert(userMfaRecoveryCodes).values(recoveryRows);

    if (p.sessionId) {
      await tx.update(sessions).set({ mfaVerified: true }).where(eq(sessions.id, p.sessionId));
    }

    // Bot commands and reply triggers can never answer an interactive 2FA prompt, turning 2FA
    // on atomically disables both social payment channels so no path keeps paying past it.
    const [social] = await tx
      .select({ xRepliesFrom: settings.xRepliesFrom, telegramBotFrom: settings.telegramBotFrom })
      .from(settings)
      .where(eq(settings.userId, p.userId))
      .limit(1);
    if (social?.xRepliesFrom || social?.telegramBotFrom) {
      await tx
        .update(settings)
        .set({ xRepliesFrom: null, telegramBotFrom: null })
        .where(eq(settings.userId, p.userId));
      await tx.insert(settingsAudit).values({
        userId: p.userId,
        changes: {
          ...(social.xRepliesFrom ? { xReplies: { from: true, to: false } } : {}),
          ...(social.telegramBotFrom ? { telegramBot: { from: true, to: false } } : {}),
        },
        approved: true,
      });
    }
  });

  return { ok: true, recoveryCodes };
}

export type MfaVerifyFailure =
  | { ok: false; reason: "not_enabled" }
  | { ok: false; reason: "locked"; lockedUntil: Date }
  | { ok: false; reason: "invalid"; attemptsLeft: number }
  | { ok: false; reason: "replayed"; attemptsLeft: number }
  | { ok: false; reason: "password_not_set" };

async function recordFailureTx(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  userId: string,
  prevFailures: number,
  now: Date,
): Promise<{ lockedUntil: Date | null; attemptsLeft: number }> {
  const failures = prevFailures + 1;
  const shouldLock = failures >= MFA_MAX_FAILED_ATTEMPTS;
  const lockedUntil = shouldLock ? new Date(now.getTime() + MFA_LOCKOUT_MS) : null;
  await tx
    .update(userMfaSettings)
    .set({
      failedAttempts: shouldLock ? 0 : failures,
      ...(lockedUntil ? { lockedUntil } : {}),
      updatedAt: now,
    })
    .where(eq(userMfaSettings.userId, userId));
  return {
    lockedUntil,
    attemptsLeft: shouldLock ? 0 : MFA_MAX_FAILED_ATTEMPTS - failures,
  };
}

export async function verifyUserTotp(
  database: Database,
  p: { userId: string; code: string; now?: Date; key?: Buffer },
): Promise<{ ok: true } | MfaVerifyFailure> {
  const now = p.now ?? new Date();
  return database.transaction(async (tx): Promise<{ ok: true } | MfaVerifyFailure> => {
    const [row] = await tx
      .select()
      .from(userMfaSettings)
      .where(eq(userMfaSettings.userId, p.userId))
      .for("update");
    if (!row || !row.enabled || !row.totpSecretEnc) return { ok: false, reason: "not_enabled" };
    if (row.lockedUntil && row.lockedUntil > now) {
      return { ok: false, reason: "locked", lockedUntil: row.lockedUntil };
    }

    const secret = decryptTotpSecret(row.totpSecretEnc, p.key);
    const check = verifyTotpCode(secret, p.code, { now, lastStep: row.lastTotpStep });
    if (check.ok) {
      await tx
        .update(userMfaSettings)
        .set({ lastTotpStep: check.step, failedAttempts: 0, lockedUntil: null, updatedAt: now })
        .where(eq(userMfaSettings.userId, p.userId));
      return { ok: true };
    }

    const fail = await recordFailureTx(tx, p.userId, row.failedAttempts, now);
    if (fail.lockedUntil) return { ok: false, reason: "locked", lockedUntil: fail.lockedUntil };
    return { ok: false, reason: check.reason, attemptsLeft: fail.attemptsLeft };
  });
}

export async function verifyUserMfaPassword(
  database: Database,
  p: { userId: string; password: string; now?: Date },
): Promise<{ ok: true } | MfaVerifyFailure> {
  const now = p.now ?? new Date();
  return database.transaction(async (tx): Promise<{ ok: true } | MfaVerifyFailure> => {
    const [row] = await tx
      .select()
      .from(userMfaSettings)
      .where(eq(userMfaSettings.userId, p.userId))
      .for("update");
    if (!row || !row.enabled) return { ok: false, reason: "not_enabled" };
    if (!row.securityPasswordHash) return { ok: false, reason: "password_not_set" };
    if (row.lockedUntil && row.lockedUntil > now) {
      return { ok: false, reason: "locked", lockedUntil: row.lockedUntil };
    }

    const valid = await verifyMfaPasswordHash(p.password, row.securityPasswordHash);
    if (valid) {
      if (row.failedAttempts > 0 || row.lockedUntil) {
        await tx
          .update(userMfaSettings)
          .set({ failedAttempts: 0, lockedUntil: null, updatedAt: now })
          .where(eq(userMfaSettings.userId, p.userId));
      }
      return { ok: true };
    }

    const fail = await recordFailureTx(tx, p.userId, row.failedAttempts, now);
    if (fail.lockedUntil) return { ok: false, reason: "locked", lockedUntil: fail.lockedUntil };
    return { ok: false, reason: "invalid", attemptsLeft: fail.attemptsLeft };
  });
}

/**
 * Verifies the user's 6-digit Payment PIN for 2FA login unlock or step-up token minting.
 * Enforces strict 5-attempt / 15-minute lockout via `checkPassword(..., { expectedKind: "pin" })`.
 */
export async function verifyUserMfaPin(
  database: Database,
  p: { userId: string; pin: string; mode?: "login" | "step-up"; now?: Date },
): Promise<{ ok: true } | MfaVerifyFailure> {
  const now = p.now ?? new Date();
  if (p.mode !== "step-up") {
    const [mfa] = await database
      .select({ enabled: userMfaSettings.enabled })
      .from(userMfaSettings)
      .where(eq(userMfaSettings.userId, p.userId))
      .limit(1);
    if (!mfa?.enabled) return { ok: false, reason: "not_enabled" };
  }

  const checked = await checkPassword(database, {
    userId: p.userId,
    password: p.pin,
    expectedKind: "pin",
    now,
  });
  if (checked.ok) return { ok: true };
  if (checked.reason === "password_not_set") return { ok: false, reason: "password_not_set" };
  if (checked.reason === "password_locked") {
    return { ok: false, reason: "locked", lockedUntil: checked.lockedUntil };
  }
  return { ok: false, reason: "invalid", attemptsLeft: checked.attemptsLeft };
}

export async function verifyAndConsumeRecoveryCode(
  database: Database,
  p: { userId: string; code: string; now?: Date },
): Promise<{ ok: true; remaining: number } | MfaVerifyFailure> {
  const now = p.now ?? new Date();
  return database.transaction(async (tx): Promise<{ ok: true; remaining: number } | MfaVerifyFailure> => {
    const [settings] = await tx
      .select()
      .from(userMfaSettings)
      .where(eq(userMfaSettings.userId, p.userId))
      .for("update");
    if (!settings || !settings.enabled) return { ok: false, reason: "not_enabled" };
    if (settings.lockedUntil && settings.lockedUntil > now) {
      return { ok: false, reason: "locked", lockedUntil: settings.lockedUntil };
    }

    const unused = await tx
      .select()
      .from(userMfaRecoveryCodes)
      .where(and(eq(userMfaRecoveryCodes.userId, p.userId), isNull(userMfaRecoveryCodes.usedAt)));

    const matched = unused.find((r) => verifyRecoveryCodeHash(p.code, r.codeSalt, r.codeHash));
    if (matched) {
      const [consumed] = await tx
        .update(userMfaRecoveryCodes)
        .set({ usedAt: now })
        .where(and(eq(userMfaRecoveryCodes.id, matched.id), isNull(userMfaRecoveryCodes.usedAt)))
        .returning({ id: userMfaRecoveryCodes.id });
      if (consumed) {
        await tx
          .update(userMfaSettings)
          .set({ failedAttempts: 0, lockedUntil: null, updatedAt: now })
          .where(eq(userMfaSettings.userId, p.userId));
        return { ok: true, remaining: unused.length - 1 };
      }
    }

    const fail = await recordFailureTx(tx, p.userId, settings.failedAttempts, now);
    if (fail.lockedUntil) return { ok: false, reason: "locked", lockedUntil: fail.lockedUntil };
    return { ok: false, reason: "invalid", attemptsLeft: fail.attemptsLeft };
  });
}

export async function markSessionMfaVerified(database: Database, sessionId: string): Promise<void> {
  await database.update(sessions).set({ mfaVerified: true }).where(eq(sessions.id, sessionId));
}

export async function disableTwoFactor(
  database: Database,
  p: { userId: string; currentSessionId: string; now?: Date },
): Promise<void> {
  const now = p.now ?? new Date();
  await database.transaction(async (tx) => {
    await tx
      .update(userMfaSettings)
      .set({
        enabled: false,
        totpSecretEnc: null,
        totpVerifiedAt: null,
        lastTotpStep: null,
        securityPasswordHash: null,
        securityPasswordSetAt: null,
        failedAttempts: 0,
        lockedUntil: null,
        enabledAt: null,
        updatedAt: now,
      })
      .where(eq(userMfaSettings.userId, p.userId));
    await tx.delete(userMfaRecoveryCodes).where(eq(userMfaRecoveryCodes.userId, p.userId));
    await tx.delete(mfaStepUpTokens).where(eq(mfaStepUpTokens.userId, p.userId));
    // Security invariant: disabling 2FA invalidates all other active sessions.
    await tx
      .delete(sessions)
      .where(and(eq(sessions.userId, p.userId), ne(sessions.id, p.currentSessionId)));
  });
}

// --- Step-Up Proof Tokens -----------------------------------------------------------------------

function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

/**
 * Encodes a step-up token's action scope, optionally binding it to a specific action payload hash
 * so a 120s token minted for one recipient/amount cannot be replayed on a different target.
 */
export function encodeStepUpScope(actionScope: MfaActionScope, actionHash?: string | null): string {
  const clean = actionHash?.trim();
  if (!clean) return actionScope;
  const digest = createHash("sha256").update(clean, "utf8").digest("hex").slice(0, 32);
  return `${actionScope}:${digest}`;
}

export async function mintMfaStepUpToken(
  database: Database,
  p: { userId: string; actionScope: MfaActionScope; method: MfaStepUpMethod; actionHash?: string | null; now?: Date },
): Promise<{ token: string; expiresAt: Date }> {
  const now = p.now ?? new Date();
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + MFA_STEP_UP_TTL_MS);
  await database.insert(mfaStepUpTokens).values({
    userId: p.userId,
    tokenHash: hashToken(token),
    actionScope: encodeStepUpScope(p.actionScope, p.actionHash),
    method: p.method,
    expiresAt,
    createdAt: now,
  });
  return { token, expiresAt };
}

export async function consumeMfaStepUpToken(
  database: Database,
  p: { userId: string; actionScope: MfaActionScope; token: string; actionHash?: string | null; now?: Date },
): Promise<{ method: MfaStepUpMethod } | null> {
  const now = p.now ?? new Date();
  const [consumed] = await database
    .update(mfaStepUpTokens)
    .set({ consumedAt: now })
    .where(
      and(
        eq(mfaStepUpTokens.tokenHash, hashToken(p.token)),
        eq(mfaStepUpTokens.userId, p.userId),
        eq(mfaStepUpTokens.actionScope, encodeStepUpScope(p.actionScope, p.actionHash)),
        isNull(mfaStepUpTokens.consumedAt),
        gt(mfaStepUpTokens.expiresAt, now),
      ),
    )
    .returning({ id: mfaStepUpTokens.id, method: mfaStepUpTokens.method });
  return consumed ? { method: consumed.method as MfaStepUpMethod } : null;
}

export type MfaStepUpCheck =
  | { ok: true; verified: boolean; method?: MfaStepUpMethod }
  | { ok: false; response: Response };

/**
 * Checks the request's 2FA step-up token (header or body) against the user's policy and reports what
 * it proved:
 * - Always required for external outbound funds and security/account mutations when 2FA is enabled.
 * - When `isInternal: true`, required only with `require_internal_2fa === true`; a token the caller
 *   sent anyway is still consumed and reported, so one completed challenge can stand in for the
 *   payment approval downstream (`verifiedMfaMethod`).
 * `{ ok: false, response }` carries the `403 STEP_UP_2FA_REQUIRED` reply; `verified` + `method` mean a
 * token was consumed and which challenge answered it.
 */
export async function verifyTwoFactorStepUp(
  request: Request,
  p: {
    userId: string;
    actionScope: MfaActionScope;
    actionHash?: string | null;
    isInternal?: boolean;
    bodyStepUpToken?: string | null;
    database?: Database;
    now?: Date;
  },
): Promise<MfaStepUpCheck> {
  const database = p.database ?? getDb();
  const policy = await getTwoFactorPolicy(database, p.userId);
  const required = policy.enabled && !(p.isInternal === true && !policy.requireInternal2fa);

  const token = request.headers.get(MFA_STEP_UP_HEADER)?.trim() || p.bodyStepUpToken?.trim() || "";
  if (!token) {
    return required
      ? {
          ok: false,
          response: apiError(403, "STEP_UP_2FA_REQUIRED", "Two-factor verification is required to authorize this action."),
        }
      : { ok: true, verified: false };
  }

  const consumed = await consumeMfaStepUpToken(database, {
    userId: p.userId,
    actionScope: p.actionScope,
    actionHash: p.actionHash,
    token,
    now: p.now,
  });
  if (!consumed) {
    return required
      ? {
          ok: false,
          response: apiError(403, "STEP_UP_2FA_REQUIRED", "Two-factor verification expired or invalid. Please verify again."),
        }
      : { ok: true, verified: false };
  }
  if (!isStepUpMethodAllowedForScope(p.actionScope, consumed.method)) {
    return {
      ok: false,
      response: apiError(
        403,
        "FORBIDDEN",
        "Google Authenticator cannot approve this action on its own. Use your Passkey, 6-digit Payment PIN, or password.",
      ),
    };
  }
  return { ok: true, verified: true, method: consumed.method };
}

/**
 * Reusable server-side guard for outbound fund flows and high-risk security mutations.
 * - Always enforced for external outbound funds and security/account mutations when 2FA is enabled.
 * - When `isInternal: true`, exempt when `require_internal_2fa === false` (default) and enforced
 *   when `require_internal_2fa === true`.
 * Returns `null` when allowed, or a `403 STEP_UP_2FA_REQUIRED` Response when blocked.
 */
export async function requireTwoFactorStepUp(
  request: Request,
  p: {
    userId: string;
    actionScope: MfaActionScope;
    actionHash?: string | null;
    isInternal?: boolean;
    bodyStepUpToken?: string | null;
    database?: Database;
    now?: Date;
  },
): Promise<Response | null> {
  const check = await verifyTwoFactorStepUp(request, p);
  return check.ok ? null : check.response;
}

export function mfaVerifyErrorResponse(result: MfaVerifyFailure): Response {
  switch (result.reason) {
    case "not_enabled":
      return apiError(400, "BAD_REQUEST", "Two-factor authentication is not enabled on this account.");
    case "password_not_set":
      return apiError(400, "PASSWORD_NOT_SET", "No 2FA security password is set on this account.");
    case "locked": {
      const retryAfter = Math.max(1, Math.ceil((result.lockedUntil.getTime() - Date.now()) / 1000));
      return apiError(
        429,
        "MFA_LOCKED",
        `Too many failed attempts. Try again in ${Math.ceil(retryAfter / 60)} min.`,
        { headers: { "retry-after": String(retryAfter) } },
      );
    }
    case "replayed":
      return apiError(
        401,
        "MFA_INVALID_CODE",
        "This code was already used. Wait for the next 6-digit code.",
      );
    case "invalid":
      return apiError(
        401,
        "MFA_INVALID_CODE",
        result.attemptsLeft > 0
          ? `Invalid code. ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? "" : "s"} remaining.`
          : "Invalid code.",
      );
  }
}
