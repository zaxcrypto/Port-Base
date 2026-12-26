import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";

const state = vi.hoisted(() => {
  const buckets = new Map<string, number>();
  let dbOps = 0;
  let activeCallsInvoked = 0;
  let startCallInvoked = 0;
  let iceFetchInvoked = 0;
  let currentUser: { id: string } | Response = { id: "user-1" };

  const db = {
    insert: () => ({
      values: (val: { key: string; windowStart: Date; count: number }) => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            dbOps += 1;
            const k = `${val.key}:${val.windowStart.getTime()}`;
            const next = (buckets.get(k) ?? 0) + 1;
            buckets.set(k, next);
            return [{ count: next }];
          },
        }),
      }),
    }),
    delete: () => ({
      where: async () => {
        dbOps += 1;
        return [];
      },
    }),
  } as unknown as Database;

  return {
    db,
    reset() {
      buckets.clear();
      dbOps = 0;
      activeCallsInvoked = 0;
      startCallInvoked = 0;
      iceFetchInvoked = 0;
      currentUser = { id: "user-1" };
    },
    setUser(user: { id: string } | Response) {
      currentUser = user;
    },
    getUser: () => currentUser,
    getCounts: () => ({ dbOps, activeCallsInvoked, startCallInvoked, iceFetchInvoked }),
    incActive: () => {
      activeCallsInvoked += 1;
    },
    incStart: () => {
      startCallInvoked += 1;
    },
    incIce: () => {
      iceFetchInvoked += 1;
    },
  };
});

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/db/client", () => ({ db: () => state.db, ensureDbWarm: async () => {} }));
vi.mock("@/lib/session", () => ({ requireUser: async () => state.getUser() }));
vi.mock("@/lib/mock-mode", () => ({ mockMode: () => false }));
vi.mock("@/lib/runtime-config", () => ({
  getRuntimeConfig: async () => ({
    callsGlobalEnabled: true,
    callsAdminEnabled: true,
  }),
  isCallAccessAllowed: () => true,
}));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...actual,
    cloudflareTurnEnv: () => ({ CLOUDFLARE_TURN_KEY_ID: "test-key", CLOUDFLARE_TURN_API_TOKEN: "test-token" }),
  };
});
vi.mock("@/lib/chat-calls", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chat-calls")>();
  return {
    ...actual,
    getActiveCall: async () => {
      state.incActive();
      return null;
    },
    startCall: async () => {
      state.incStart();
      return {
        ok: true,
        value: {
          id: "11111111-1111-4111-8111-111111111111",
          conversationId: "22222222-2222-4222-8222-222222222222",
          callerId: "caller",
          calleeId: "callee",
          callerKeyVersion: 1,
          calleeKeyVersion: 1,
          status: "ringing",
          createdAt: new Date("2026-12-23T12:00:00.000Z"),
          acceptedAt: null,
          connectedAt: null,
          endedAt: null,
          endReason: null,
          endDetail: null,
        },
      };
    },
  };
});
vi.mock("@/lib/chat-server", () => ({
  getOrDefaultChatSettings: async () => ({ showOnlineStatus: true }),
  hydrateChatPeers: async () => new Map(),
}));
vi.mock("@/lib/chat-events", () => ({
  isUserOnline: () => true,
}));

import { GET as activeGet } from "./active/route";
import { POST as callsPost } from "./route";
import { GET as iceGet } from "./ice/route";

const VALID_START_BODY = JSON.stringify({
  conversationId: "22222222-2222-4222-8222-222222222222",
  callerKeyVersion: 1,
  calleeKeyVersion: 1,
});

function req(url: string, opts: { method?: string; ip?: string; xff?: string; body?: string } = {}) {
  const headers = new Headers({ "content-type": "application/json" });
  if (opts.ip) headers.set("x-real-ip", opts.ip);
  if (opts.xff) headers.set("x-forwarded-for", opts.xff);
  return new Request(url, { method: opts.method ?? "GET", headers, body: opts.body });
}

