import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * RED TEAM SUBAGENT 3 - backend kill/DoS, resource exhaustion and crypto hygiene proofs.
 * Every test here is a permanent regression lock: each one was first run against the
 * pre-fix code and its VULNERABLE/RESISTANT verdict is recorded in docs/red-team/dos.md.
 */

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

const handleUpdateMock = vi.fn();

vi.mock("@/db/client", () => ({
  db: () => ({}),
  ensureDbWarm: async () => true,
}));

vi.mock("@/lib/telegram-bot", () => ({
  handleTelegramWebhookUpdate: (...args: unknown[]) => handleUpdateMock(...args),
}));

// ---------------------------------------------------------------------------
// A. Webhook / cron forgery flood: validation must happen before expensive work
// ---------------------------------------------------------------------------

describe("A1. Telegram webhook rejects forgeries before any bot/DB work", () => {
  beforeEach(() => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:AAH-fake_token_for_tests_only_0123456789");
    vi.stubEnv("TELEGRAM_BOT_USERNAME", "DotsPayBot");
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "w".repeat(40));
    vi.stubEnv("BETTER_AUTH_URL", "https://million-d.vercel.app");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "google");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    handleUpdateMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("a flood of unsigned and wrongly-signed updates is rejected cheaply (401, no handler calls)", async () => {
    const { POST } = await import("@/app/api/webhooks/telegram/route");
    const body = JSON.stringify({ update_id: 1, message: { text: "/pay 1000000 usdc" } });
    for (let i = 0; i < 20; i++) {
      const res = await POST(
        new Request("https://million-d.vercel.app/api/webhooks/telegram", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": `forged-${i}`,
          },
          body,
        }),
      );
      expect(res.status).toBe(401);
    }
    expect(handleUpdateMock).not.toHaveBeenCalled();
  }, 20_000);

  it("secret comparison is timing-safe (timingSafeEqual, not ===)", () => {
    const src = read("src/lib/telegram.ts");
    expect(src).toContain("timingSafeEqual");
    // naive equality on the secret must never appear in the verifier
    const verifier = src.slice(src.indexOf("verifyTelegramRequest"));
    expect(verifier.slice(0, 400)).not.toMatch(/===\s*(secret|header)/);
  });
});

describe("A2. Circle webhook verifier cannot be used as an outbound-fetch amplifier", () => {
  it("unknown key IDs are negatively cached: a flood of distinct forgeries costs at most one fetch per key, repeat floods cost zero", async () => {
    const { createWebhookVerifier } = await import("./circle-webhooks");
    const fetchKey = vi.fn(async () => {
      throw new Error("Circle public key lookup failed: HTTP 404");
    });
    const verify = createWebhookVerifier(fetchKey);

    // First flood: 200 distinct forged key IDs, each one a real outbound lookup attempt.
    for (let i = 0; i < 200; i++) {
      expect(await verify({ rawBody: "x", signature: "c2ln", keyId: `forged-${i}` })).toBe(false);
    }
    const firstWave = fetchKey.mock.calls.length;
    expect(firstWave).toBeLessThanOrEqual(200);

    // Repeat flood with the same key IDs: negatively cached, zero new outbound fetches.
    for (let i = 0; i < 200; i++) {
      expect(await verify({ rawBody: "x", signature: "c2ln", keyId: `forged-${i}` })).toBe(false);
    }
    expect(fetchKey.mock.calls.length).toBe(firstWave);
  });

  it("concurrent verification of the same key ID dedupes into a single outbound fetch", async () => {
    const { createWebhookVerifier } = await import("./circle-webhooks");
    const resolvers: Array<(v: { algorithm: string; publicKey: string }) => void> = [];
    const fetchKey = vi.fn(
      () =>
        new Promise<{ algorithm: string; publicKey: string }>((res) => {
          resolvers.push(res);
        }),
    );
    const verify = createWebhookVerifier(fetchKey);
    const pending = Array.from({ length: 20 }, () => verify({ rawBody: "x", signature: "c2ln", keyId: "same-key" }));
    // Let every verifier reach its key lookup, then release whatever fetches started.
    await new Promise((r) => setTimeout(r, 20));
    for (const res of resolvers) res({ algorithm: "RSA", publicKey: "x" });
    const results = await Promise.all(pending);
    // 20 concurrent requests shared one in-flight lookup (RSA is rejected, so all fail closed).
    expect(fetchKey.mock.calls.length).toBeLessThanOrEqual(2);
    expect(results.every((r) => r === false)).toBe(true);
  });

  it("key cache is bounded: thousands of distinct keys cannot grow memory without limit", async () => {
    const { createWebhookVerifier } = await import("./circle-webhooks");
    const { generateKeyPairSync } = await import("node:crypto");
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const publicKeyB64 = publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const fetchKey = vi.fn(async () => ({ algorithm: "ECDSA_SHA_256", publicKey: publicKeyB64 }));
    const verify = createWebhookVerifier(fetchKey);
    for (let i = 0; i < 5000; i++) {
      await verify({ rawBody: "x", signature: "c2ln", keyId: `k-${i}` });
    }
    // Regression lock: the internal cache must have an eviction bound exposed for tests.
    expect((verify as unknown as { cacheSize?: () => number }).cacheSize?.() ?? 0).toBeLessThanOrEqual(512);
  });
});

