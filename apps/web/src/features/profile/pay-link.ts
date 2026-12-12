/**
 * Pure helpers for the shareable public profile link (`/@<username>`).
 * No server-only imports, the send wizard prefill and tests share these.
 */
import { FAZER_USERNAME_REGEX, normalizeUsername } from "@/lib/username";

/** Builds the canonical public profile link (`/@<username>`; `/u/<username>` also resolves). */
export function buildPayLink(origin: string, username: string): string {
  const normalized = normalizeUsername(username);
  return `${origin}/@${encodeURIComponent(normalized)}`;
}

/**
 * Validates the `?fazer=` query param. Returns the normalized username, or null
 * when the value is not a valid Fazer ID (invalid input is ignored, never trusted).
 */
export function parseFazerParam(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = normalizeUsername(raw);
  if (!FAZER_USERNAME_REGEX.test(normalized)) return null;
  return normalized;
}
