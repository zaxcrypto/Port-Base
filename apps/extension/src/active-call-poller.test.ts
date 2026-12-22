import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACTIVE_CALL_AUTH_BACKOFF_MS,
  ACTIVE_CALL_IDLE_INTERVAL_MS,
  ACTIVE_CALL_RING_INTERVAL_MS,
  createActiveCallPoller,
  type ActiveCallPollerSnapshot,
} from "./active-call-poller.ts";
import { ACTIVE_CALL_RING_FRESHNESS_MS, asActiveCallRingingIslandState, type CallIslandState } from "./call-sync.ts";

function activePayload(overrides: {
  call?: Record<string, unknown>;
  peer?: Record<string, unknown>;
} = {}) {
  const createdAt = new Date(10_000).toISOString();
  return {
    call: {
      id: "call-1",
      status: "ringing",
      callerId: "caller-1",
      calleeId: "callee-1",
      createdAt,
      conversationId: "conversation-1",
      callerKeyVersion: 2,
      calleeKeyVersion: 3,
      connectedAt: null,
      ...overrides.call,
    },
    peer: {
      id: "caller-1",
      name: "Dev Example",
      handle: "@dev",
      avatar: "astro-bot",
      isOnline: true,
      activeKeyVersion: 2,
      publicKeys: {},
      ...overrides.peer,
    },
  };
}

test("active-call validator accepts only fresh incoming ringing rows with real identity", () => {
  const state = asActiveCallRingingIslandState(activePayload(), 20_000);
  assert.deepEqual(state, {
    callId: "call-1",
    phase: "incoming",
    peerName: "Dev Example",
    peerHandle: "@dev",
    peerAvatar: "astro-bot",
    startedAtMs: null,
    ringStartedAtMs: 10_000,
    muted: false,
  });

  assert.equal(asActiveCallRingingIslandState(activePayload({ call: { status: "accepted" } }), 20_000), null);
  assert.equal(asActiveCallRingingIslandState(activePayload({ peer: { id: "callee-1" } }), 20_000), null, "outgoing direction is rejected");
  assert.equal(asActiveCallRingingIslandState(activePayload({ peer: { handle: "", name: "Fazer user" } }), 20_000), null, "ghost identity is rejected");
  assert.equal(asActiveCallRingingIslandState(activePayload({ call: { createdAt: "bad" } }), 20_000), null);
  assert.equal(asActiveCallRingingIslandState(activePayload(), 10_000 + ACTIVE_CALL_RING_FRESHNESS_MS + 1), null, "older than 30s is not a new worker ring");
  assert.equal(asActiveCallRingingIslandState(activePayload(), 4_999), null, "large future clock skew is rejected");
  assert.equal(asActiveCallRingingIslandState(activePayload(), 5_000)?.callId, "call-1", "small cross-clock skew is tolerated");
});

test("active-call poller publishes one validated ring with credentials and then deduplicates it", async () => {
  let clock = 20_000;
  let current: ActiveCallPollerSnapshot = { state: null, ownerTabId: null };
  const published: CallIslandState[] = [];
  const credentialsSeen: Array<RequestCredentials | undefined> = [];
  const cacheSeen: Array<RequestCache | undefined> = [];
  const poller = createActiveCallPoller({
    webOrigin: "https://fazer.pro",
    fetchFn: (async (_input, init) => {
      credentialsSeen.push(init?.credentials);
      cacheSeen.push(init?.cache);
      return new Response(JSON.stringify(activePayload()), { status: 200 });
    }) as typeof fetch,
    getCurrentCall: () => current,
    isCallEnded: () => false,
    publishRinging: async (state) => {
      published.push(state);
      current = { state, ownerTabId: null };
      return true;
    },
    clearWorkerRinging: async () => undefined,
    now: () => clock,
  });

  const first = await poller.poll();
  assert.equal(first.polled, true);
  assert.equal(first.polled, true);
  assert.equal("ring" in first && first.ring, "published");
  assert.equal(published.length, 1);
  assert.equal(published[0].peerHandle, "@dev");
  assert.deepEqual(credentialsSeen, ["include"]);
  assert.deepEqual(cacheSeen, ["no-store"]);

  const second = await poller.poll();
  assert.equal(second.polled, true);
  assert.equal("ring" in second && second.ring, "duplicate");
  assert.equal(published.length, 1, "worker polling must not rebroadcast the same ring every few seconds");

  current = { state: { ...published[0], phase: "connecting" }, ownerTabId: null };
  const owned = await poller.poll();
  assert.equal(owned.polled, true);
  assert.equal("ring" in owned && owned.ring, "owned");
  assert.equal(published.length, 1, "post-accept ownership is never dragged back to ringing");
  assert.equal(poller.intervalMs(), ACTIVE_CALL_RING_INTERVAL_MS, "connecting heals within the fast cadence after a tab switch");

  clock += 1;
  current = { state: published[0], ownerTabId: null };
  assert.equal(poller.intervalMs(), ACTIVE_CALL_RING_INTERVAL_MS);
});

