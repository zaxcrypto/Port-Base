/**
 * Pure profile field validators, no server-only imports, safe for client bundles.
 */

export const BIO_MAX_LENGTH = 120;
export const DISPLAY_NAME_MAX_LENGTH = 60;

/**
 * Normalizes a bio for storage: trims whitespace, turns empty input into null,
 * and rejects anything over the 120 character limit (mirrors the DB check).
 */
export function sanitizeBio(
  raw: unknown,
): { ok: true; bio: string | null } | { ok: false; message: string } {
  if (raw === undefined) return { ok: false, message: "Missing bio" };
  if (raw === null) return { ok: true, bio: null };
  if (typeof raw !== "string") return { ok: false, message: "Bio must be text" };
  const trimmed = raw.trim();
  if (trimmed.length > BIO_MAX_LENGTH) {
    return { ok: false, message: `Bio must be ${BIO_MAX_LENGTH} characters or fewer` };
  }
  return { ok: true, bio: trimmed.length === 0 ? null : trimmed };
}
