/**
 * The root route's entry decision. Better Auth's session cookie is `__Secure-` prefixed on https
 * deployments and plain on http (see `sessionCookieHeader` in lib/session.ts), so both names count.
 */
export const SESSION_COOKIE_NAMES = [
  "__Secure-better-auth.session_token",
  "better-auth.session_token",
] as const;

/**
 * True when the request carries a session cookie. Presence only, `currentUser` still verifies the
 * token cryptographically and against the session table, so a stale cookie can never redirect-loop:
 * it simply renders the landing page like a signed-out visitor.
 */
export function hasSessionCookie(get: (name: string) => string | undefined): boolean {
  return SESSION_COOKIE_NAMES.some((name) => Boolean(get(name)));
}
