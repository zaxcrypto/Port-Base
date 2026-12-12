/**
 * X identifier patterns, kept apart from x.ts (which loads node:crypto) so browser code and the API
 * contract can use them.
 */

/** An X username: 1 to 15 letters, digits or underscores. */
export const X_USERNAME = /^[A-Za-z0-9_]{1,15}$/;

/** A numeric X user ID, the identity Fazer trusts. */
export const X_USER_ID = /^[0-9]{1,19}$/;

/** What someone typed as a handle, without a leading @ or surrounding spaces. */
export function cleanHandle(raw: string): string {
  return raw.trim().replace(/^@/, "");
}