test("active-call poller blocks ended calls and never seizes an existing owner", async () => {
  const currentState: CallIslandState = {
    callId: "other-call",
    phase: "incoming",
    peerName: "Other",
    peerHandle: "@other",
    peerAvatar: null,
    startedAtMs: null,
    muted: false,
  };
  let current: ActiveCallPollerSnapshot = { state: currentState, ownerTabId: 77 };
  let publishCount = 0;
  const poller = createActiveCallPoller({
    webOrigin: "https://fazer.pro",
    fetchFn: (async () => new Response(JSON.stringify(activePayload()), { status: 200 })) as typeof fetch,
    getCurrentCall: () => current,
    isCallEnded: (callId) => callId === "call-1",
    publishRinging: async () => {
      publishCount += 1;
      return true;
    },
    clearWorkerRinging: async () => undefined,
    now: () => 20_000,
  });

  const ended = await poller.poll();
  assert.equal(ended.polled, true);
  assert.equal("ring" in ended && ended.ring, "ended");
  assert.equal(publishCount, 0);

  const livePoller = createActiveCallPoller({
    webOrigin: "https://fazer.pro",
    fetchFn: (async () => new Response(JSON.stringify(activePayload()), { status: 200 })) as typeof fetch,
    getCurrentCall: () => current,
    isCallEnded: () => false,
    publishRinging: async () => {
      publishCount += 1;
      return true;
    },
    clearWorkerRinging: async () => undefined,
    now: () => 20_000,
  });
  const occupied = await livePoller.poll();
  assert.equal(occupied.polled, true);
  assert.equal("ring" in occupied && occupied.ring, "occupied");
  assert.equal(publishCount, 0, "existing ranked state is never overwritten by worker polling");
});

test("active-call poller clears only an unowned incoming ring when the server authoritatively has no call", async () => {
  const ring: CallIslandState = {
    callId: "call-1",
    phase: "incoming",
    peerName: "Dev",
    peerHandle: "@dev",
    peerAvatar: null,
    startedAtMs: null,
    muted: false,
  };
  let current: ActiveCallPollerSnapshot = { state: ring, ownerTabId: null };
  const cleared: string[] = [];
  const poller = createActiveCallPoller({
    webOrigin: "https://fazer.pro",
    fetchFn: (async () => new Response(JSON.stringify({ call: null, peer: null }), { status: 200 })) as typeof fetch,
    getCurrentCall: () => current,
    isCallEnded: () => false,
    publishRinging: async () => true,
    clearWorkerRinging: async (callId) => {
      cleared.push(callId);
      current = { state: null, ownerTabId: null };
    },
    now: () => 20_000,
  });
  const result = await poller.poll();
  assert.equal(result.polled, true);
  assert.equal("cleared" in result && result.cleared, true);
  assert.deepEqual(cleared, ["call-1"]);

  current = { state: ring, ownerTabId: 44 };
  const webOwned = await poller.poll();
  assert.equal(webOwned.polled, true);
  assert.equal("cleared" in webOwned ? webOwned.cleared : undefined, undefined);
  assert.deepEqual(cleared, ["call-1"], "a Fazer-tab-owned ring belongs to the web ownership pipeline");
});

