import { createHmac } from "node:crypto";

/**
 * Server-assisted pepper for v2 E2EE chat key backups.
 *
 * v1 backups wrap the private key with PBKDF2 keyed by nothing but the 4-8 digit Chat PIN, so a
 * database leak hands attackers an offline oracle they can brute-force in hours. v2 mixes a
 * server-held pepper into the KDF input: the wrapping key becomes `PBKDF2(pin | pepper)`, and the
 * pepper never leaves the server - clients receive only `HMAC(secret, userId)` through a
 * session-required, hard rate-limited endpoint. An attacker with the database cannot test even a
 * single PIN guess offline; online guessing is capped at a handful of attempts per hour.
 *
 * ROTATION: rotating `CHAT_BACKUP_PEPPER` invalidates every v2 backup written under the old one
 * (the KDF input no longer matches), so rotation is a re-wrap event - clients re-wrap on their next
 * successful unlock and must complete before the old secret is dropped. Until a rotation framework
 * exists, treat the pepper as a long-lived secret and protect it like the database itself.
 */
export function backupPepperSecret(): string | null {
  const env = process.env.CHAT_BACKUP_PEPPER?.trim();
  if (env && env.length >= 32) return env;
  if (process.env.NODE_ENV === "production") return null;
  // Development/test fallback only: predictable on purpose, so local backups stay openable across
  // machines. Production without the real secret fails closed at the endpoint instead.
  return "fazer-dev-only-chat-backup-pepper";
}

/** The per-user pepper a client mixes into its backup KDF. Hex-encoded HMAC, never the raw secret. */
export function userBackupPepper(userId: string): string | null {
  const secret = backupPepperSecret();
  if (!secret) return null;
  return createHmac("sha256", secret).update(`fazer-chat-backup-v1:${userId}`).digest("hex");
}
