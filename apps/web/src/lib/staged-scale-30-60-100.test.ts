import { describe, expect, it } from "vitest";
import { limitRequest } from "@/lib/rate-limit";
import { coalesceInFlight } from "@/lib/server-coalesce";

describe("staged scale readiness (30 -> 60 -> 100 simultaneous users)", () => {
  it("admits 30, 60, and 100 simultaneous shared-NAT users on memory-backed catalog rate limit without false 429s", async () => {
    const sharedKey = `staged-catalog-test:${Date.now()}`;
    for (const stageUsers of [30, 60, 100]) {
      const responses = await Promise.all(
        Array.from({ length: stageUsers }, () => limitRequest(sharedKey, 300, 60_000, { storage: "memory" })),
      );
      const blocked = responses.filter((r) => r !== null).length;
      expect(blocked, `stage ${stageUsers} users should have 0 false 429s`).toBe(0);
    }
    // Total so far is 190/300; bursting 120 more (310 total) must still enforce the 300/min cap.
    const overflow = await Promise.all(
      Array.from({ length: 120 }, () => limitRequest(sharedKey, 300, 60_000, { storage: "memory" })),
    );
    expect(overflow.filter((r) => r !== null).length).toBe(10);
  });

  it("coalesces 100 concurrent identical hot reads into a single upstream execution", async () => {
    let executions = 0;
    const key = `staged-coalesce:${Date.now()}`;
    const results = await Promise.all(
      Array.from({ length: 100 }, () =>
        coalesceInFlight(key, async () => {
          executions += 1;
          await new Promise((resolve) => setTimeout(resolve, 15));
          return { ok: true, count: executions };
        }),
      ),
    );
    expect(executions).toBe(1);
    expect(results.every((r) => r.ok && r.count === 1)).toBe(true);
  });
});
