import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asUnifiedState,
  computeJitteredBackoffMs,
  computeResumeJitterMs,
  createSingleFlightCoalescer,
  defaultUnifiedState,
  isAllowedProxyRequest,
  isWalletSnapshotFresh,
  mergeUnifiedState,
  shouldPauseBackgroundPolling,
  shouldPauseIdlePolling,
} from "./sync-store.ts";

test("single-flight coalescer deduplicates concurrent calls by key", async () => {
  const coalescer = createSingleFlightCoalescer();
  let executions = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const run = () =>
    coalescer.run("wallet:testnet", async () => {
      executions += 1;
      await gate;
      return "ok";
    });

  const p1 = run();
  const p2 = run();
  const p3 = run();
  assert.equal(coalescer.inFlightCount(), 1);
  release();
  assert.deepEqual(await Promise.all([p1, p2, p3]), ["ok", "ok", "ok"]);
  assert.equal(executions, 1);
  assert.equal(coalescer.inFlightCount(), 0);
});

test("jittered exponential backoff stays within +/-25% bounds and resume jitter stays in [0, max]", () => {
  assert.equal(computeJitteredBackoffMs(2_000, 1, 60_000, () => 0), 1_500);
  assert.equal(computeJitteredBackoffMs(2_000, 1, 60_000, () => 1), 2_500);
  assert.equal(computeJitteredBackoffMs(2_000, 3, 60_000, () => 0.5), 8_000);
  assert.equal(computeJitteredBackoffMs(2_000, 10, 60_000, () => 1), 60_000);

  assert.equal(computeResumeJitterMs(3_000, () => 0), 0);
  assert.equal(computeResumeJitterMs(3_000, () => 0.5), 1_500);
  assert.equal(computeResumeJitterMs(3_000, () => 1), 3_000);
});

test("shouldPauseBackgroundPolling pauses when signed out, App-Locked, or window is unfocused", () => {
  const base = defaultUnifiedState();
  assert.equal(shouldPauseBackgroundPolling(base, true), true);

  const authed = mergeUnifiedState(base, { auth: { authenticated: true, userId: "u1" } }, 100);
  assert.equal(shouldPauseBackgroundPolling(authed, true), false);
  assert.equal(shouldPauseBackgroundPolling(authed, false), true);

  const locked = mergeUnifiedState(authed, { appLock: { locked: true, updatedAt: 200 } }, 200);
  assert.equal(shouldPauseBackgroundPolling(locked, true), true);
});

test("shouldPauseIdlePolling pauses with no relevant tab open unless a call is live, and never overrides auth/lock/focus", () => {
  const base = defaultUnifiedState();
  const authed = mergeUnifiedState(base, { auth: { authenticated: true, userId: "u1" } }, 100);

  // No x.com/twitter.com/fazer.pro tab anywhere: idle polling pauses.
  assert.equal(shouldPauseIdlePolling(authed, true, { hasRelevantTab: false, hasLiveCall: false }), true);
  // A relevant tab keeps idle polling running.
  assert.equal(shouldPauseIdlePolling(authed, true, { hasRelevantTab: true, hasLiveCall: false }), false);
  // A ringing or connected call overrides the tab-presence pause: calls never miss fast polling.
  assert.equal(shouldPauseIdlePolling(authed, true, { hasRelevantTab: false, hasLiveCall: true }), false);
  assert.equal(shouldPauseIdlePolling(authed, true, { hasRelevantTab: true, hasLiveCall: true }), false);

  // The live-call override never weakens the auth, lock, or focus pauses.
  assert.equal(shouldPauseIdlePolling(base, true, { hasRelevantTab: true, hasLiveCall: true }), true);
  assert.equal(shouldPauseIdlePolling(authed, false, { hasRelevantTab: true, hasLiveCall: true }), true);
  const locked = mergeUnifiedState(authed, { appLock: { locked: true, updatedAt: 200 } }, 200);
  assert.equal(shouldPauseIdlePolling(locked, true, { hasRelevantTab: true, hasLiveCall: true }), true);
  assert.equal(shouldPauseIdlePolling(locked, true, { hasRelevantTab: false, hasLiveCall: false }), true);
});

