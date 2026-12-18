import type { NextRequest } from "next/server";
import { isProxyableApiPath } from "@/lib/extension-proxy-allowlist";
import { isPinnedExtensionOrigin, resolvePinnedExtensionIds } from "@/lib/fazer-extension-ids";
import { isCrossSiteRequest } from "@/lib/fetch-metadata";
import { apiError } from "@/lib/http";
import { log } from "@/lib/log";
import { mockMode } from "@/lib/mock-mode";
import { UUID_SEGMENT } from "./lib/uuid";

let warnedBadEntry = false;

function isAllowedExtensionOrigin(origin: string | null): boolean {
  // Fail closed: extension-only API access is never implicit. A deployment may intentionally opt
  // into local development with `*` in the list, but an absent/empty list allows nobody, and
  // production ignores both the wildcard and the dev-only list.
  if (!warnedBadEntry) {
    warnedBadEntry = true;
    const resolved = resolvePinnedExtensionIds({
      FAZER_EXTENSION_IDS: process.env.FAZER_EXTENSION_IDS,
      FAZER_EXTENSION_IDS_DEV: process.env.FAZER_EXTENSION_IDS_DEV,
      ALLOWED_EXTENSION_IDS: process.env.ALLOWED_EXTENSION_IDS,
      NODE_ENV: process.env.NODE_ENV,
    });
    if (resolved.invalid.length > 0) {
      log.warn("extension ID env contains entries that are not Chrome extension IDs; they are ignored");
    }
  }
  return isPinnedExtensionOrigin(origin);
}

/** API routes a signed-in user may call before finishing /setup (wallet, password, passkey). */
const SETUP_ALLOWED = ["/api/me", "/api/auth/", "/api/wallet", "/api/password", "/api/pin", "/api/passkey/", "/api/approvals", "/api/profile"];

/** Every API route refuses requests that another site starts (fetch-metadata.ts), before any route runs. */
export function proxy(request: NextRequest) {
  // TEMPORARY DUMMY (DOTS_API_MOCKS=1): until setup is finished, every other API route is refused, so
  // nothing past onboarding loads. Must be mirrored by a real check when the live backend is wired.
  const stage = request.cookies.get("fazer_mock_session")?.value;
  if (
    mockMode() &&
    (stage === "setup" || stage === "profile") &&
    !SETUP_ALLOWED.some((p) => request.nextUrl.pathname.startsWith(p))
  ) {
    return Response.json({ error: { code: "FORBIDDEN", message: "Finish setting up Fazer first" } }, { status: 403 });
  }
  const isCircleWebhookProbe =
    (request.nextUrl.pathname === "/api/webhooks/circle" ||
      request.nextUrl.pathname === "/api/webhooks/circle-testnet" ||
      request.nextUrl.pathname === "/api/webhooks/circle-gateway" ||
      request.nextUrl.pathname === "/api/webhooks/circle-gateway-testnet") &&
    (request.method === "HEAD" || request.method === "GET" || request.method === "OPTIONS");
  if (isCircleWebhookProbe) {
    return;
  }
  const origin = request.headers.get("origin");
  // The raw (still-encoded) pathname: the allowlist itself rejects %2e/%2f/%5c and "..", and
  // checking pre-normalization keeps an encoded slash from ever sneaking past it.
  const rawPath = new URL(request.url).pathname;
  const extensionAllowed = isAllowedExtensionOrigin(origin);
  // Only the Fazer browser extension's background worker (Origin: chrome-extension://<id>) may
  // proxy allowlisted reads and payment-intent mutations on behalf of a framed X Profile Pay sheet.
  // Browsers forbid websites from forging chrome-extension:// Origin headers. The route list is
  // the shared v0.2.8 allowlist (extension-proxy-allowlist.ts, mirrored by the extension's
  // sync-store.ts) plus the worker's own non-proxied endpoints below.
  const extraExtensionRoute =
    (request.method === "GET" &&
      (rawPath === "/api/notifications/latest" || rawPath === "/api/public/x-profile")) ||
    (request.method === "POST" &&
      (rawPath === "/api/notifications/push/subscribe" ||
        new RegExp(`^/api/chat/calls/${UUID_SEGMENT}/(decline|end)$`, "i").test(rawPath))) ||
    (request.method === "DELETE" && rawPath === "/api/notifications/push/unsubscribe");
  if (extensionAllowed && (isProxyableApiPath(rawPath, request.method) || extraExtensionRoute)) {
    return;
  }
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? request.nextUrl.host;
  if (!isCrossSiteRequest(request.method, request.headers, host)) return;
  log.warn("cross-site request refused", {
    path: request.nextUrl.pathname,
    method: request.method,
    site: request.headers.get("sec-fetch-site"),
    origin: request.headers.get("origin"),
  });
  return apiError(403, "CROSS_SITE_REQUEST", "Fazer only answers requests from its own pages");
}

// Webhook endpoints run their own signature/secret checks and are only ever called
// server-to-server (no Fetch Metadata headers to inspect), so the matcher skips them
// entirely: every other /api route still gets the cross-site refusal above.
export const config = { matcher: "/api/((?!webhooks/).*)" };
