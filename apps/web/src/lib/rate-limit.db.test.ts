import { afterAll, beforeAll, expect, it } from "vitest";
import { describeDb, freshDatabase } from "@/db/testing";
import { clientIp, rateLimit } from "./rate-limit";

describeDb("rate limits", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  const at = (ms: number) => new Date(Date.UTC(2026, 9, 10, 6, 0, 0) + ms);

  it("allows up to the limit in a window, then refuses with the time until it resets", async () => {
    for (let i = 0; i < 3; i++) expect(await rateLimit(t.db, "send:u1", { limit: 3, windowMs: 60_000, now: at(1_000) })).toEqual({ ok: true });
    expect(await rateLimit(t.db, "send:u1", { limit: 3, windowMs: 60_000, now: at(2_000) })).toEqual({ ok: false, retryAfterSeconds: 58 });
  });

  it("starts fresh in the next window", async () => {
    for (let i = 0; i < 3; i++) await rateLimit(t.db, "send:u2", { limit: 3, windowMs: 60_000, now: at(1_000) });
    expect(await rateLimit(t.db, "send:u2", { limit: 3, windowMs: 60_000, now: at(61_000) })).toEqual({ ok: true });
  });

  it("keeps keys apart", async () => {
    await rateLimit(t.db, "send:u3", { limit: 1, windowMs: 60_000, now: at(0) });
    expect(await rateLimit(t.db, "send:u4", { limit: 1, windowMs: 60_000, now: at(0) })).toEqual({ ok: true });
  });

  it("counts exactly under concurrency, across instances", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => rateLimit(t.db, "send:u5", { limit: 5, windowMs: 60_000, now: at(0) })));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
  });
});

it("reads the client IP from X-Real-IP, never X-Forwarded-For", () => {
  expect(clientIp(new Headers({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
  expect(clientIp(new Headers({ "x-real-ip": " 198.51.100.2 " }))).toBe("198.51.100.2");
  expect(clientIp(new Headers({ "x-real-ip": "::ffff:198.51.100.2" }))).toBe("198.51.100.2");
  expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
  expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.7" }))).toBe("unknown");
  expect(clientIp(new Headers())).toBe("unknown");
  expect(clientIp(new Headers({ "x-real-ip": "not an ip" }))).toBe("unknown");
  expect(clientIp(new Headers({ "x-real-ip": "203.0.113.7, 10.0.0.1" }))).toBe("unknown");
});

it("counts IPv6 callers by their /64 network", () => {
  expect(clientIp(new Headers({ "x-real-ip": "2001:db8:1:2:aaaa::1" }))).toBe("2001:0db8:0001:0002::/64");
  expect(clientIp(new Headers({ "x-real-ip": "2001:DB8:1:2:ffff:ffff:ffff:ffff" }))).toBe("2001:0db8:0001:0002::/64");
  expect(clientIp(new Headers({ "x-real-ip": "2001:db8::1" }))).toBe("2001:0db8:0000:0000::/64");
  expect(clientIp(new Headers({ "x-real-ip": "2001:db8:1::" }))).toBe("2001:0db8:0001:0000::/64");
  expect(clientIp(new Headers({ "x-real-ip": "::1" }))).toBe("0000:0000:0000:0000::/64");
  expect(clientIp(new Headers({ "x-real-ip": "64:ff9b::192.0.2.33" }))).toBe("0064:ff9b:0000:0000::/64");
});