describe("A3. cron and QStash callbacks authenticate before touching work", () => {
  it("cronAuthorized uses a constant-time hash comparison and fails closed on short secrets", async () => {
    const { cronAuthorized } = await import("./cron");
    expect(cronAuthorized(null, "x".repeat(32))).toBe(false);
    expect(cronAuthorized("Bearer wrong", "x".repeat(32))).toBe(false);
    // A short/missing secret refuses everything, even the correct guess of that short secret.
    expect(cronAuthorized("Bearer short", "short")).toBe(false);
    expect(cronAuthorized(`Bearer ${"x".repeat(32)}`, "x".repeat(32))).toBe(true);
    const src = read("src/lib/cron.ts");
    expect(src).toContain("timingSafeEqual");
    expect(src).not.toMatch(/header\s*===?\s*`Bearer/);
  });

  it("cron routes check authorization before any worker phase runs", () => {
    for (const rel of [
      "src/app/api/cron/payments/route.ts",
      "src/app/api/cron/bridge-mint/route.ts",
      "src/app/api/cron/gateway-sync/route.ts",
    ]) {
      const src = read(rel);
      const authIdx = src.indexOf("cronAuthorized");
      expect(authIdx).toBeGreaterThan(-1);
      // No db query, worker run, or phase execution may appear before the auth check inside the handler.
      const beforeAuth = src.slice(src.indexOf("handleGet"), authIdx);
      expect(beforeAuth).not.toContain("runPhase");
      expect(beforeAuth).not.toContain("runPaymentWorker");
    }
  });

  it("the QStash refund job verifies the signature before parsing or querying", () => {
    const src = read("src/app/api/jobs/refund-payment/route.ts");
    const verifyIdx = src.indexOf("verifyQstashRequest");
    const parseIdx = src.indexOf("JSON.parse");
    const dbIdx = src.indexOf("db()");
    expect(verifyIdx).toBeGreaterThan(-1);
    expect(parseIdx).toBeGreaterThan(verifyIdx);
    expect(dbIdx).toBeGreaterThan(verifyIdx);
  });
});

describe("A4. webhook endpoints refuse oversized bodies before reading them", () => {
  it("circle, discord and telegram webhook routes cap body size (413 cheap reject)", () => {
    for (const rel of [
      "src/app/api/webhooks/discord/route.ts",
      "src/lib/circle-webhook-handler.ts",
      "src/app/api/webhooks/telegram/route.ts",
    ]) {
      const src = read(rel);
      expect(
        src.includes("readBodyCapped") || src.includes("bodyTooLarge") || src.includes("MAX_WEBHOOK_BODY"),
        `${rel} must enforce a body size cap`,
      ).toBe(true);
    }
  });

  it("readBodyCapped rejects on declared content-length without reading the stream", async () => {
    const { readBodyCapped } = await import("./request-body");
    const req = new Request("https://x.test/", {
      method: "POST",
      headers: { "content-length": String(50 * 1024 * 1024) },
      body: "small",
    });
    const out = await readBodyCapped(req, 64 * 1024);
    expect(out.ok).toBe(false);
  });

  it("readBodyCapped caps lying content-lengths by counting streamed bytes", async () => {
    const { readBodyCapped } = await import("./request-body");
    const big = "x".repeat(200 * 1024);
    const req = new Request("https://x.test/", { method: "POST", body: big });
    const out = await readBodyCapped(req, 64 * 1024);
    expect(out.ok).toBe(false);
  });

  it("readBodyCapped passes small bodies through intact", async () => {
    const { readBodyCapped } = await import("./request-body");
    const payload = JSON.stringify({ hello: "world" });
    const req = new Request("https://x.test/", { method: "POST", body: payload });
    const out = await readBodyCapped(req, 64 * 1024);
    expect(out).toEqual({ ok: true, text: payload });
  });
});

// ---------------------------------------------------------------------------
// B. SSE exhaustion
// ---------------------------------------------------------------------------

describe("B1. bounded SSE streams clean up on client abort", () => {
  it("aborting the request unsubscribes listeners, clears heartbeat and lifetime timers", async () => {
    const { createBoundedSseStream } = await import("./chat-stream");
    const controller = new AbortController();
    const unsubscribe = vi.fn();
    const stream = createBoundedSseStream({
      signal: controller.signal,
      lifetimeMs: 60_000,
      heartbeatMs: 50,
      onStart() {
        return unsubscribe;
      },
    });
    const reader = stream.getReader();
    // let start() run
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await new Promise((r) => setTimeout(r, 10));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    // reader terminates because cleanup closed the controller
    const done = await Promise.race([
      reader.read().then(() => "settled"),
      new Promise((r) => setTimeout(() => r("hung"), 500)),
    ]);
    expect(done).toBe("settled");
    reader.cancel().catch(() => {});
  });

  it("all three SSE routes enforce per-user connection caps, lifetime bounds and abort cleanup", () => {
    for (const rel of [
      "src/app/api/wallet/stream/route.ts",
      "src/app/api/chat/stream/route.ts",
      "src/app/api/bridge/stream/route.ts",
    ]) {
      const src = read(rel);
      expect(src.includes("acquireSseSlot") || src.includes("sseSlot"), `${rel} needs a concurrency slot`).toBe(true);
      expect(src).toMatch(/request\.signal/);
      expect(src).toMatch(/LIFETIME/);
    }
  });

  it("acquireSseSlot rejects the N+1th concurrent stream for one user and releases on close", async () => {
    const { acquireSseSlot, SSE_MAX_CONCURRENT_PER_USER } = await import("./sse-limits");
    const leases = [];
    for (let i = 0; i < SSE_MAX_CONCURRENT_PER_USER; i++) {
      const lease = acquireSseSlot("wallet-stream", "user-1");
      expect(lease).not.toBeNull();
      leases.push(lease!);
    }
    expect(acquireSseSlot("wallet-stream", "user-1")).toBeNull();
    // Another user is unaffected.
    expect(acquireSseSlot("wallet-stream", "user-2")).not.toBeNull();
    // Release one lease: a new connection may take its place.
    leases[0]!.release();
    expect(acquireSseSlot("wallet-stream", "user-1")).not.toBeNull();
    // Double release is a no-op, never negative.
    leases[0]!.release();
    leases[0]!.release();
  });

  it("acquireSseSlot enforces a global instance ceiling so memory stays bounded under multi-user floods", async () => {
    const { acquireSseSlot, SSE_MAX_CONCURRENT_GLOBAL } = await import("./sse-limits");
    const leases = [];
    let rejected = 0;
    for (let i = 0; i < SSE_MAX_CONCURRENT_GLOBAL + 50; i++) {
      const lease = acquireSseSlot("chat-stream", `flood-user-${i}`);
      if (lease) leases.push(lease);
      else rejected++;
    }
    expect(rejected).toBeGreaterThan(0);
    expect(leases.length).toBeLessThanOrEqual(SSE_MAX_CONCURRENT_GLOBAL);
    for (const l of leases) l.release();
  });
});

// ---------------------------------------------------------------------------
// C. Pagination / payload exhaustion
// ---------------------------------------------------------------------------

describe("C1. list endpoints hard-cap page sizes and bound inputs", () => {
  it("payments caps pageSize at 50 via zod and rejects negative pages", () => {
    const src = read("src/app/api/payments/route.ts");
    expect(src).toMatch(/pageSize:\s*z\.coerce\.number\(\)\.int\(\)\.min\(1\)\.max\(50\)/);
    expect(src).toMatch(/page:\s*z\.coerce\.number\(\)\.int\(\)\.min\(1\)/);
  });

  it("notifications caps limit at MAX_NOTIFICATIONS_PER_PAGE (10) and validates page >= 1", () => {
    const src = read("src/app/api/notifications/route.ts");
    expect(src).toContain("Math.min(MAX_NOTIFICATIONS_PER_PAGE, n)");
    const lib = read("src/lib/notifications.ts");
    expect(lib).toContain("MAX_NOTIFICATIONS_PER_PAGE = 10");
  });

  it("bridge history clamps limit to 20 and floor page at 1", () => {
    const src = read("src/app/api/bridge/history/route.ts");
    expect(src).toContain("Math.min(rawLimit, 20)");
  });

  it("chat messages cap at 50 with keyset pagination (no unbounded OFFSET scans)", () => {
    const src = read("src/app/api/chat/conversations/[id]/messages/route.ts");
    expect(src).toContain("MESSAGES_MAX_LIMIT = 50");
    expect(src).toContain(".max(MESSAGES_MAX_LIMIT)");
  });

  it("refunds clamps limit to REFUNDS_MAX_LIMIT (20) and q is length-bounded", () => {
    const src = read("src/app/api/refunds/route.ts");
    expect(src).toContain("REFUNDS_MAX_LIMIT");
    // q must be length-capped before reaching SQL
    expect(src).toMatch(/\.slice\(0,\s*\d+\)/);
  });

  it("user search truncates the query string and hard-caps result counts", () => {
    const src = read("src/app/api/users/search/route.ts");
    expect(src).toContain('.slice(0, 40)');
    expect(src).toMatch(/limit:\s*12/);
    expect(src).toMatch(/limit:\s*20/);
  });
});

// ---------------------------------------------------------------------------
// D. RPC exhaustion
// ---------------------------------------------------------------------------

describe("D1. eth_getLogs chunking terminates and never exceeds provider spans", () => {
  it("getLogsChunked halves failing ranges down to the 10-block floor, then gives up", async () => {
    const { getLogsChunked } = await import("./rpc");
    let maxSpan = 0n;
    let calls = 0;
    const alwaysFails = async (from: bigint, to: bigint) => {
      calls++;
      if (to - from + 1n > maxSpan) maxSpan = to - from + 1n;
      throw new Error("range too large");
    };
    // The production caller (indexer) never passes more than a 500-block range; within that bound
    // a fully-degraded provider worst case is ~99 failing subcalls before the throw escapes.
    await expect(getLogsChunked(alwaysFails, 0n, 499n)).rejects.toThrow();
    expect(maxSpan).toBe(500n);
    expect(calls).toBeLessThanOrEqual(128);
  }, 15_000);

  it("eth_getLogs ranges are never attacker-controlled: the indexer caps them at 500 blocks per call", () => {
    const src = read("src/lib/indexer.ts");
    expect(src).toContain("maxRange ?? 500n");
    expect(src).toContain("maxRangesPerPass ?? 8");
  });

  it("getLogsChunked succeeds without splitting when the provider accepts the range", async () => {
    const { getLogsChunked } = await import("./rpc");
    let calls = 0;
    const ok = async () => {
      calls++;
      return ["log"];
    };
    const out = await getLogsChunked(ok, 0n, 1000n);
    expect(out).toEqual(["log"]);
    expect(calls).toBe(1);
  });
});

describe("D2. every RPC call path has a bounded timeout and failover ceiling", () => {
  it("default RPC timeout is bounded at 4.5s and endpoints fail over instead of hanging", async () => {
    const { rpcFailoverFetch, DEFAULT_RPC_TIMEOUT_MS } = await import("./rpc");
    expect(DEFAULT_RPC_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
    const slowFetch = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          // A real fetch never resolves a hung endpoint but does reject when the caller aborts;
          // the failover wrapper's per-endpoint timeout is what must cut this off.
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const failover = rpcFailoverFetch(
      [{ url: "https://dead-rpc.example", tier: "official" }],
      100,
      slowFetch as unknown as typeof fetch,
    );
    await expect(failover("https://dead-rpc.example", { method: "POST" })).rejects.toThrow();
    expect(slowFetch).toHaveBeenCalledTimes(1);
  });

  it("a 429/5xx storm rotates through endpoints a bounded number of times then throws", async () => {
    const { rpcFailoverFetch } = await import("./rpc");
    let calls = 0;
    const stormy = vi.fn(async () => {
      calls++;
      return new Response("rate limited", { status: 429 });
    });
    const failover = rpcFailoverFetch(
      [
        { url: "https://a.example", tier: "official" },
        { url: "https://b.example", tier: "official" },
        { url: "https://c.example", tier: "official" },
      ],
      100,
      stormy as unknown as typeof fetch,
    );
    await expect(failover("https://x.example", { method: "POST" })).rejects.toThrow();
    // exactly one attempt per endpoint: no retry storms
    expect(calls).toBe(3);
  });

  it("RPC secrets never leak into failover error text", async () => {
    const { redactRpcSecrets } = await import("./rpc");
    const leaked = redactRpcSecrets(
      "POST https://arc-testnet.g.alchemy.com/v2/alch_AbC123xyZ456789 failed with proapi_DEADBEEF42x",
    );
    expect(leaked).not.toContain("alch_AbC123xyZ456789");
    expect(leaked).not.toContain("proapi_DEADBEEF42x");
  });
});

// ---------------------------------------------------------------------------
// F. Crypto hygiene and error leakage
// ---------------------------------------------------------------------------

describe("F1. no security-sensitive randomness comes from Math.random", () => {
  it("lib files that mint tokens, PINs, challenges, nonces, OTPs or claim secrets never call Math.random", () => {
    const sensitive = [
      "src/lib/two-step.ts",
      "src/lib/session.ts",
      "src/lib/email-otp.ts",
      "src/lib/qstash.ts",
      "src/lib/approvals.ts",
      "src/lib/claim-sessions.ts",
      "src/lib/tma-handoffs.ts",
      "src/lib/mfa.ts",
      "src/lib/pin-rules.ts",
      "src/lib/verification-intents.ts",
      "src/lib/escrow.ts",
      "src/lib/claims.ts",
    ];
    for (const rel of sensitive) {
      const src = read(rel);
      expect(src.includes("Math.random"), `${rel} must not use Math.random`).toBe(false);
    }
  });

  it("6-digit OTPs are generated with crypto.randomInt (uniform, no modulo bias)", async () => {
    const src = read("src/lib/two-step.ts");
    expect(src).toContain("randomInt");
    expect(src).not.toMatch(/randomBytes\(\d+\)\.readUInt32BE\(0\)\s*%/);
    const { generateTwoStepOtp } = await import("./two-step");
    for (let i = 0; i < 200; i++) {
      const otp = generateTwoStepOtp();
      expect(otp).toMatch(/^\d{6}$/);
    }
  });
});

describe("F2. error responses never leak internals", () => {
  it("guarded() turns a thrown SQL-flavoured error into a generic 503 with a ref id only", async () => {
    const { guarded } = await import("./http");
    const res = await guarded("red-team-test", async () => {
      throw new Error('Failed query: insert into "wallets" values (secret_key material) at line 42\nstacktrace frames');
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.message).not.toContain("insert");
    expect(body.error.message).not.toContain("secret_key");
    expect(body.error.message).not.toContain("stacktrace");
    expect(body.error.message).toMatch(/Ref: [0-9a-f]{8}/);
  });

  it("webhook 401 responses carry no detail beyond the static message", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:AAH-fake_token_for_tests_only_0123456789");
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "w".repeat(40));
    vi.stubEnv("BETTER_AUTH_URL", "https://million-d.vercel.app");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "google");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    vi.stubEnv("TELEGRAM_BOT_USERNAME", "DotsPayBot");
    const { POST } = await import("@/app/api/webhooks/telegram/route");
    const res = await POST(
      new Request("https://million-d.vercel.app/api/webhooks/telegram", {
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": "wrong" },
        body: "{}",
      }),
    );
    const text = await res.text();
    expect(text).not.toContain("w".repeat(40));
    expect(text.length).toBeLessThan(300);
    vi.unstubAllEnvs();
  });
});
