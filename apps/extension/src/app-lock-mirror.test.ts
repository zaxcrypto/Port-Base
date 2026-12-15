import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  appLockSyncHintForServerTruth,
  mirrorAppLockSyncHintToServerTruth,
  shouldMirrorAppLockSyncHint,
  type AppLockMirrorStorage,
} from "./app-lock-mirror.ts";
import { APP_LOCK_SYNC_KEY } from "./messages.ts";

const backgroundSrc = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
const fazerSyncSrc = readFileSync(new URL("./fazer-sync.ts", import.meta.url), "utf8");

function memoryStorage(initial: Record<string, unknown> = {}) {
  const map = new Map(Object.entries(initial));
  const writes: Record<string, unknown>[] = [];
  const storage: AppLockMirrorStorage = {
    async get(key: string) {
      return map.has(key) ? { [key]: map.get(key) } : {};
    },
    async set(items: Record<string, unknown>) {
      writes.push(items);
      for (const [key, value] of Object.entries(items)) map.set(key, value);
    },
  };
  return { storage, writes, map };
}

test("server-truth hints carry the full page-parser shape, never a partial one", () => {
  const hint = appLockSyncHintForServerTruth(false, 1_000);
  assert.deepEqual(hint, { locked: false, lastActiveAt: 1_000, updatedAt: 1_000 });
  assert.deepEqual(appLockSyncHintForServerTruth(true, 2_000), { locked: true, lastActiveAt: 2_000, updatedAt: 2_000 });
});

test("a stale locked:true mirror converges to unlocked when the server says so", async () => {
  const { storage, writes, map } = memoryStorage({
    [APP_LOCK_SYNC_KEY]: { locked: true, lastActiveAt: 500, updatedAt: 500 },
  });
  const wrote = await mirrorAppLockSyncHintToServerTruth(storage, false, 10_000);
  assert.equal(wrote, true);
  assert.equal(writes.length, 1);
  assert.deepEqual(map.get(APP_LOCK_SYNC_KEY), { locked: false, lastActiveAt: 10_000, updatedAt: 10_000 });
});

test("no write churn while the mirror already agrees with the server", async () => {
  const { storage, writes } = memoryStorage({
    [APP_LOCK_SYNC_KEY]: { locked: false, lastActiveAt: 500, updatedAt: 500 },
  });
  assert.equal(await mirrorAppLockSyncHintToServerTruth(storage, false, 10_000), false);
  assert.equal(writes.length, 0);
  assert.equal(shouldMirrorAppLockSyncHint({ locked: true, lastActiveAt: 0, updatedAt: 0 }, true, 100), false);
});

test("a hint newer than the server answer is never clobbered by an in-flight race", async () => {
  // The user locked at T=20_000 while a sync fetched earlier only now resolves with unlocked.
  const { storage, writes, map } = memoryStorage({
    [APP_LOCK_SYNC_KEY]: { locked: true, lastActiveAt: 19_000, updatedAt: 20_000 },
  });
  assert.equal(await mirrorAppLockSyncHintToServerTruth(storage, false, 10_000), false);
  assert.equal(writes.length, 0);
  assert.deepEqual(map.get(APP_LOCK_SYNC_KEY), { locked: true, lastActiveAt: 19_000, updatedAt: 20_000 });
});

test("a missing or malformed mirror heals on the first server answer", async () => {
  const empty = memoryStorage();
  assert.equal(await mirrorAppLockSyncHintToServerTruth(empty.storage, true, 5_000), true);
  assert.deepEqual(empty.map.get(APP_LOCK_SYNC_KEY), { locked: true, lastActiveAt: 5_000, updatedAt: 5_000 });

  // The pre-0.2.7 verify/lock intercept shape lacked lastActiveAt, so it parses as no hint at all.
  const malformed = memoryStorage({ [APP_LOCK_SYNC_KEY]: { locked: true, updatedAt: 500 } });
  assert.equal(await mirrorAppLockSyncHintToServerTruth(malformed.storage, false, 5_000), true);
  assert.deepEqual(malformed.map.get(APP_LOCK_SYNC_KEY), { locked: false, lastActiveAt: 5_000, updatedAt: 5_000 });
});

test("background wiring: every server-authoritative lock adoption converges the page-relay hint", () => {
  // The /api/extension/sync answer and the frame's own status poll both mirror into the hint key.
  const mirrorCalls = backgroundSrc.match(/mirrorAppLockSyncHintToServerTruth\(chrome\.storage\.local/g) ?? [];
  assert.equal(mirrorCalls.length, 2);
  // The verify/lock intercept hints are well-formed: asAppLockSyncHint rejects missing lastActiveAt.
  assert.ok(backgroundSrc.includes('[APP_LOCK_SYNC_KEY]: { locked: false, lastActiveAt: now, updatedAt: now }'));
  assert.ok(backgroundSrc.includes('[APP_LOCK_SYNC_KEY]: { locked: true, lastActiveAt: now, updatedAt: now }'));
  // The adoption keeps ordering protection against in-flight races through the mirror helper.
  assert.ok(backgroundSrc.includes('import { mirrorAppLockSyncHintToServerTruth } from "./app-lock-mirror.ts";'));
});

test("fazer-sync relay: re-injected hints keep their original updatedAt so the web freshness bound still applies", () => {
  // applyRemoteAppLock writes the hint verbatim - never re-stamping updatedAt - so a stale lock
  // cannot launder freshness through the relay, and the web gate's bounded predicate still expires it.
  assert.ok(fazerSyncSrc.includes("window.localStorage.setItem(APP_LOCK_STORAGE_KEY, JSON.stringify(hint))"));
  assert.ok(!fazerSyncSrc.includes("updatedAt: Date.now()"));
});