test("a stale empty response cannot clear a call accepted during the request", async () => {
  const state = asActiveCallRingingIslandState(activePayload(), 20_000)!;
  let current = state;
  const gone: string[] = [];
  const poller = createActiveCallPoller({
    webOrigin: "https://fazer.pro",
    fetchFn: async () => {
      current = { ...state, phase: "active" };
      return Response.json({ call: null, peer: null });
    },
    getCurrentCall: () => ({ state: current, ownerTabId: null }),
    isCallEnded: () => false,
    publishRinging: async () => false,
    clearWorkerRinging: async () => assert.fail("ring should not be cleared"),
    onLiveCallGone: async (id) => { gone.push(id); },
  });
  await poller.poll();
  assert.deepEqual(gone, []);
  await poller.poll();
  assert.deepEqual(gone, ["call-1"]);
});

test("active-call poller fires onAuthoritativeEmpty when idle so lingering push call toasts clear on hangup", async () => {
  let emptyCallbacks = 0;
  const poller = createActiveCallPoller({
    webOrigin: "https://fazer.pro",
    fetchFn: (async () => new Response(JSON.stringify({ call: null, peer: null }), { status: 200 })) as typeof fetch,
    getCurrentCall: () => ({ state: null, ownerTabId: null }),
    isCallEnded: () => false,
    publishRinging: async () => true,
    clearWorkerRinging: async () => undefined,
    onAuthoritativeEmpty: async () => {
      emptyCallbacks += 1;
    },
    now: () => 20_000,
  });
  const result = await poller.poll();
  assert.equal(result.polled, true);
  assert.equal("reason" in result && result.reason, "empty");
  assert.equal(emptyCallbacks, 1, "authoritative empty clears lingering push-delivered call toasts");
});

test("active-call poller backs off unauthorized responses for 30s and invokes the sign-out hook once per response", async () => {
  let clock = 20_000;
  let fetches = 0;
  let unauthorized = 0;
  const poller = createActiveCallPoller({
    webOrigin: "https://fazer.pro",
    fetchFn: (async () => {
      fetches += 1;
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    }) as typeof fetch,
    getCurrentCall: () => ({ state: null, ownerTabId: null }),
    isCallEnded: () => false,
    publishRinging: async () => true,
    clearWorkerRinging: async () => undefined,
    onUnauthorized: () => {
      unauthorized += 1;
    },
    now: () => clock,
  });
  const first = await poller.poll();
  assert.equal(first.reason, "unauthorized");
  assert.equal(fetches, 1);
  assert.equal(unauthorized, 1);
  assert.deepEqual(await poller.poll(), { polled: false, reason: "auth_backoff" });
  assert.equal(fetches, 1);
  clock += ACTIVE_CALL_AUTH_BACKOFF_MS;
  await poller.poll();
  assert.equal(fetches, 2);
  poller.resetBackoff();
  await poller.poll();
  assert.equal(fetches, 3);
});

test("active-call poller halts entirely while the sign-in hint is false and resumes when it flips", async () => {
  let fetches = 0;
  let signedIn = false;
  const poller = createActiveCallPoller({
    webOrigin: "https://fazer.pro",
    fetchFn: (async () => {
      fetches += 1;
      return new Response(JSON.stringify(activePayload()), { status: 200 });
    }) as typeof fetch,
    isSignedIn: () => signedIn,
    getCurrentCall: () => ({ state: null, ownerTabId: null }),
    isCallEnded: () => false,
    publishRinging: async () => true,
    clearWorkerRinging: async () => undefined,
    now: () => 20_000,
  });

  // Signed out: polls short-circuit locally with zero network, no matter how often the loop ticks.
  assert.deepEqual(await poller.poll(), { polled: false, reason: "inactive" });
  assert.deepEqual(await poller.poll(), { polled: false, reason: "inactive" });
  assert.equal(fetches, 0);

  // The hint flipping back on sign-in re-enables polling with no restart or manual reset.
  signedIn = true;
  const resumed = await poller.poll();
  assert.equal(resumed.polled, true);
  assert.equal(fetches, 1);
});

