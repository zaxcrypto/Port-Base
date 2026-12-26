/**
 * v0.2.8 synced proxy allowlist - kept in exact 1-to-1 parity with `isAllowedProxyRequest` in
 * `apps/extension/src/sync-store.ts`. Any change here must be mirrored there (and vice versa).
 * Pure module: no client-only or server-only imports, so both the browser bridge
 * (extension-bridge.ts) and the edge proxy (proxy.ts) share one source of truth.
 */
const ALLOWED_PROXY_GET_EXACT = new Set([
  "/api/passkey/recovery",
  "/api/me",
  "/api/wallet",
  "/api/security/app-lock/status",
  "/api/extension/sync",
  "/api/settings/network-mode",
  "/api/tokenized-stocks",
  "/api/send/quote",
  "/api/verify/intents",
  "/api/payments",
  "/api/chat/calls/active",
  "/api/claim/linked",
  "/api/accounts",
  "/api/notifications",
  "/api/refunds",
  "/api/asset-detail",
  "/api/asset-activity",
  "/api/send/escrow-allowlist",
  "/api/users/search",
]);

const ALLOWED_PROXY_GET_PATTERNS = [
  /^\/api\/resolve\/[^/]+(?:\/[^/]+)*$/,
  /^\/api\/verify\/intents\/[^/]+$/,
  /^\/api\/payments\/[^/]+$/,
  /^\/api\/users\/[^/]+$/,
];

const ALLOWED_PROXY_PUT_EXACT = new Set([
  // The mode toggle must persist the server preference from inside the cookie-blocked panel frame; a 401 revert loop
  // is what fed the mainnet<->testnet oscillation.
  "/api/settings/network-mode",
]);

const ALLOWED_PROXY_POST_EXACT = new Set([
  "/api/passkey/recovery",
  "/api/send/quote",
  "/api/security/app-lock/verify",
  "/api/security/app-lock/lock",
  "/api/security/app-lock/extend",
  "/api/pin/verify",
  "/api/auth/2fa/verify/passkey/options",
  "/api/verify/intents",
  "/api/claim/linked",
  "/api/notifications/read",
  "/api/refunds/claim",
  "/api/gas/preflight",
  "/api/wallet/refresh",
]);

const ALLOWED_PROXY_POST_PATTERNS = [
  /^\/api\/verify\/intents\/[^/]+\/(execute|passkey|cancel)$/,
  /^\/api\/payments\/[^/]+\/refund$/,
];

const ALLOWED_PROXY_DELETE_EXACT = new Set(["/api/notifications", "/api/passkey/recovery"]);

/** Strict allowlist of Fazer API endpoints the extension worker may proxy. */
export function isProxyableApiPath(path: string, method = "GET"): boolean {
  const upper = method.toUpperCase();
  if (
    !path.startsWith("/api/") ||
    path.startsWith("//") ||
    path.includes("://") ||
    path.includes("\\") ||
    path.includes("\0")
  ) {
    return false;
  }
  const q = path.indexOf("?");
  const rawPathname = q === -1 ? path : path.slice(0, q);
  if (/%2e|%2f|%5c/i.test(rawPathname) || rawPathname.split("/").includes("..")) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(path, "https://fazer.invalid");
  } catch {
    return false;
  }
  if (parsed.origin !== "https://fazer.invalid" || !parsed.pathname.startsWith("/api/")) return false;
  const pathname = parsed.pathname;
  if (upper === "GET") {
    return (
      ALLOWED_PROXY_GET_EXACT.has(pathname) ||
      ALLOWED_PROXY_GET_PATTERNS.some((pattern) => pattern.test(pathname))
    );
  }
  if (upper === "PUT") {
    return ALLOWED_PROXY_PUT_EXACT.has(pathname);
  }
  if (upper === "POST") {
    return (
      ALLOWED_PROXY_POST_EXACT.has(pathname) ||
      ALLOWED_PROXY_POST_PATTERNS.some((pattern) => pattern.test(pathname))
    );
  }
  if (upper === "DELETE") {
    return ALLOWED_PROXY_DELETE_EXACT.has(pathname);
  }
  return false;
}
