import { describe, expect, it, vi } from "vitest";
import { clientIp, rateLimit } from "./rate-limit";
import { log } from "./log";

describe("clientIp", () => {
  it("reads only x-real-ip and ignores x-forwarded-for", () => {
    const h = new Headers({ "x-forwarded-for": "9.9.9.9", "x-real-ip": "1.2.3.4" });
    expect(clientIp(h)).toBe("1.2.3.4");
  });

  it("returns 'unknown' without x-real-ip (never spoofs via x-forwarded-for)", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "9.9.9.9" }))).toBe("unknown");
  });

  it("groups IPv6 callers by /64", () => {
    const h = new Headers({ "x-real-ip": "2001:db8:abcd:1234:ffff:ffff:ffff:ffff" });
    expect(clientIp(h)).toBe("2001:0db8:abcd:1234::/64");
  });
});

describe("rateLimit fallback", () => {
  const fakeDb = {
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => { throw new Error("db down"); } }) }) }),
    delete: () => ({ where: async () => { throw new Error("db down"); } }),
  } as never;

  it("still throttles via the per-instance memory window when the store is down", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    const now = new Date("2026-06-01T12:00:00Z");
    const key = `test-fallback-${Math.random()}`;
    const r1 = await rateLimit(fakeDb, key, { limit: 2, windowMs: 60_000, now });
    const r2 = await rateLimit(fakeDb, key, { limit: 2, windowMs: 60_000, now });
    const r3 = await rateLimit(fakeDb, key, { limit: 2, windowMs: 60_000, now });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(false);
    warn.mockRestore();
  });

  it("warns at most once per 60s per instance", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    const t0 = new Date("2026-06-01T12:00:00Z");
    const key = `test-warn-${Math.random()}`;
    await rateLimit(fakeDb, key, { limit: 99, windowMs: 60_000, now: t0 });
    await rateLimit(fakeDb, key, { limit: 99, windowMs: 60_000, now: t0 });
    await rateLimit(fakeDb, key, { limit: 99, windowMs: 60_000, now: new Date(t0.getTime() + 61_000) });
    const calls = warn.mock.calls.filter((c) => String(c[0]).includes("per-instance fallback"));
    expect(calls.length).toBe(1);
    warn.mockRestore();
  });
});
