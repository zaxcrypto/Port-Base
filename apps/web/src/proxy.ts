import type { NextRequest } from "next/server";
import { isCrossSiteRequest } from "@/lib/fetch-metadata";
import { apiError } from "@/lib/http";
import { log } from "@/lib/log";
import { mockMode } from "@/lib/mock-mode";

const EXT_ID = /^[a-p]{32}$/;
let warnedWildcard = false;
let warnedBadEntry = false;

function isAllowedExtensionOrigin(origin: string | null): boolean {
  if (!origin || !origin.startsWith("chrome-extension://")) return false;
  const raw = process.env.ALLOWED_EXTENSION_IDS?.trim();
  // Fail closed: extension-only API access is never implicit. A deployment may intentionally opt
  // into local development with `ALLOWED_EXTENSION_IDS=*`, but an absent/empty list allows nobody.
  if (!raw) return false;
  const id = origin.slice("chrome-extension://".length).split("/")[0]?.trim() ?? "";
  if (!id) return false;
  const entries = raw.split(",").map((entry) => entry.trim()).filter(Boolean);
  const allowed: string[] = [];
  for (const entry of entries) {
    // `*` is a development convenience only: production ignores it entirely.
    if (entry === "*") {
      if (process.env.NODE_ENV !== "production") allowed.push(entry);
      else if (!warnedWildcard) {
        warnedWildcard = true;
        log.warn("ALLOWED_EXTENSION_IDS wildcard ignored in production");
      }
      continue;
    }
    if (!EXT_ID.test(entry)) {
      if (!warnedBadEntry) {
        warnedBadEntry = true;
        log.warn("ALLOWED_EXTENSION_IDS contains entries that are not Chrome extension IDs; they are ignored");
      }
      continue;
    }
    allowed.push(entry);
  }
  return allowed.includes("*") || allowed.includes(id);
}

/** API routes a signed-in user may call before finishing /setup (wallet, password, passkey). */
const SETUP_ALLOWED = ["/api/me", "/api/auth/", "/api/wallet", "/api/password", "/api/passkey/", "/api/approvals", "/api/profile"];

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
  const path = request.nextUrl.pathname;
  const extensionAllowed = isAllowedExtensionOrigin(origin);
  if (
    request.method === "GET" &&
    (path === "/api/notifications/latest" || path === "/api/extension/sync") &&
    extensionAllowed
  ) {
    return;
  }
  // Only the Fazer browser extension's background worker (Origin: chrome-extension://<id>) may
  // proxy allowlisted reads and payment-intent mutations on behalf of a framed X Profile Pay sheet.
  // Browsers forbid websites from forging chrome-extension:// Origin headers.
  const isExtensionGet =
    request.method === "GET" &&
    (path === "/api/me" ||
      path === "/api/wallet" ||
      path === "/api/security/app-lock/status" ||
      path === "/api/settings/network-mode" ||
      path === "/api/send/quote" ||
      path === "/api/public/x-profile" ||
      path.startsWith("/api/resolve/") ||
      path.startsWith("/api/verify/intents") ||
      path.startsWith("/api/payments/"));
  const isExtensionPost =
    request.method === "POST" &&
    (path === "/api/send/quote" ||
      path === "/api/security/app-lock/verify" ||
      path === "/api/security/app-lock/lock" ||
      path === "/api/security/app-lock/extend" ||
      path === "/api/pin/verify" ||
      path === "/api/auth/2fa/verify/passkey/options" ||
      path === "/api/verify/intents" ||
      /^\/api\/verify\/intents\/[^/]+\/(execute|passkey|cancel)$/.test(path) ||
      /^\/api\/chat\/calls\/[0-9a-f-]{36}\/(decline|end)$/i.test(path) ||
      path === "/api/notifications/push/subscribe");
  const isExtensionDelete = request.method === "DELETE" && path === "/api/notifications/push/unsubscribe";
  if (extensionAllowed && (isExtensionGet || isExtensionPost || isExtensionDelete)) {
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
