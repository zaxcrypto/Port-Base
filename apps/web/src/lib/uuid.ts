/** Strict RFC 4122 UUID (v1-v5 shape): 8-4-4-4-12 lowercase-or-uppercase hex with hyphens. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Same shape without anchors, for embedding inside larger patterns. */
export const UUID_SEGMENT = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** True only for a canonical 36-char UUID string; rejects all-hyphen or wrong-segment shapes. */
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
