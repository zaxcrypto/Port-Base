import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  asEndedCallIds,
  ENDED_CALL_IDS_STORAGE_KEY,
  hasRealCallPeerIdentity,
  MAX_ENDED_CALL_IDS,
  mergeEndedCallIds,
} from "./call-sync.ts";
import { createBackgroundNotificationWatcher, DEFAULT_ORB_NOTIFY_STATE, type OrbNotificationItem, type OrbNotifyStorageState } from "./orb-notifications.ts";

test("ended call ledger shares key, cap and merge semantics with the web side", () => {
  // apps/web/src/features/chat/calls/call-ended-ledger.ts uses the same values - change both together.
  assert.equal(ENDED_CALL_IDS_STORAGE_KEY, "fazer.call.endedIds.v1");
  assert.equal(MAX_ENDED_CALL_IDS, 200);
  assert.deepEqual(asEndedCallIds(null), []);
  assert.deepEqual(asEndedCallIds(["a", "", 3, "b", "a"]), ["a", "b"]);
  assert.deepEqual(mergeEndedCallIds(["a", "b"], ["a", "c"]), ["b", "a", "c"]);
  const many = Array.from({ length: 250 }, (_, i) => `call-${i}`);
  const merged = mergeEndedCallIds([], many);
  assert.equal(merged.length, 200);
  assert.equal(merged[0], "call-50");
  assert.equal(merged[199], "call-249");
});

test("real peer identity rule rejects empty and defaulted Fazer user shapes only", () => {
  assert.equal(hasRealCallPeerIdentity("", ""), false);
  assert.equal(hasRealCallPeerIdentity(undefined, undefined), false);
  assert.equal(hasRealCallPeerIdentity("Fazer user", ""), false);
  assert.equal(hasRealCallPeerIdentity("", "Fazer user"), false);
  assert.equal(hasRealCallPeerIdentity("@", ""), false);
  assert.equal(hasRealCallPeerIdentity("@dev", ""), true);
  assert.equal(hasRealCallPeerIdentity("", "Dev"), true);
  assert.equal(hasRealCallPeerIdentity("fazer user", "@dev"), true, "any real field wins");
});

test("watcher never alerts incoming-call rows whose callId is blocklisted as terminal", async () => {
  const ended = new Set(["call-dead"]);
  let state: OrbNotifyStorageState = { ...DEFAULT_ORB_NOTIFY_STATE, baselineHydrated: true, cursor: "c0" };
  const sent: OrbNotificationItem[][] = [];
  const watcher = createBackgroundNotificationWatcher({
    webOrigin: "https://fazer.pro",
    getIdleState: async () => "active",
    getState: async () => state,
    setState: async (next) => {
      state = next;
    },
    isCallEnded: (callId) => ended.has(callId),
    fetchFn: (async () =>
      new Response(
        JSON.stringify({
          cursor: "c1",
          activeCallId: null,
          liveCallId: null,
          items: [
            {
              id: "incoming-call:call-dead",
              type: "system",
              category: "call",
              title: "Incoming call",
              body: "Incoming call from @dev",
              summary: "Incoming call from @dev",
              createdAt: new Date().toISOString(),
              url: "/chat",
              callId: "call-dead",
              handle: "@dev",
            },
          ],
        }),
        { status: 200 },
      )) as typeof fetch,
    getActiveTabId: async () => 7,
    sendToTab: async (_tabId, message) => {
      sent.push(message.items);
      return true;
    },
  });
  const outcome = await watcher.poll({ force: true });
  assert.equal(outcome.delivered, 0, "blocklisted call rows never reach orb tabs");
  assert.equal(sent.length, 0);
  assert.ok(
    state.seenIds.some((key) => key.startsWith("incoming-call:call-dead")),
    "the dead row is silently ledgered so it can never alert later either",
  );
});

test("background worker enforces the blocklist in validation, persist and terminal paths", () => {
  const bg = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.ok(bg.includes("ENDED_CALL_IDS_STORAGE_KEY"), "worker hydrates the shared ledger key");
  assert.ok(bg.includes("markCallsEnded"), "worker owns a terminal-marking enforcement path");
  assert.ok(bg.includes("isCallIdEnded(state.callId)"), "live publishes of dead calls are never stored or broadcast");
  assert.ok(bg.includes("rawState && isCallIdEnded(rawState.callId) ? null : rawState"), "persisted island states of dead calls never rehydrate");
  assert.ok(bg.includes("rawFallbackState && isCallIdEnded(rawFallbackState.callId) ? null : rawFallbackState"), "mirrored rehydration snapshots of dead calls never rehydrate");
  assert.ok(bg.includes("if (callId) void markCallsEnded([callId]);"), "server-proven terminal poll transitions are ledgered");
  assert.ok(bg.includes("scrubPersistedCallArtifacts"), "marking deletes session mirrors and worker state");
});

test("fazer-sync relay drops terminal states, wipes terminal mirrors, and forwards the ledger", () => {
  const sync = readFileSync(new URL("./fazer-sync.ts", import.meta.url), "utf8");
  assert.ok(sync.includes("CALL_ENDED_SYNC_MESSAGE"), "relay forwards ended ids to the worker");
  assert.ok(sync.includes("relayEndedCallIds.has(state.callId)"), "relay drops call states of terminal ids");
  assert.ok(sync.includes("relayEndedCallIds.has(snapshotCallId)"), "relay never mirrors terminal snapshots");
  assert.ok(sync.includes("readPageLedgerCallIds"), "startup sweep propagates the page ledger");
});
