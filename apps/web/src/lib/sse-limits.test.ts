import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireSseSlot,
  resetSseLimitsForTests,
  SSE_MAX_CONCURRENT_GLOBAL,
  SSE_MAX_CONCURRENT_PER_USER,
} from "./sse-limits";

describe("sse concurrency limits", () => {
  beforeEach(() => {
    resetSseLimitsForTests();
  });

  it("caps one user at two concurrent streams per route", () => {
    expect(SSE_MAX_CONCURRENT_PER_USER).toBe(2);
  });

  it("rejects a third slot when the oldest stream has no eviction hook", () => {
    const first = acquireSseSlot("chat-stream", "user-1");
    const second = acquireSseSlot("chat-stream", "user-1");
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(acquireSseSlot("chat-stream", "user-1")).toBeNull();
    first?.release();
    second?.release();
  });

  it("evicts the oldest stream first and preserves the cap of two", () => {
    const events: string[] = [];
    const firstEvict = vi.fn(() => events.push("first"));
    const secondEvict = vi.fn(() => events.push("second"));
    const first = acquireSseSlot("chat-stream", "user-1", { onEvict: firstEvict });
    const second = acquireSseSlot("chat-stream", "user-1", { onEvict: secondEvict });
    const third = acquireSseSlot("chat-stream", "user-1", { onEvict: vi.fn() });

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(third).not.toBeNull();
    expect(firstEvict).toHaveBeenCalledTimes(1);
    expect(secondEvict).not.toHaveBeenCalled();
    expect(events).toEqual(["first"]);

    first?.release();
    first?.release();
    const fourth = acquireSseSlot("chat-stream", "user-1", { onEvict: vi.fn() });
    expect(fourth).not.toBeNull();

    const fifth = acquireSseSlot("chat-stream", "user-1", { onEvict: vi.fn() });
    expect(fifth).not.toBeNull();
    expect(secondEvict).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["first", "second"]);

    second?.release();
    third?.release();
    fourth?.release();
    fifth?.release();
  });

  it("enforces the global per-route ceiling", () => {
    const leases = [];
    for (let i = 0; i < SSE_MAX_CONCURRENT_GLOBAL; i += 1) {
      const lease = acquireSseSlot("wallet-stream", `user-${i}`);
      expect(lease).not.toBeNull();
      leases.push(lease);
    }
    expect(acquireSseSlot("wallet-stream", "one-more-user")).toBeNull();
    for (const lease of leases) lease?.release();
  });
});
