/**
 * Pure Fazer ID (`@username`) helpers, no server-only imports, safe for client bundles.
 * `lib/profiles.ts` re-exports these so existing import sites keep working.
 */

export const FAZER_USERNAME_REGEX = /^[a-z0-9](?:[a-z0-9_.]{1,18}[a-z0-9])$/;
export const FAZER_CONSECUTIVE_PUNCT_REGEX = /(\.\.|__|\._|_\.)/;

export const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "fazer",
  "fazerpay",
  "dotspay",
  "support",
  "security",
  "system",
  "root",
  "api",
  "www",
  "help",
  "official",
  "mod",
  "moderator",
  "team",
  "staff",
  "null",
  "undefined",
  "wallet",
  "settings",
  "pay",
  "claim",
  "send",
  "bridge",
  "gateway",
  "vault",
  "vaults",
]);

export function normalizeUsername(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/^@+/, "").toLowerCase();
}

export function validateUsername(raw: string): { ok: true; username: string } | { ok: false; message: string } {
  const username = normalizeUsername(raw);
  if (!FAZER_USERNAME_REGEX.test(username)) {
    return { ok: false, message: "3-20 lowercase letters, numbers, _ or ." };
  }
  if ((username.match(/[a-z]/g) || []).length < 3) {
    return { ok: false, message: "Must contain at least 3 letters" };
  }
  if (FAZER_CONSECUTIVE_PUNCT_REGEX.test(username)) {
    return { ok: false, message: "Cannot contain consecutive punctuation (.., __, ._, _.)" };
  }
  if (RESERVED_USERNAMES.has(username)) {
    return { ok: false, message: `@${username} is reserved` };
  }
  return { ok: true, username };
}
