import { beforeAll, describe, expect, it } from "vitest";
import type { NextRequest } from "next/server";
import { proxy } from "./proxy";

/**
 * F-04 regression suite: the edge proxy and the in-page bridge must share ONE allowlist
 * (src/lib/extension-proxy-allowlist.ts) so a route reachable through the extension worker
 * can never bypass the cross-site refusal by going direct.
 */

const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";
const EXT_ORIGIN = `chrome-extension://${EXT_ID}`;

beforeAll(() => {
  process.env.FAZER_EXTENSION_IDS = EXT_ID;
});

function req(method: string, path: string, headers: Record<string, string> = {}): NextRequest {
  const url = `https://fazer.pro${path}`;
  return {
    method,
    url,
    headers: new Headers(headers),
    cookies: { get: () => undefined },
    nextUrl: new URL(url),
  } as unknown as NextRequest;
}

const ALLOWED: Array<[string, string]> = [
  ["GET", "/api/me"],
  ["GET", "/api/wallet"],
  ["GET", "/api/security/app-lock/status"],
  ["GET", "/api/extension/sync"],
  ["GET", "/api/settings/network-mode"],
  ["GET", "/api/tokenized-stocks"],
  ["GET", "/api/send/quote"],
  ["GET", "/api/verify/intents"],
  ["GET", "/api/payments"],
  ["GET", "/api/chat/calls/active"],
  ["GET", "/api/claim/linked"],
  ["GET", "/api/accounts"],
  ["GET", "/api/notifications"],
  ["GET", "/api/refunds"],
  ["GET", "/api/asset-detail"],
  ["GET", "/api/asset-activity"],
  ["GET", "/api/send/escrow-allowlist"],
  ["GET", "/api/users/search"],
  ["GET", "/api/resolve/x/alice"],
  ["GET", "/api/verify/intents/abc"],
  ["GET", "/api/payments/abc"],
  ["GET", "/api/users/alice"],
  ["PUT", "/api/settings/network-mode"],
  ["POST", "/api/send/quote"],
  ["POST", "/api/security/app-lock/verify"],
  ["POST", "/api/security/app-lock/lock"],
  ["POST", "/api/security/app-lock/extend"],
  ["POST", "/api/pin/verify"],
  ["POST", "/api/auth/2fa/verify/passkey/options"],
  ["POST", "/api/verify/intents"],
  ["POST", "/api/claim/linked"],
  ["POST", "/api/notifications/read"],
  ["POST", "/api/refunds/claim"],
  ["POST", "/api/gas/preflight"],
  ["POST", "/api/wallet/refresh"],
  ["POST", "/api/verify/intents/abc/execute"],
  ["POST", "/api/payments/abc/refund"],
  ["DELETE", "/api/notifications"],
  // Preserved non-proxied extension routes.
  ["GET", "/api/notifications/latest"],
  ["GET", "/api/public/x-profile"],
  ["POST", "/api/notifications/push/subscribe"],
  ["POST", "/api/chat/calls/550e8400-e29b-41d4-a716-446655440000/decline"],
  ["POST", "/api/chat/calls/550e8400-e29b-41d4-a716-446655440000/end"],
  ["DELETE", "/api/notifications/push/unsubscribe"],
];

const DENIED: Array<[string, string]> = [
  ["GET", "/api/vaults/state"],
  ["GET", "/api/vaults/markets"],
  ["POST", "/api/vaults/action"],
  ["GET", "/api/swap/quote"],
  ["POST", "/api/swap/execute"],
  ["POST", "/api/pin/set"],
  ["POST", "/api/auth/logout"],
  ["GET", "/api/notifications/latest/x"],
  ["GET", "/api/wallet/export"],
  ["GET", "/api/resolve/"],
  ["GET", "/api/me/../admin"],
  ["GET", "/api/%2e%2e/secret"],
  ["GET", "/api/me%2fexport"],
  ["GET", "/api/wallet\\export"],
  ["POST", "/api/me"],
  ["POST", "/api/tokenized-stocks"],
  ["DELETE", "/api/me"],
  ["DELETE", "/api/notifications/read"],
  ["GET", "/api/wallet/refresh"],
  ["PUT", "/api/me"],
  ["HEAD", "/api/me"],
];

describe("proxy extension allowlist (F-04)", () => {
  it("admits every allowlisted route and method for the pinned extension origin", () => {
    for (const [method, path] of ALLOWED) {
      const res = proxy(req(method, path, { origin: EXT_ORIGIN }));
      expect(res, `${method} ${path}`).toBeUndefined();
    }
  });

  it("refuses unlisted routes, wrong methods and traversal for the extension origin", async () => {
    for (const [method, path] of DENIED) {
      const res = proxy(req(method, path, { origin: EXT_ORIGIN, "sec-fetch-site": "cross-site" }));
      expect(res?.status, `${method} ${path}`).toBe(403);
      expect(await res!.json()).toMatchObject({ error: { code: "CROSS_SITE_REQUEST" } });
    }
  });

  it("refuses non-extension origins even for allowlisted paths", async () => {
    for (const origin of ["https://evil.example", `chrome-extension://${"z".repeat(32)}`]) {
      const res = proxy(
        req("GET", "/api/me", { origin, "sec-fetch-site": "cross-site" }),
      );
      expect(res?.status, origin).toBe(403);
    }
  });
});