test("mergeUnifiedState increments revision, preserves lock monotonicity, and wipes wallets on sign-out", () => {
  const initial = defaultUnifiedState();
  const signedIn = mergeUnifiedState(
    initial,
    {
      auth: { authenticated: true, userId: "user_1", handle: "zax", email: "zax@fazer.pro", checkedAt: 1000 },
      networkMode: "testnet",
      theme: { mode: "dark", palette: "red" },
      wallets: {
        testnet: {
          userId: "user_1", address: "0xabc",
          totalUsdc: "125.5",
          defaultChain: "arc",
          balancesByChain: { arc: 125.5 },
          fetchedAt: 1000,
          etag: 'W/"1"',
        },
      },
      etag: 'W/"1"',
    },
    1000,
  );
  assert.equal(signedIn.revision, 1);
  assert.equal(signedIn.networkMode, "testnet");
  assert.equal(signedIn.wallets.testnet?.totalUsdc, "125.5");
  assert.equal(isWalletSnapshotFresh(signedIn.wallets.testnet, 10_000), true);
  assert.equal(isWalletSnapshotFresh(signedIn.wallets.testnet, 20_000), false);

  const locked = mergeUnifiedState(signedIn, { appLock: { locked: true, updatedAt: 2000 } }, 2000);
  assert.equal(locked.appLock.locked, true);
  const staleUnlockIgnored = mergeUnifiedState(locked, { appLock: { locked: false, updatedAt: 1500 } }, 2100);
  assert.equal(staleUnlockIgnored.appLock.locked, true);

  const signedOut = mergeUnifiedState(staleUnlockIgnored, { auth: { authenticated: false } }, 3000);
  assert.equal(signedOut.revision, 4);
  assert.equal(signedOut.wallets.mainnet, null);
  assert.equal(signedOut.wallets.testnet, null);
  assert.equal(signedOut.etag, null);

  const sanitized = asUnifiedState({
    ...signedIn,
    token: "secret-cookie",
    auth: { ...signedIn.auth, sessionToken: "secret-bearer" },
  });
  assert.equal("token" in sanitized, false);
  assert.equal("sessionToken" in sanitized.auth, false);
});

