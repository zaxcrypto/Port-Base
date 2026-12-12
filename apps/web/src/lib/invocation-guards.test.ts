import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { streamReconnectDelayMs } from "./use-live-wallet";

const src = (p: string) => readFileSync(join(__dirname, p), "utf8");
const rootSrc = (p: string) => readFileSync(join(__dirname, "..", "..", p), "utf8");

describe("stream reconnect backoff", () => {
  it("doubles per attempt with full jitter and caps at 60s", () => {
    for (let attempt = 0; attempt < 12; attempt++) {
      const cap = Math.min(60_000, 1_000 * Math.pow(2, attempt));
      expect(streamReconnectDelayMs(attempt, 0)).toBe(0);
      expect(streamReconnectDelayMs(attempt, 0.999)).toBeLessThanOrEqual(cap);
      expect(streamReconnectDelayMs(attempt, 0.999)).toBeGreaterThan(0);
    }
    expect(streamReconnectDelayMs(99, 0.999)).toBeLessThanOrEqual(60_000);
  });
});

describe("one request per cycle", () => {
  it("the unread probe skips while a notifications page fetch is in flight", () => {
    const wallet = src("use-live-wallet.ts");
    expect(wallet).toContain("isNotificationsListInflight()");
    const notifs = src("use-notifications.ts");
    expect(notifs).toContain("beginNotificationsListFetch()");
  });

  it("wallet GET stays suppressed while the stream carries the snapshot", () => {
    const wallet = src("use-live-wallet.ts");
    expect(wallet).toContain("streamCarriesSnapshot()");
    expect(wallet).toContain("lastGoodSnapshotAt");
    const hook = wallet.slice(wallet.indexOf("onVisible: () =>"));
    expect(hook).toContain("if (streamCarriesSnapshot()) return;");
    expect(hook).toContain("VISIBLE_SNAPSHOT_MIN_AGE_MS");
  });
});

describe("push unsubscribe one-shot", () => {
  it("the DELETE fires at most once per endpoint", () => {
    const push = src("../components/push-notifications.tsx");
    expect(push).toContain("lastUnsubscribedPushEndpoint");
    expect(push).toContain("inFlightPushUnsubscribe");
  });
});

describe("prefetch=false on public links", () => {
  const files = [
    "../app/sign-in/page.tsx",
    "../app/claim/claim-flow.tsx",
    "../app/(app)/profile/page.tsx",
  ];
  it("every Link to /terms, /privacy, /instantclaim, /setup opts out of prefetch", () => {
    for (const file of files) {
      const body = rootSrc(`src/${file.replace("../app/", "app/")}`);
      const linkBlocks = body.split("<Link").slice(1);
      for (const block of linkBlocks) {
        const head = block.slice(0, block.indexOf(">"));
        if (!/href="\/(terms|privacy|instantclaim|setup)/.test(head)) continue;
        expect(head.includes("prefetch={false}"), `${file}: ${head.trim().slice(0, 60)}`).toBe(true);
      }
    }
  });
});

describe("proxy matcher and vercel config", () => {
  it("matcher covers /api but skips webhooks", () => {
    const proxy = src("../proxy.ts");
    expect(proxy).toContain('matcher: "/api/((?!webhooks/).*)"');
  });

  it("vercel.json keeps crons+redirects, caps fast reads at 10s, pins hnd1", () => {
    const cfg = JSON.parse(readFileSync(join(__dirname, "..", "..", "vercel.json"), "utf8"));
    expect(cfg.crons.length).toBe(2);
    expect(cfg.redirects.length).toBe(2);
    expect(cfg.regions).toEqual(["hnd1"]);
    for (const key of [
      "src/app/api/me/route.ts",
      "src/app/api/notifications/route.ts",
      "src/app/api/notifications/latest/route.ts",
      "src/app/api/accounts/route.ts",
      "src/app/api/accounts/*/route.ts",
      "src/app/api/security/app-lock/status/route.ts",
      "src/app/api/tokenized-stocks/route.ts",
    ]) {
      expect(cfg.functions[key]?.maxDuration, key).toBe(10);
    }
    // Streams, writes, crons and webhooks are never capped here.
    for (const key of Object.keys(cfg.functions)) {
      expect(key).not.toContain("stream");
      expect(key).not.toContain("cron");
      expect(key).not.toContain("webhook");
      expect(key).not.toContain("send");
      expect(key).not.toContain("swap");
      expect(key).not.toContain("claim");
      expect(key).not.toContain("vault");
      expect(key).not.toContain("gateway");
      expect(key).not.toContain("bridge");
    }
  });
});

describe("session-gated consumers", () => {
  it("wallet overview and self profile only fetch while signed in", () => {
    const overview = src("../app/(app)/wallet/wallet-overview.tsx");
    expect(overview).toContain('enabled: session.status === "signed-in"');
    const self = src("../features/profile/use-self-profile.ts");
    expect(self).toContain('session.status === "signed-in"');
  });

  it("the batched accounts read replaced the 5-way fan-out", () => {
    const drawer = src("../app/claim/connected-accounts-drawer.tsx");
    expect(drawer).toContain('"/api/accounts"');
    expect(drawer).not.toMatch(/useApi\("\/api\/accounts\//);
  });
});