test("active-call poller caches ETag and short-circuits on 304 Not Modified", async () => {
  const seenHeaders: Array<Record<string, string> | undefined> = [];
  let calls = 0;
  const poller = createActiveCallPoller({
    webOrigin: "https://fazer.pro",
    fetchFn: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      seenHeaders.push(init?.headers as Record<string, string> | undefined);
      if (calls === 1) {
        return new Response(JSON.stringify({ call: null, peer: null }), {
          status: 200,
          headers: { ETag: 'W/"empty-1"' },
        });
      }
      return new Response(null, { status: 304, headers: { ETag: 'W/"empty-1"' } });
    }) as typeof fetch,
    getCurrentCall: () => ({ state: null, ownerTabId: null }),
    isCallEnded: () => false,
    publishRinging: async () => true,
    clearWorkerRinging: async () => undefined,
    now: () => 20_000,
  });

  const first = await poller.poll();
  assert.equal(first.polled, true);
  assert.equal("status" in first && first.status, 200);
  assert.equal(seenHeaders[0], undefined);

  const second = await poller.poll();
  assert.equal(second.polled, true);
  assert.equal("status" in second && second.status, 304);
  assert.equal("reason" in second && second.reason, "empty");
  assert.deepEqual(seenHeaders[1], { "If-None-Match": 'W/"empty-1"' });
});

test("active-call validator and poller promote accepted calls to connecting or active", async () => {
  const { asActiveCallLiveIslandState } = await import("./call-sync.ts");
  const accepted = activePayload({
    call: { status: "accepted", connectedAt: null },
  });
  const connecting = asActiveCallLiveIslandState(accepted);
  assert.equal(connecting?.phase, "connecting");
  assert.equal(connecting?.startedAtMs, null);

  const connectedAt = new Date(18_000).toISOString();
  const liveConnected = asActiveCallLiveIslandState(activePayload({
    call: { status: "accepted", connectedAt },
  }));
  assert.equal(liveConnected?.phase, "active");
  assert.equal(liveConnected?.startedAtMs, 18_000);
  assert.equal(asActiveCallLiveIslandState(activePayload({ peer: { handle: "", name: "Fazer user" } })), null);

  const synced: CallIslandState[] = [];
  const poller = createActiveCallPoller({
    webOrigin: "https://fazer.pro",
    fetchFn: (async () => new Response(JSON.stringify(accepted), { status: 200 })) as typeof fetch,
    getCurrentCall: () => ({
      state: {
        callId: "call-1",
        phase: "incoming",
        peerName: "Dev Example",
        peerHandle: "@dev",
        peerAvatar: null,
        startedAtMs: null,
        muted: false,
      },
      ownerTabId: null,
    }),
    isCallEnded: () => false,
    publishRinging: async () => true,
    clearWorkerRinging: async () => undefined,
    syncLiveCall: async (state) => {
      synced.push(state);
    },
    now: () => 20_000,
  });
  const result = await poller.poll();
  assert.equal(result.polled, true);
  assert.equal("ring" in result && result.ring, "owned");
  assert.equal("reason" in result && result.reason, "live");
  assert.equal(synced.length, 1);
  assert.equal(synced[0]?.phase, "connecting");
});

test("idle cadence is a relaxed 30s; ringing still polls fast", () => {
  assert.equal(ACTIVE_CALL_IDLE_INTERVAL_MS, 30_000, "idle browsers poll at 2 req/min, not 15");
  assert.equal(ACTIVE_CALL_RING_INTERVAL_MS, 5_000, "ring recovery is bounded to 12 scheduled reads per minute");
  assert.ok(ACTIVE_CALL_IDLE_INTERVAL_MS > ACTIVE_CALL_RING_INTERVAL_MS);
});
