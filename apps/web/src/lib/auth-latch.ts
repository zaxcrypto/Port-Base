"use client";

/**
 * Signed-out circuit breaker. The first verified 401 from a protected API read marks this tab
 * unauthenticated: every background reader then short-circuits to a local 401 instead of
 * re-firing requests the server can only refuse. A session probe (`AUTH_PROBE_HEADER`) is the
 * one read that still reaches the network while latched, and a signed-in answer releases it.
 */

let latched = false;

export function tripAuthLatch(): void {
  latched = true;
}

export function resetAuthLatch(): void {
  latched = false;
}

export function isAuthLatched(): boolean {
  return latched;
}

/** Unauthenticated GETs that must keep working while the latch is down. */
const PUBLIC_GET_PREFIXES = [
  "/api/auth/",
  "/api/health",
  "/api/webhooks/",
  "/api/public-profile",
  "/api/resolve",
  "/api/claim",
  "/api/oauth",
] as const;

/**
 * Session-only reads that live under the otherwise-public `/api/auth/` prefix
 * (2FA/2SV status probes mounted by signed-in surfaces).
 */
const PROTECTED_GET_PATHS = new Set(["/api/auth/2fa/status", "/api/auth/2sv/status"]);

/** True for `/api/*` reads that require a session; public endpoints never arm or read the latch. */
export function isProtectedApiGetPath(path: string): boolean {
  const pathname = path.split("?")[0] ?? "";
  if (!pathname.startsWith("/api/")) return false;
  if (PROTECTED_GET_PATHS.has(pathname)) return true;
  return !PUBLIC_GET_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** Header the session probe sets so its read still reaches the network while latched. */
export const AUTH_PROBE_HEADER = "x-fazer-auth-probe";

export function isAuthProbe(init?: RequestInit): boolean {
  if (!init?.headers) return false;
  return new Headers(init.headers).get(AUTH_PROBE_HEADER) === "1";
}

/** The 401 every latched protected GET answers with - shaped like the API's own auth failure. */
export function latchedResponse(): Response {
  return new Response(
    JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } }),
    { status: 401, headers: { "content-type": "application/json" } },
  );
}

export function resetAuthLatchForTests(): void {
  latched = false;
}
