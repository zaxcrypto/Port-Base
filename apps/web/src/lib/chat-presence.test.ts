import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PRESENCE_OFFLINE_DEBOUNCE_MS,
  PRESENCE_ONLINE_REANNOUNCE_MS,
  presenceConnect,
  presenceDisconnect,
  resetChatPresenceForTests,
} from "./chat-presence";

describe("chat presence debounce", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    resetChatPresenceForTests();
  });

  afterEach(() => {
    resetChatPresenceForTests();
    vi.useRealTimers();
  });

  it("announces online promptly on the very first connect", () => {
    expect(presenceConnect("u1").announce).toBe(true);
  });

  it("suppresses rotation reconnects inside the reannounce window", () => {
    expect(presenceConnect("u1").announce).toBe(true);
    // Rotation reconnect ~50s later, inside the 60s window: no reannounce.
    vi.advanceTimersByTime(50_000);
    expect(presenceConnect("u1").announce).toBe(false);
    // Continuous rotation never re-announces because the window refreshes per connect.
    vi.advanceTimersByTime(50_000);
    expect(presenceConnect("u1").announce).toBe(false);
  });

  it("re-announces when the reconnect falls outside the reannounce window", () => {
    expect(presenceConnect("u1").announce).toBe(true);
    vi.advanceTimersByTime(PRESENCE_ONLINE_REANNOUNCE_MS + 1_000);
    expect(presenceConnect("u1").announce).toBe(true);
  });

  it("cancels the debounced offline commit when the user reconnects (rotation)", () => {
    const commit = vi.fn();
    presenceConnect("u1");
    presenceDisconnect("u1", commit);
    // Client reconnects ~3s later, well inside the debounce delay.
    vi.advanceTimersByTime(3_000);
    presenceConnect("u1");
    vi.advanceTimersByTime(PRESENCE_OFFLINE_DEBOUNCE_MS + 5_000);
    expect(commit).not.toHaveBeenCalled();
  });

  it("commits offline after the debounce delay when the user genuinely leaves", () => {
    const commit = vi.fn();
    presenceConnect("u1");
    presenceDisconnect("u1", commit);
    vi.advanceTimersByTime(PRESENCE_OFFLINE_DEBOUNCE_MS - 1);
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("re-announces online after a committed offline even inside the time window", () => {
    const commit = vi.fn();
    expect(presenceConnect("u1").announce).toBe(true);
    presenceDisconnect("u1", commit);
    // Offline actually commits - peers were told the user left.
    vi.advanceTimersByTime(PRESENCE_OFFLINE_DEBOUNCE_MS + 100);
    expect(commit).toHaveBeenCalledTimes(1);
    // Reconnect still inside the 60s reannounce window, but must re-announce anyway.
    expect(presenceConnect("u1").announce).toBe(true);
  });

  it("fires the offline commit only once for repeated disconnects", () => {
    const commit = vi.fn();
    presenceConnect("u1");
    presenceDisconnect("u1", commit);
    vi.advanceTimersByTime(1_000);
    presenceDisconnect("u1", commit);
    vi.advanceTimersByTime(PRESENCE_OFFLINE_DEBOUNCE_MS + 100);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("keeps per-user state isolated", () => {
    expect(presenceConnect("u1").announce).toBe(true);
    expect(presenceConnect("u2").announce).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(presenceConnect("u1").announce).toBe(false);
    expect(presenceConnect("u2").announce).toBe(false);
  });
});
