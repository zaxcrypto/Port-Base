import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8");

function listRouteFiles(dir: string, root: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listRouteFiles(full, root));
    } else if (entry.name === "route.ts") {
      out.push(relative(root, full).replace(/\\/g, "/"));
    }
  }
  return out;
}

const SIGNED_OR_HEALTH_EXEMPT_ROUTES = new Set<string>([
  "app/api/health/route.ts",
  "app/api/cron/bridge-mint/route.ts",
  "app/api/cron/gateway-sync/route.ts",
  "app/api/cron/payments/route.ts",
  "app/api/cron/x-reply-claims/route.ts",
  "app/api/jobs/refund-payment/route.ts",
  "app/api/jobs/chain-sync/route.ts",
  "app/api/webhooks/circle/route.ts",
  "app/api/webhooks/circle-testnet/route.ts",
  "app/api/webhooks/circle-gateway/route.ts",
  "app/api/webhooks/circle-gateway-testnet/route.ts",
  "app/api/webhooks/discord/route.ts",
  "app/api/webhooks/telegram/route.ts",
  "app/api/webhooks/cdp/route.ts",
]);

const HELPER_RATE_LIMITED_ROUTES = new Set<string>([
  "app/api/oauth/[platform]/callback/route.ts",
  "app/api/x/callback/route.ts",
]);

describe("100% API route rate-limit inventory", () => {
  it("covers every route under src/app/api/**/route.ts with rate limiting or explicit cryptographic exemption", () => {
    const srcRoot = join(__dirname, "..");
    const routes = listRouteFiles(join(srcRoot, "app/api"), srcRoot);
    expect(routes.length).toBeGreaterThanOrEqual(150);

    const uncovered: string[] = [];
    for (const rel of routes) {
      if (SIGNED_OR_HEALTH_EXEMPT_ROUTES.has(rel)) continue;
      if (HELPER_RATE_LIMITED_ROUTES.has(rel)) continue;
      const src = read(rel);
      if (!src.includes("limitRequest") && !src.includes("rateLimit")) {
        uncovered.push(rel);
      }
    }
    expect(uncovered).toEqual([]);
  });
});

describe("anti-bot rate-limit coverage on previously ungated routes", () => {
  const userLimited: Array<[string, string]> = [
    ["app/api/send/quote/route.ts", "quote-send:"],
    ["app/api/gateway/mint/route.ts", "gw-mint:"],
    ["app/api/gateway/deposit/route.ts", "gw-deposit:"],
    ["app/api/gateway/deposit/quote/route.ts", "gw-dquote:"],
    ["app/api/refunds/route.ts", "refunds:"],
    ["app/api/chat/blocks/[userId]/route.ts", "chat-block:"],
    ["app/api/auth/2fa/status/route.ts", "mfa-status:"],
    ["app/api/security/app-lock/status/route.ts", "app-lock-status:"],
    ["app/api/auth/tma/complete/route.ts", "tma-complete:"],
  ];
  it.each(userLimited)("%s enforces a per-user sliding-window limit", (file, key) => {
    const src = read(file);
    expect(src).toContain("limitRequest");
    expect(src).toContain(`${key}\${user.id}`);
    expect(src).toContain("if (rateLimitedUser) return rateLimitedUser;");
  });

  it("bridge/quote limits per user when signed in and per IP when not", () => {
    const src = read("app/api/bridge/quote/route.ts");
    expect(src).toContain("clientIp");
    expect(src).toContain("limitRequest");
    expect(src).toContain("quote-bridge:${user ? user.id : `ip:${ip}`}");
    expect(src).toContain("if (rateLimitedReq) return rateLimitedReq;");
  });

  const ipLimited: Array<[string, string]> = [
    ["app/api/gateway/quote/route.ts", "gw-quote-ip:"],
    ["app/api/evm/validate/route.ts", "evm-validate-ip:"],
    ["app/api/oauth/[platform]/start/route.ts", "oauth-start-ip:"],
    ["app/api/oauth/[platform]/claim/start/route.ts", "oauth-claim-ip:"],
    ["app/api/auth/tma/google/route.ts", "tma-google-ip:"],
    ["app/api/security/app-lock/lock/route.ts", "app-lock-ip:"],
  ];
  it.each(ipLimited)("%s enforces a per-IP sliding-window limit", (file, key) => {
    const src = read(file);
    expect(src).toContain("clientIp");
    expect(src).toContain(`${key}\${ip}`);
    expect(src).toContain("if (ipLimited) return ipLimited;");
  });
});

describe("clean 429 UX", () => {
  it("api client shows the frosted Too many requests toast on 429 and still throws", () => {
    const src = read("lib/api/client.ts");
    expect(src).toContain('res.status === 429 || (parsed.success && parsed.data.error.code === "RATE_LIMITED")');
    expect(src).toContain('toast.error("Too many requests. Please wait a moment and try again.")');
    // still throws ApiError afterwards so callers keep control
    const toastIdx = src.indexOf("Too many requests");
    const throwIdx = src.indexOf("throw new ApiError(res.status, parsed.data.error.code");
    expect(throwIdx).toBeGreaterThan(toastIdx);
  });

  it("rateLimited() returns 429 with retry-after header", () => {
    const src = read("lib/rate-limit.ts");
    expect(src).toContain('apiError(429, "RATE_LIMITED"');
    expect(src).toContain('res.headers.set("retry-after"');
  });
});
