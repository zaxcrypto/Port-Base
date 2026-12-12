import assert from "node:assert/strict";
import { test } from "node:test";
import { APP_LOCK_SYNC_KEY, asAppLockSyncHint } from "./messages.ts";

test("asAppLockSyncHint validates cross-surface App Lock sync payloads defensively", () => {
  assert.equal(APP_LOCK_SYNC_KEY, "appLockSync");
  assert.deepEqual(asAppLockSyncHint({ locked: false, lastActiveAt: 1000, updatedAt: 2000 }), {
    locked: false,
    lastActiveAt: 1000,
    updatedAt: 2000,
  });
  assert.deepEqual(asAppLockSyncHint({ locked: true, lastActiveAt: 0, updatedAt: 5000 }), {
    locked: true,
    lastActiveAt: 0,
    updatedAt: 5000,
  });
  assert.equal(asAppLockSyncHint(null), null);
  assert.equal(asAppLockSyncHint({ locked: "no", lastActiveAt: 0, updatedAt: 1 }), null);
  assert.equal(asAppLockSyncHint({ locked: false, lastActiveAt: -1, updatedAt: 1 }), null);
  assert.equal(asAppLockSyncHint({ locked: false, lastActiveAt: 1, updatedAt: Number.NaN }), null);
});
