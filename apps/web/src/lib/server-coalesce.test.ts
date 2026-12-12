import { describe, expect, it } from "vitest";
import { coalesceInFlight, inFlightCoalesceCount } from "./server-coalesce";

describe("coalesceInFlight", () => {
  it("collapses concurrent callers for the same key into a single execution", async () => {
    let calls = 0;
    let release!: (value: string) => void;
    const gate = new Promise<string>((resolve) => {
      release = resolve;
    });

    const p1 = coalesceInFlight("k:same", () => {
      calls += 1;
      return gate;
    });
    const p2 = coalesceInFlight("k:same", () => {
      calls += 1;
      return gate;
    });
    const p3 = coalesceInFlight("k:other", async () => {
      calls += 1;
      return "other";
    });

    expect(calls).toBe(2);
    expect(inFlightCoalesceCount()).toBeGreaterThanOrEqual(1);
    release("shared");

    expect(await Promise.all([p1, p2, p3])).toEqual(["shared", "shared", "other"]);
    expect(inFlightCoalesceCount()).toBe(0);
  });

  it("never caches across sequential calls and cleans up on error", async () => {
    let calls = 0;
    await expect(
      coalesceInFlight("k:err", async () => {
        calls += 1;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(inFlightCoalesceCount()).toBe(0);

    const fresh = await coalesceInFlight("k:err", async () => {
      calls += 1;
      return "recovered";
    });
    expect(fresh).toBe("recovered");
    expect(calls).toBe(2);
    expect(inFlightCoalesceCount()).toBe(0);
  });
});