describe("#107 real route handler rate-limit tests", () => {
  beforeEach(() => {
    state.reset();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T12:00:15.000Z"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        state.incIce();
        return new Response(JSON.stringify({ iceServers: [{ urls: "stun:stun.example.com:3478" }] }), { status: 200 });
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("allows 100 distinct authenticated users behind one NAT IP on real GET /active, 50 POST /calls, and 100 GET /ice", async () => {
    const sharedIp = "203.0.113.10";

    for (let i = 0; i < 100; i++) {
      state.setUser({ id: `user-${i}` });
      const res = await activeGet(req("http://127.0.0.1:3000/api/chat/calls/active", { ip: sharedIp }));
      expect(res.status).toBe(200);
    }

    for (let i = 0; i < 50; i++) {
      state.setUser({ id: `user-${i}` });
      const res = await callsPost(
        req("http://127.0.0.1:3000/api/chat/calls", { method: "POST", ip: sharedIp, body: VALID_START_BODY }),
      );
      expect(res.status).toBe(201);
    }

    for (let i = 0; i < 100; i++) {
      state.setUser({ id: `user-${i}` });
      const res = await iceGet(req("http://127.0.0.1:3000/api/chat/calls/ice", { ip: sharedIp }));
      expect(res.status).toBe(200);
    }

    const counts = state.getCounts();
    expect(counts.activeCallsInvoked).toBe(100);
    expect(counts.startCallInvoked).toBe(50);
    expect(counts.iceFetchInvoked).toBe(100);
  });

  it("throttles one abusive account with 429 + Retry-After and zero provider calls while a peer on the same IP succeeds", async () => {
    const sharedIp = "203.0.113.42";
    state.setUser({ id: "abuser" });
    for (let i = 0; i < 20; i++) {
      const ok = await callsPost(
        req("http://127.0.0.1:3000/api/chat/calls", { method: "POST", ip: sharedIp, body: VALID_START_BODY }),
      );
      expect(ok.status).toBe(201);
    }
    const before = state.getCounts().startCallInvoked;
    const blocked = await callsPost(
      req("http://127.0.0.1:3000/api/chat/calls", { method: "POST", ip: sharedIp, body: VALID_START_BODY }),
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(state.getCounts().startCallInvoked).toBe(before);

    // Peer behind the exact same NAT IP succeeds cleanly.
    state.setUser({ id: "peer" });
    const peerOk = await callsPost(
      req("http://127.0.0.1:3000/api/chat/calls", { method: "POST", ip: sharedIp, body: VALID_START_BODY }),
    );
    expect(peerOk.status).toBe(201);
    expect(state.getCounts().startCallInvoked).toBe(before + 1);
  });

  it("keeps unauthenticated POST /calls strictly capped at 20/min and ignores spoofed x-forwarded-for", async () => {
    state.setUser(new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Sign in" } }), { status: 401 }));
    for (let i = 0; i < 20; i++) {
      const res = await callsPost(
        req("http://127.0.0.1:3000/api/chat/calls", {
          method: "POST",
          ip: "198.51.100.7",
          xff: `10.0.0.${i + 1}`,
          body: VALID_START_BODY,
        }),
      );
      expect(res.status).toBe(401);
    }
    const throttled = await callsPost(
      req("http://127.0.0.1:3000/api/chat/calls", {
        method: "POST",
        ip: "198.51.100.7",
        xff: "10.0.0.250",
        body: VALID_START_BODY,
      }),
    );
    expect(throttled.status).toBe(429);
    expect(state.getCounts().startCallInvoked).toBe(0);
  });

  it("enforces aggregate IP cap on /active and recovers cleanly after window rollover", async () => {
    const sharedIp = "2001:db8:abcd:1234::1";
    // 10 distinct users * 60 reads each = 600 reads filling the aggregate IP ceiling.
    for (let u = 0; u < 10; u++) {
      state.setUser({ id: `nat-u-${u}` });
      for (let r = 0; r < 60; r++) {
        const res = await activeGet(req("http://127.0.0.1:3000/api/chat/calls/active", { ip: sharedIp }));
        expect(res.status).toBe(200);
      }
    }
    const before = state.getCounts().activeCallsInvoked;
    state.setUser({ id: "nat-u-11" });
    // Same IPv6 /64 prefix shares the aggregate ceiling.
    const capped = await activeGet(
      req("http://127.0.0.1:3000/api/chat/calls/active", { ip: "2001:db8:abcd:1234::9999" }),
    );
    expect(capped.status).toBe(429);
    expect(state.getCounts().activeCallsInvoked).toBe(before);

    // Advance past the 1-minute window -> succeeds again.
    vi.advanceTimersByTime(60_000);
    const recovered = await activeGet(
      req("http://127.0.0.1:3000/api/chat/calls/active", { ip: "2001:db8:abcd:1234::9999" }),
    );
    expect(recovered.status).toBe(200);
  });

  it("supports 60 shared-NAT and 100 distinct-IP verified users across a full 45s no-SSE ring with zero 429s", async () => {
    const sharedIp = "203.0.113.99";
    const tickSeconds = [0, 6, 12, 18, 24, 30, 36, 42]; // 8 reads/user in one 45s ring (worst-case single window)

    // Supported no-SSE shared-NAT cohort: 60 users * 8 reads = 480 <= 600 -> zero 429s.
    let okShared60 = 0;
    let throttledShared60 = 0;
    for (const sec of tickSeconds) {
      vi.setSystemTime(new Date(Date.parse("2026-12-23T12:00:00.000Z") + sec * 1_000));
      for (let u = 0; u < 60; u++) {
        state.setUser({ id: `ring-60-${u}` });
        const res = await activeGet(req("http://127.0.0.1:3000/api/chat/calls/active", { ip: sharedIp }));
        if (res.status === 200) okShared60 += 1;
        else if (res.status === 429) throttledShared60 += 1;
      }
    }
    expect(okShared60).toBe(480);
    expect(throttledShared60).toBe(0);

    // Distinct-IP control: 100 users * 8 reads = 800 -> zero 429s.
    let okDistinct100 = 0;
    let throttledDistinct100 = 0;
    for (const sec of tickSeconds) {
      vi.setSystemTime(new Date(Date.parse("2026-12-23T12:00:00.000Z") + sec * 1_000));
      for (let u = 0; u < 100; u++) {
        state.setUser({ id: `ring-distinct-${u}` });
        const res = await activeGet(
          req("http://127.0.0.1:3000/api/chat/calls/active", { ip: `198.51.100.${u + 1}` }),
        );
        if (res.status === 200) okDistinct100 += 1;
        else if (res.status === 429) throttledDistinct100 += 1;
      }
    }
    expect(okDistinct100).toBe(800);
    expect(throttledDistinct100).toBe(0);
    console.log(JSON.stringify({ benchmark: "107-no-sse-supported", okShared60, throttledShared60, okDistinct100, throttledDistinct100 }));
  });

  it("enforces finite 600/min overload ceiling on 100 concurrent no-SSE shared-NAT ringing users (800 reads/min)", async () => {
    const sharedIp = "203.0.113.100";
    const tickSeconds = [0, 6, 12, 18, 24, 30, 36, 42];
    let ok100 = 0;
    let throttled100 = 0;
    for (const sec of tickSeconds) {
      vi.setSystemTime(new Date(Date.parse("2026-12-23T12:00:00.000Z") + sec * 1_000));
      for (let u = 0; u < 100; u++) {
        state.setUser({ id: `ring-overload-${u}` });
        const res = await activeGet(req("http://127.0.0.1:3000/api/chat/calls/active", { ip: sharedIp }));
        if (res.status === 200) ok100 += 1;
        else if (res.status === 429) throttled100 += 1;
      }
    }
    expect(ok100).toBe(600);
    expect(throttled100).toBe(200);
    expect(state.getCounts().activeCallsInvoked).toBe(600);
    console.log(JSON.stringify({ benchmark: "107-no-sse-overload", ok100, throttled100, ceiling: 600 }));
  });
});
