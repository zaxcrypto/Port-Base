import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describeDb, freshDatabase } from "@/db/testing";
import { peekRateLimitDb, rateLimit } from "./rate-limit";

describeDb("chat lock pin fail-only rate limiting", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("peek never consumes the budget: unlimited successful verifies stay under the cap", async () => {
    const key = `chat-lock-pin-fail:${randomUUID()}`;
    // Simulates 10 successful verify calls in a row: each only peeks, none increments.
    for (let i = 0; i < 10; i++) {
      expect(await peekRateLimitDb(t.db, key, 5, 15 * 60_000)).toBeNull();
    }
  });

  it("5 wrong guesses exhaust the window and the next peek returns 429", async () => {
    const key = `chat-lock-pin-fail:${randomUUID()}`;
    // Failed attempts consume the counter.
    for (let i = 0; i < 5; i++) {
      const res = await rateLimit(t.db, key, { limit: 5, windowMs: 15 * 60_000 });
      expect(res.ok).toBe(true);
    }
    // The 6th wrong guess is blocked at the increment stage...
    const over = await rateLimit(t.db, key, { limit: 5, windowMs: 15 * 60_000 });
    expect(over.ok).toBe(false);
    // ...and every subsequent verify short-circuits on the read-only peek.
    const blocked = await peekRateLimitDb(t.db, key, 5, 15 * 60_000);
    expect(blocked).toBeInstanceOf(Response);
    expect(blocked!.status).toBe(429);
  });

  it("a different user's window is independent", async () => {
    const keyA = `chat-lock-pin-fail:${randomUUID()}`;
    const keyB = `chat-lock-pin-fail:${randomUUID()}`;
    for (let i = 0; i < 5; i++) {
      await rateLimit(t.db, keyA, { limit: 5, windowMs: 15 * 60_000 });
    }
    expect(await peekRateLimitDb(t.db, keyB, 5, 15 * 60_000)).toBeNull();
    const blockedA = await peekRateLimitDb(t.db, keyA, 5, 15 * 60_000);
    expect(blockedA?.status).toBe(429);
  });
});
