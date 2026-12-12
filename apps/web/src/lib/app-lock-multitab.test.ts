import { describe, expect, it } from "vitest";
import {
  APP_LOCK_STALE_RESPONSE_WINDOW_MS,
  APP_LOCK_WINDOW_MS,
  reconcileAppLockWithServerStatus,
  type SharedAppLockState,
} from "./app-lock-state";

const WINDOW = APP_LOCK_WINDOW_MS;

function unlockedServer(minutesAgo = 1) {
  // Lease minted `minutesAgo` minutes ago: expires window-minutes later.
  const now = Date.now();
  return { unlocked: true, expiresAt: new Date(now + WINDOW - minutesAgo * 60_000).toISOString() };
}

describe("multi-tab stale locked-response reconciliation", () => {
  it("flags a locked answer contradicting a fresh cross-tab unlock as a stale-response race", () => {
    const now = Date.now();
    const shared: SharedAppLockState = { locked: false, lastActiveAt: now - 1_000, updatedAt: now - 2_000 };
    const result = reconcileAppLockWithServerStatus({ unlocked: false, expiresAt: null }, shared, now, WINDOW);
    expect(result.staleLockResponse).toBe(true);
    expect(result.unlocked).toBe(false);
    // Crucially the shared state is NOT clobbered with locked:true and the server lease is never wiped.
    expect(result.nextShared.locked).toBe(false);
    expect(result.shouldLockServer).toBe(false);
  });

  it("treats a locked answer as authoritative when the shared unlock is older than the race window", () => {
    const now = Date.now();
    const shared: SharedAppLockState = {
      locked: false,
      lastActiveAt: now - APP_LOCK_STALE_RESPONSE_WINDOW_MS - 5_000,
      updatedAt: now - APP_LOCK_STALE_RESPONSE_WINDOW_MS - 5_000,
    };
    const result = reconcileAppLockWithServerStatus({ unlocked: false, expiresAt: null }, shared, now, WINDOW);
    expect(result.staleLockResponse).toBe(false);
    expect(result.unlocked).toBe(false);
    expect(result.nextShared.locked).toBe(true);
  });

  it("treats a locked answer as authoritative when no shared state exists", () => {
    const now = Date.now();
    const result = reconcileAppLockWithServerStatus({ unlocked: false, expiresAt: null }, null, now, WINDOW);
    expect(result.staleLockResponse).toBe(false);
    expect(result.nextShared.locked).toBe(true);
  });

  it("treats a locked answer as authoritative when shared state is already locked", () => {
    const now = Date.now();
    const shared: SharedAppLockState = { locked: true, lastActiveAt: now - 1_000, updatedAt: now - 1_000 };
    const result = reconcileAppLockWithServerStatus({ unlocked: false, expiresAt: null }, shared, now, WINDOW);
    expect(result.staleLockResponse).toBe(false);
  });

  it("still heals a genuinely unlocked lease exactly as before", () => {
    const now = Date.now();
    const result = reconcileAppLockWithServerStatus(unlockedServer(), null, now, WINDOW);
    expect(result.unlocked).toBe(true);
    expect(result.staleLockResponse).toBe(false);
    expect(result.shouldLockServer).toBe(false);
  });

  it("still locks out a lease whose idle window truly expired", () => {
    const now = Date.now();
    // Lease minted 31 minutes ago: expired even though the server cookie claim says unlocked.
    const stale = { unlocked: true, expiresAt: new Date(now - 60_000).toISOString() };
    const result = reconcileAppLockWithServerStatus(stale, null, now, WINDOW);
    expect(result.unlocked).toBe(false);
    expect(result.shouldLockServer).toBe(true);
  });

  it("the stale window is bounded well under the idle window", () => {
    expect(APP_LOCK_STALE_RESPONSE_WINDOW_MS).toBeLessThan(WINDOW);
    expect(APP_LOCK_STALE_RESPONSE_WINDOW_MS).toBe(15_000);
  });
});