test("isAllowedProxyRequest strictly permits only Fazer API routes and rejects arbitrary URLs", () => {
  assert.equal(isAllowedProxyRequest("GET", "/api/me"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/wallet?fresh=1"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/resolve/x?handle=alice"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/security/app-lock/status"), true);
  // v0.2.8 additions: notifications, refunds, asset detail/activity, escrow allowlist, users.
  assert.equal(isAllowedProxyRequest("GET", "/api/chat/calls/active"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/claim/linked"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/accounts"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/notifications"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/refunds"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/asset-detail?symbol=USDC"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/asset-activity?symbol=USDC&page=1"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/send/escrow-allowlist?symbol=NVDA"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/users/search?q=ali"), true);
  assert.equal(isAllowedProxyRequest("GET", "/api/users/fazeruser"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/security/app-lock/verify"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/security/app-lock/lock"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/security/app-lock/extend"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/pin/verify"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/auth/2fa/verify/passkey/options"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents/123/execute"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/claim/linked"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/notifications/read"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/refunds/claim"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/gas/preflight"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/payments/abc/refund"), true);
  assert.equal(isAllowedProxyRequest("DELETE", "/api/notifications"), true);
  assert.equal(isAllowedProxyRequest("GET", "https://evil.example/api/me"), false);
  assert.equal(isAllowedProxyRequest("GET", "//evil.example/api/me"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/pin/set"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/auth/logout"), false);
  // Vaults, swaps and unlisted routes stay denied in v0.2.8.
  assert.equal(isAllowedProxyRequest("GET", "/api/vaults/state"), false);
  assert.equal(isAllowedProxyRequest("GET", "/api/vaults/markets"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/vaults/action"), false);
  assert.equal(isAllowedProxyRequest("GET", "/api/swap/quote"), false);
  assert.equal(isAllowedProxyRequest("POST", "/api/swap/execute"), false);
  assert.equal(isAllowedProxyRequest("GET", "/api/notifications/latest"), false);
  assert.equal(isAllowedProxyRequest("DELETE", "/api/notifications/read"), false);
  assert.equal(isAllowedProxyRequest("DELETE", "/api/me"), false);
  assert.equal(isAllowedProxyRequest("PUT", "/api/me"), false);
});

test("mergeUnifiedState wipes wallets and etag when App Lock engages", () => {
  const snap = {
    balancesByChain: { arc: 5 },
    totalUsdc: "5.00",
    defaultChain: "arc",
    address: "0x1111111111111111111111111111111111111111",
    fetchedAt: 100,
    etag: "tag-1",
  };
  const signedIn = mergeUnifiedState(
    defaultUnifiedState(),
    {
      auth: { authenticated: true, userId: "u1" },
      wallets: { mainnet: { ...snap, userId: "u1", defaultChain: "base", balancesByChain: { base: 5 } }, testnet: { ...snap, userId: "u1" } },
      etag: "tag-1",
    },
    100,
  );
  assert.equal(signedIn.wallets.mainnet?.totalUsdc, "5.00");
  assert.equal(signedIn.etag, "tag-1");

  const locked = mergeUnifiedState(signedIn, { appLock: { locked: true, updatedAt: 200 } }, 200);
  assert.equal(locked.appLock.locked, true);
  assert.equal(locked.wallets.mainnet, null);
  assert.equal(locked.wallets.testnet, null);
  assert.equal(locked.etag, null);

  // A wallet patch that lands while still locked can never resurrect balances.
  const stillLocked = mergeUnifiedState(locked, { wallets: { mainnet: snap } }, 300);
  assert.equal(stillLocked.wallets.mainnet, null);
  assert.equal(stillLocked.etag, null);

  // Unlocking keeps the wipe (no balance resurrection) until a fresh sync repopulates it.
  const unlocked = mergeUnifiedState(stillLocked, { appLock: { locked: false, updatedAt: 400 } }, 400);
  assert.equal(unlocked.appLock.locked, false);
  assert.equal(unlocked.wallets.mainnet, null);
  assert.equal(unlocked.wallets.testnet, null);
});

test("asUnifiedState never rehydrates wallets or etag while locked", () => {
  const snap = {
    balancesByChain: { arc: 5 },
    totalUsdc: "5.00",
    defaultChain: "arc",
    address: "0x1111111111111111111111111111111111111111",
    fetchedAt: 100,
    etag: "tag-1",
  };
  const parsed = asUnifiedState({
    auth: { authenticated: true, userId: "u1", checkedAt: 100 },
    appLock: { locked: true, lockedAt: 200, updatedAt: 200 },
    wallets: { mainnet: snap, testnet: snap },
    etag: "tag-1",
  });
  assert.equal(parsed.appLock.locked, true);
  assert.equal(parsed.wallets.mainnet, null);
  assert.equal(parsed.wallets.testnet, null);
  assert.equal(parsed.etag, null);
});

test("asUnifiedState defaults wallet defaultChain per slot when omitted", () => {
  const snap = { userId: "u1", totalUsdc: "10.5", balancesByChain: { base: 10.5 }, fetchedAt: 1 };
  const state = asUnifiedState({
    auth: { authenticated: true, userId: "u1" },
    wallets: { mainnet: { ...snap }, testnet: { ...snap, balancesByChain: { arc: 10.5 } } },
  });
  assert.equal(state.wallets.mainnet?.defaultChain, "base");
  assert.equal(state.wallets.testnet?.defaultChain, "arc");
  // Reject explicit cross-network chains.
  const explicit = asUnifiedState({
    auth: { authenticated: true, userId: "u1" },
    wallets: { mainnet: { ...snap, defaultChain: "polygon" }, testnet: { ...snap, defaultChain: "base" } },
  });
  assert.equal(explicit.wallets.mainnet, null);
  assert.equal(explicit.wallets.testnet, null);
});

test("switching networks or users evicts stale balances and validators", () => {
  const snap = { userId: "a", totalUsdc: "3", balancesByChain: { base: 3 }, fetchedAt: 5 };
  const state = asUnifiedState({ auth: { authenticated: true, userId: "a" }, networkMode: "mainnet", wallets: { mainnet: snap }, etag: "etag" });
  assert.equal(state.wallets.mainnet?.totalUsdc, "3");
  assert.equal(mergeUnifiedState(state, { networkMode: "testnet" }).wallets.mainnet, null);
  const switched = mergeUnifiedState(state, { auth: { userId: "b" }, wallets: state.wallets });
  assert.equal(switched.wallets.mainnet, null);
  assert.equal(switched.etag, null);
  for (const bad of [{ blockchain: "ARC" }, { balancesByChain: { arc: 3 } }, { totalUsdc: "9" }, { userId: undefined }]) {
    const parsed = asUnifiedState({ ...state, wallets: { mainnet: { ...snap, ...bad } } });
    assert.equal(parsed.wallets.mainnet, null);
    assert.equal(parsed.etag, null);
  }
});
