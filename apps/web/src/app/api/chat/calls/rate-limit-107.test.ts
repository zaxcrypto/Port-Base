import { beforeEach, describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { clientIp, rateLimit, rateLimited } from "@/lib/rate-limit";

function createInMemoryRateLimitDb() {
  const buckets = new Map<string, number>();
  const db = {
    insert: () => ({
      values: (val: { key: string; windowStart: Date; count: number }) => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            const k = `${val.key}:${val.windowStart.getTime()}`;
            const next = (buckets.get(k) ?? 0) + 1;
            buckets.set(k, next);
            return [{ count: next }];
          },
        }),
      }),
    }),
    delete: () => ({ where: async () => [] }),
  } as unknown as Database;

  return { db, reset: () => buckets.clear() };
}

async function checkCallLimit(
  db: Database,
  route: { ns: string; userLimit: number; ipLimit: number; unauthLimit: number },
  userId: string | null,
  headers: Headers,
  now: Date,
): Promise<Response | null> {
  const ip = clientIp(headers);
  if (!userId) {
    const res = await rateLimit(db, `${route.ns}:unauth:ip:${ip}`, { limit: route.unauthLimit, windowMs: 60_000, now });
    return res.ok ? null : rateLimited(res.retryAfterSeconds);
  }
  const uRes = await rateLimit(db, `${route.ns}:u:${userId}`, { limit: route.userLimit, windowMs: 60_000, now });
  if (!uRes.ok) return rateLimited(uRes.retryAfterSeconds);
  const ipRes = await rateLimit(db, `${route.ns}:ip:${ip}`, { limit: route.ipLimit, windowMs: 60_000, now });
  return ipRes.ok ? null : rateLimited(ipRes.retryAfterSeconds);
}

const ROUTES = {
  active: { ns: "chat-call-read", userLimit: 60, ipLimit: 600, unauthLimit: 60 },
  create: { ns: "chat-call", userLimit: 20, ipLimit: 200, unauthLimit: 30 },
  ice: { ns: "chat-call-ice", userLimit: 30, ipLimit: 300, unauthLimit: 30 },
} as const;

describe("#107 shared-NAT call rate limiting", () => {
  const store = createInMemoryRateLimitDb();
  const now = new Date("2026-12-23T12:00:15.000Z");

  beforeEach(() => {
    store.reset();
  });

  it("allows 100 signed-in users behind one IPv4 NAT and 50 call pairs with zero 429s", async () => {
    const natHeaders = new Headers({ "x-real-ip": "203.0.113.42" });
    let active429 = 0;
    let create429 = 0;
    let ice429 = 0;

    for (let i = 0; i < 100; i += 1) {
      if (await checkCallLimit(store.db, ROUTES.active, `user-${i}`, natHeaders, now)) active429 += 1;
      if (await checkCallLimit(store.db, ROUTES.ice, `user-${i}`, natHeaders, now)) ice429 += 1;
    }
    for (let i = 0; i < 50; i += 1) {
      if (await checkCallLimit(store.db, ROUTES.create, `caller-${i}`, natHeaders, now)) create429 += 1;
    }

    expect({ active429, create429, ice429 }).toEqual({ active429: 0, create429: 0, ice429: 0 });
  });

  it("groups IPv6 addresses by /64 prefix and ignores forged x-forwarded-for headers", async () => {
    const h1 = new Headers({
      "x-real-ip": "2001:db8:abcd:0001::1",
      "x-forwarded-for": "198.51.100.99",
    });
    const h2 = new Headers({
      "x-real-ip": "2001:db8:abcd:0001::ffff",
      "x-forwarded-for": "192.0.2.77",
    });
    expect(clientIp(h1)).toBe("2001:0db8:abcd:0001::/64");
    expect(clientIp(h2)).toBe("2001:0db8:abcd:0001::/64");

    // Exhaust unauth bucket across two hosts in the same /64.
    let throttled = 0;
    for (let i = 0; i < 31; i += 1) {
      const res = await checkCallLimit(store.db, ROUTES.create, null, i % 2 === 0 ? h1 : h2, now);
      if (res?.status === 429) throttled += 1;
    }
    expect(throttled).toBe(1);
  });

  it("throttles a single abusive caller with 429 + Retry-After without starving a peer on the same IP", async () => {
    const natHeaders = new Headers({ "x-real-ip": "203.0.113.42" });
    for (let i = 0; i < 20; i += 1) {
      expect(await checkCallLimit(store.db, ROUTES.create, "abuser", natHeaders, now)).toBeNull();
    }
    const blocked = await checkCallLimit(store.db, ROUTES.create, "abuser", natHeaders, now);
    expect(blocked?.status).toBe(429);
    expect(Number(blocked?.headers.get("retry-after"))).toBeGreaterThan(0);

    // Peer behind the exact same NAT IP is unaffected.
    const peer = await checkCallLimit(store.db, ROUTES.create, "legit-peer", natHeaders, now);
    expect(peer).toBeNull();
  });

  it("resets per-user limits on window rollover", async () => {
    const natHeaders = new Headers({ "x-real-ip": "203.0.113.42" });
    for (let i = 0; i < 20; i += 1) {
      expect(await checkCallLimit(store.db, ROUTES.create, "caller-x", natHeaders, now)).toBeNull();
    }
    expect((await checkCallLimit(store.db, ROUTES.create, "caller-x", natHeaders, now))?.status).toBe(429);

    const nextWindow = new Date(now.getTime() + 60_000);
    expect(await checkCallLimit(store.db, ROUTES.create, "caller-x", natHeaders, nextWindow)).toBeNull();
  });
});
