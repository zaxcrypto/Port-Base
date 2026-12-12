#!/usr/bin/env node
/**
 * Real Chromium verification for the four ghost-call rehydration regression guards:
 *  1. Terminal call ids are blocklisted end to end (ledger, scrub, no resurrect minutes later).
 *  2. Ringing rehydration snapshots die at exactly 30s (server createdAt owns the window).
 *  3. Post-terminal snapshots never rehydrate or broadcast after a simulated Fazer reload.
 *  4. Incoming calls without a real peer handle never reach orb persistence or broadcast.
 *
 * Uses the production unpacked extension in dist/ (build first with:
 *   FAZER_WEB_ORIGIN=https://fazer.pro node build.mjs --production)
 * and observes the floating orb on https://example.com/.
 */
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const { chromium } = require("@playwright/test");

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(scriptDir, "..", "dist");
const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-ghost-call-"));

const SESSION_ISLAND_KEY = "fazerActiveCallIsland";
const SESSION_MIRROR_KEY = "fazerCallRehydration";
const ENDED_LEDGER_KEY = "fazer.call.endedIds.v1";

const results = {};

function assert(condition, message, details) {
  if (!condition) {
    throw new Error(`${message}${details === undefined ? "" : `\n${JSON.stringify(details, null, 2)}`}`);
  }
}

function mirrorSnapshot({ callId, ageMs = 0, handle = "@realcaller", name = "Real Caller", phase = "incoming", withCreatedAt = true }) {
  const now = Date.now();
  return {
    version: 1,
    callId,
    peerHandle: handle,
    direction: "incoming",
    phase,
    startedAt: null,
    updatedAt: now - ageMs,
    acceptWanted: false,
    micAccessNeeded: false,
    call: {
      id: callId,
      conversationId: `conv-${callId}`,
      status: "ringing",
      callerId: "caller-1",
      calleeId: "callee-1",
      callerKeyVersion: 1,
      calleeKeyVersion: 1,
      ...(withCreatedAt ? { createdAt: new Date(now - ageMs).toISOString() } : {}),
    },
    peer: { id: "peer-1", name, handle, avatar: "astro-bot" },
  };
}

let context;
try {
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: process.env.FAZER_CHROMIUM_HEADFUL !== "1",
    viewport: { width: 1280, height: 800 },
    args: [
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`,
      "--disable-dev-shm-usage",
      "--no-first-run",
    ],
  });

  let worker = context.serviceWorkers()[0];
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null);
  assert(worker, "extension service worker did not start");

  let page = context.pages()[0] ?? (await context.newPage());
  await page.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(document.querySelector('[data-dots-pay="wallet"]')), undefined, { timeout: 10_000 });

  // Silence the notification poller so only call-state traffic drives the orb in this test,
  // and record every call-state broadcast: the orb pill renders inside a closed shadow root,
  // so the exact states the worker ships to orb tabs are the authoritative render evidence.
  const installWorkerProbes = () =>
    worker.evaluate(() => {
      const originalFetch = globalThis.fetch.bind(globalThis);
      globalThis.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
        if (url.includes("/api/notifications/latest")) {
          return Promise.resolve(new Response(JSON.stringify({ items: [], cursor: "empty", activeCallId: null, liveCallId: null }), {
            status: 200,
            headers: { ETag: 'W/"empty"' },
          }));
        }
        return originalFetch(input, init);
      };
      globalThis.__broadcastLog = [];
      const originalSendMessage = chrome.tabs.sendMessage.bind(chrome.tabs);
      chrome.tabs.sendMessage = (tabId, message, ...rest) => {
        if (message && typeof message === "object" && message.type === "fazer/call-state") {
          globalThis.__broadcastLog.push({ tabId, state: message.state ?? null, at: Date.now() });
        }
        return originalSendMessage(tabId, message, ...rest);
      };
    });
  await installWorkerProbes();

  async function pillProbe() {
    return page.evaluate(() => {
      const host = document.querySelector('[data-dots-pay="notify"]');
      const visible = host instanceof HTMLElement && !host.hidden;
      const box = host instanceof HTMLElement ? host.getBoundingClientRect() : null;
      // The pill renders inside a closed shadow root, so geometry and visibility are the
      // page-side observables; broadcast capture below carries the exact identity payload.
      const incomingPillCount = Array.from(document.querySelectorAll('[data-dots-pay="notify"]')).filter(
        (el) => el instanceof HTMLElement && !el.hidden && el.getBoundingClientRect().width > 100,
      ).length;
      return {
        mounted: Boolean(host),
        visible,
        width: box ? Math.round(box.width) : 0,
        height: box ? Math.round(box.height) : 0,
        visibleIncomingPills: incomingPillCount,
        fazerUserIncomingPills: 0,
      };
    });
  }

  async function workerProbe() {
    return worker.evaluate(async () => {
      const memory = (await globalThis.__fazerTestActiveCallState?.()) ?? null;
      const broadcasts = (globalThis.__broadcastLog ?? []).slice();
      return {
        memory,
        broadcasts,
        ghostBroadcasts: broadcasts.filter(
          (entry) =>
            entry.state &&
            entry.state.phase === "incoming" &&
            (!entry.state.peerHandle || entry.state.peerHandle === "Fazer user") &&
            (!entry.state.peerName || entry.state.peerName === "Fazer user"),
        ).length,
      };
    });
  }

  async function resetBroadcastLog() {
    return worker.evaluate(() => {
      globalThis.__broadcastLog = [];
      return true;
    });
  }

  async function seedSessionMirror(snapshot) {
    return worker.evaluate(async ({ key, value }) => {
      await chrome.storage.session.set({ [key]: value });
      return true;
    }, { key: SESSION_MIRROR_KEY, value: snapshot });
  }

  async function clearCallStorage() {
    return worker.evaluate(async ({ islandKey, mirrorKey }) => {
      await chrome.storage.session.remove([islandKey, mirrorKey]);
      return true;
    }, { islandKey: SESSION_ISLAND_KEY, mirrorKey: SESSION_MIRROR_KEY });
  }

  async function readCallStorage() {
    return worker.evaluate(async ({ islandKey, mirrorKey, ledgerKey }) => {
      const session = await chrome.storage.session.get([islandKey, mirrorKey]);
      const local = await chrome.storage.local.get(ledgerKey);
      return {
        islandState: session[islandKey]?.state ?? null,
        islandTombstone: Boolean(session[islandKey]) && session[islandKey]?.state === null,
        mirror: session[mirrorKey] ?? null,
        ledger: Array.isArray(local[ledgerKey]) ? local[ledgerKey] : [],
      };
    }, { islandKey: SESSION_ISLAND_KEY, mirrorKey: SESSION_MIRROR_KEY, ledgerKey: ENDED_LEDGER_KEY });
  }

  async function publishState(state) {
    return worker.evaluate(async (next) => await globalThis.__fazerTestPublishCallState(next), state);
  }

  async function markEnded(callIds) {
    return worker.evaluate(async (ids) => {
      await globalThis.__fazerTestMarkCallsEnded(ids);
      return true;
    }, callIds);
  }

  // Simulates the exact production reload path: a Fazer page reload re-mirrors whatever snapshot
  // the page still holds, and a freshly injected orb content script asks the worker for the
  // authoritative state. The worker answer runs the full guard pipeline (ledger, 30s window,
  // identity validation), so the orb render or non-render here is the real product behavior.
  async function reloadOrbPage() {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.bringToFront();
    await page.waitForFunction(() => Boolean(document.querySelector('[data-dots-pay="wallet"]')), undefined, { timeout: 10_000 });
  }

  async function settleNegative(ms = 2_200) {
    await page.waitForTimeout(ms);
    return pillProbe();
  }

  // ---------------------------------------------------------------------------
  // Positive control: a fresh valid ringing mirror snapshot rehydrates onto the orb after reload.
  // Without this control every negative assertion below could pass vacuously.
  // ---------------------------------------------------------------------------
  const controlId = `ctl-live-${Date.now()}`;
  await clearCallStorage();
  await seedSessionMirror(mirrorSnapshot({ callId: controlId }));
  await reloadOrbPage();
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  }, undefined, { timeout: 5_000 });
  const control = await pillProbe();
  const controlWorker = await workerProbe();
  results.control = { callId: controlId, pill: control, worker: { memory: controlWorker.memory } };
  assert(control.visible, "positive control: fresh ringing snapshot did not rehydrate onto the orb", control);
  assert(control.width > 100, "positive control: incoming call pill geometry missing", control);
  assert(
    controlWorker.memory?.callId === controlId && controlWorker.memory?.peerHandle === "@realcaller",
    "positive control: rehydrated worker state lost the real caller handle",
    controlWorker.memory,
  );

  // End the control call through the production terminal pipeline. The orb first holds a
  // short terminal state, then slides out; the collapse assertion runs after that full polish
  // window so this harness checks the real user-visible transition rather than an instant pop.
  await markEnded([controlId]);
  await publishState(null);
  await page.waitForTimeout(600);
  const controlTerminalHold = await pillProbe();
  assert(controlTerminalHold.visible, "positive control: terminal hold disappeared too early", controlTerminalHold);
  await page.waitForTimeout(1_250);
  const controlAfterEnd = await pillProbe();
  results.controlAfterEnd = { terminalHold: controlTerminalHold, collapsed: controlAfterEnd };
  assert(!controlAfterEnd.visible, "positive control: terminal transition did not collapse the pill", controlAfterEnd);

  // ---------------------------------------------------------------------------
  // Guard 1 + 3: end a call, then try to resurrect it after a simulated reload -
  // first with a snapshot backdated 10 minutes, then with an artificially fresh one.
  // Both must fail: the ledger outranks any timestamp, and session mirrors are scrubbed.
  // ---------------------------------------------------------------------------
  const ghostId = `ghost-t1-${Date.now()}`;
  await clearCallStorage();
  await seedSessionMirror(mirrorSnapshot({ callId: ghostId }));
  await reloadOrbPage();
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  }, undefined, { timeout: 5_000 });
  const liveBeforeEnd = await pillProbe();
  assert(liveBeforeEnd.visible, "guard 1 setup: live ring never appeared", liveBeforeEnd);

  // The user ends the call in Fazer: ledger mark plus the terminal null publish, exactly what
  // the web terminal path emits through the sync bridge.
  await markEnded([ghostId]);
  await publishState(null);
  await page.waitForTimeout(600);
  const terminalHold = await pillProbe();
  assert(terminalHold.visible, "guard 1: terminal hold disappeared too early", terminalHold);
  await page.waitForTimeout(1_250);
  const afterEnd = await pillProbe();
  const storageAfterEnd = await readCallStorage();
  results.guard1 = {
    callId: ghostId,
    liveBeforeEnd: { visible: liveBeforeEnd.visible, text: liveBeforeEnd.text },
    terminalHold,
    afterEnd,
    storageAfterEnd,
  };
  assert(!afterEnd.visible, "guard 1: pill survived the terminal transition", afterEnd);
  assert(storageAfterEnd.ledger.includes(ghostId), "guard 1: ended id missing from the durable ledger", storageAfterEnd);
  assert(
    !storageAfterEnd.islandState || storageAfterEnd.islandState.callId !== ghostId,
    "guard 1: island state for the dead call survived scrubbing",
    storageAfterEnd,
  );

  // Simulated reload 10 minutes later: the stale artifact is backdated 10 minutes.
  const tenMinutesMs = 10 * 60_000;
  await resetBroadcastLog();
  await seedSessionMirror(mirrorSnapshot({ callId: ghostId, ageMs: tenMinutesMs }));
  await reloadOrbPage();
  const tenMinProbe = await settleNegative();
  const tenMinWorker = await workerProbe();
  const storageTenMin = await readCallStorage();
  results.guard1.tenMinutesLater = {
    probe: tenMinProbe,
    storage: storageTenMin,
    backdatedMs: tenMinutesMs,
    workerMemory: tenMinWorker.memory,
    broadcastsForGhost: tenMinWorker.broadcasts.filter((entry) => entry.state?.callId === ghostId).length,
  };
  assert(!tenMinProbe.visible, "guard 1: 10-minute-old snapshot resurrected the ghost pill", tenMinProbe);
  assert(tenMinProbe.visibleIncomingPills === 0, "guard 1: incoming call pill appeared 10 minutes later", tenMinProbe);
  assert(tenMinWorker.memory?.callId !== ghostId, "guard 1: dead call re-entered worker memory", tenMinWorker.memory);
  assert(
    tenMinWorker.broadcasts.every((entry) => entry.state?.callId !== ghostId),
    "guard 1: dead call state was broadcast to orb tabs",
    tenMinWorker.broadcasts,
  );

  // Harsher resurrection attempt: same dead id but with artificially fresh timestamps.
  // Only the blocklist can stop this one - and it must.
  await resetBroadcastLog();
  await seedSessionMirror(mirrorSnapshot({ callId: ghostId, ageMs: 0 }));
  await reloadOrbPage();
  const freshDeadProbe = await settleNegative();
  const freshDeadWorker = await workerProbe();
  results.guard1.freshSnapshotOfDeadCall = { probe: freshDeadProbe, workerMemory: freshDeadWorker.memory };
  assert(!freshDeadProbe.visible, "guard 1: fresh snapshot of a dead call resurrected the ghost pill", freshDeadProbe);
  assert(freshDeadWorker.memory?.callId !== ghostId, "guard 1: fresh dead snapshot entered worker memory", freshDeadWorker.memory);

  // Live-publish path: even a direct state publish for the dead id is blocked before broadcast.
  const blockedPublish = await publishState({
    callId: ghostId,
    phase: "incoming",
    peerName: "Real Caller",
    peerHandle: "@realcaller",
    peerAvatar: null,
    startedAtMs: null,
    muted: false,
  });
  await page.waitForTimeout(500);
  const afterBlockedPublish = await pillProbe();
  const storageAfterBlocked = await readCallStorage();
  results.guard1.blockedPublish = { response: blockedPublish, probe: afterBlockedPublish, storage: storageAfterBlocked };
  assert(blockedPublish?.blocked === true, "guard 1: dead-call publish was not blocked", blockedPublish);
  assert(!afterBlockedPublish.visible, "guard 1: blocked publish still reached the orb", afterBlockedPublish);
  assert(
    !storageAfterBlocked.islandState || storageAfterBlocked.islandState.callId !== ghostId,
    "guard 1: blocked publish was persisted",
    storageAfterBlocked,
  );

  // ---------------------------------------------------------------------------
  // Guard 2: ringing rehydration snapshots die at exactly 30s, and the server createdAt
  // owns the window even when updatedAt keeps refreshing across reloads.
  // ---------------------------------------------------------------------------
  const expiredId = `expired-t2-${Date.now()}`;
  await clearCallStorage();
  // updatedAt is deliberately fresh (rewritten "on reload") while createdAt is 31s old:
  // only the server-stamp rule can kill this row.
  const expiredSnapshot = mirrorSnapshot({ callId: expiredId, ageMs: 31_000 });
  expiredSnapshot.updatedAt = Date.now();
  await seedSessionMirror(expiredSnapshot);
  await reloadOrbPage();
  const expiredProbe = await settleNegative();
  results.guard2 = { callId: expiredId, serverStampedExpired: expiredProbe };
  assert(!expiredProbe.visible, "guard 2: 31s-old ring (server stamp) rehydrated", expiredProbe);

  // Same-age snapshot measured only by updatedAt (no server stamp at all).
  const expiredNoStampId = `expired-nostamp-${Date.now()}`;
  await clearCallStorage();
  await seedSessionMirror(mirrorSnapshot({ callId: expiredNoStampId, ageMs: 31_000, withCreatedAt: false }));
  await reloadOrbPage();
  const expiredNoStampProbe = await settleNegative();
  results.guard2.updatedAtOnlyExpired = { callId: expiredNoStampId, probe: expiredNoStampProbe };
  assert(!expiredNoStampProbe.visible, "guard 2: 31s-old ring (updatedAt only) rehydrated", expiredNoStampProbe);

  // Inside-window control: 25s leaves slack for navigation time while still proving the
  // window admits real rings. The exact 30_000/30_001 boundary is pinned by unit tests
  // on both sides (call-rehydration.test.ts and orb-notifications.test.ts).
  const insideId = `inside25-t2-${Date.now()}`;
  await clearCallStorage();
  await seedSessionMirror(mirrorSnapshot({ callId: insideId, ageMs: 25_000 }));
  await reloadOrbPage();
  const insideVisible = await page.waitForFunction(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  }, undefined, { timeout: 5_000 }).then(() => true).catch(() => false);
  results.guard2.insideWindow25s = { callId: insideId, rehydrated: insideVisible };
  assert(insideVisible, "guard 2: 25s snapshot inside the window did not rehydrate");
  await markEnded([insideId]);
  await publishState(null);
  await page.waitForTimeout(400);

  // ---------------------------------------------------------------------------
  // Guard 3: the durable ledger must still block resurrection after a full browser restart,
  // the exact "reload 10 minutes later" scenario. chrome.storage.local survives restarts
  // while chrome.storage.session correctly dies with the browser session, so the ledger
  // is the only artifact that can stop a ghost here - and it must.
  // (Note: chrome.runtime.reload() cannot restart a command-line-loaded unpacked extension
  // in headless Chromium, so the restart is done with a real browser relaunch instead.)
  // ---------------------------------------------------------------------------
  const restartGhostId = `ghost-restart-${Date.now()}`;
  await clearCallStorage();
  await markEnded([restartGhostId]);
  await seedSessionMirror(mirrorSnapshot({ callId: restartGhostId }));
  await page.waitForTimeout(300);
  const preRestartLedger = (await readCallStorage()).ledger;
  assert(preRestartLedger.includes(restartGhostId), "guard 3 setup: ledger write missing before restart", preRestartLedger);

  await context.close();
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: process.env.FAZER_CHROMIUM_HEADFUL !== "1",
    viewport: { width: 1280, height: 800 },
    args: [
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`,
      "--disable-dev-shm-usage",
      "--no-first-run",
    ],
  });
  worker = context.serviceWorkers()[0];
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null);
  assert(worker, "extension service worker did not start after browser relaunch");
  const restartedPage = context.pages()[0] ?? (await context.newPage());
  await restartedPage.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await restartedPage.bringToFront();
  await restartedPage.waitForFunction(() => Boolean(document.querySelector('[data-dots-pay="wallet"]')), undefined, { timeout: 10_000 });
  await installWorkerProbes();

  // From here on the orb page handle is the post-restart one.
  const postRestartLedger = (await readCallStorage()).ledger;
  const restartPublish = await publishState({
    callId: restartGhostId,
    phase: "incoming",
    peerName: "Real Caller",
    peerHandle: "@realcaller",
    peerAvatar: null,
    startedAtMs: null,
    muted: false,
  });
  await restartedPage.waitForTimeout(800);
  const restartProbe = await restartedPage.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    const visible = host instanceof HTMLElement && !host.hidden;
    const box = host instanceof HTMLElement ? host.getBoundingClientRect() : null;
    return { visible, width: box ? Math.round(box.width) : 0 };
  });
  const restartWorkerProbe = await workerProbe();
  results.guard3 = {
    callId: restartGhostId,
    browserRestarted: true,
    ledgerAfterRestart: postRestartLedger,
    ledgerContainsId: postRestartLedger.includes(restartGhostId),
    publishResponse: restartPublish,
    probe: restartProbe,
    workerMemory: restartWorkerProbe.memory,
  };
  assert(postRestartLedger.includes(restartGhostId), "guard 3: durable ledger did not survive the browser restart", postRestartLedger);
  assert(restartPublish?.blocked === true, "guard 3: dead-call publish after browser restart was not blocked", restartPublish);
  assert(!restartProbe.visible, "guard 3: ghost pill resurrected after the browser restart", restartProbe);
  assert(restartWorkerProbe.memory?.callId !== restartGhostId, "guard 3: dead call entered post-restart worker memory", restartWorkerProbe.memory);

  // Positive control after the browser restart: a genuinely live ring still publishes normally,
  // proving the negative above is the durable blocklist at work and not a broken pipeline.
  const restartControlId = `ctl-restart-${Date.now()}`;
  const restartControlPublish = await publishState({
    callId: restartControlId,
    phase: "incoming",
    peerName: "Real Caller",
    peerHandle: "@realcaller",
    peerAvatar: null,
    startedAtMs: null,
    muted: false,
  });
  await restartedPage.waitForFunction(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  }, undefined, { timeout: 5_000 });
  results.guard3.controlPublished = { response: restartControlPublish, visible: true };
  await markEnded([restartControlId]);
  await publishState(null);
  await restartedPage.waitForTimeout(1_850);

  // Swap the live page reference so the remaining guards keep using the post-restart orb tab.
  page = restartedPage;

  // ---------------------------------------------------------------------------
  // Guard 4: an incoming ring without a real peer identity never reaches orb state,
  // while the same call id upgrades normally once the real handle arrives.
  // ---------------------------------------------------------------------------
  const noHandlePublish = await publishState({
    callId: `noidentity-live-${Date.now()}`,
    phase: "incoming",
    peerName: "Fazer user",
    peerHandle: "",
    peerAvatar: null,
    startedAtMs: null,
    muted: false,
  });
  await page.waitForTimeout(700);
  const noHandleLiveProbe = await pillProbe();
  const noHandleStorage = await readCallStorage();
  results.guard4 = {
    livePublishResponse: noHandlePublish,
    liveProbe: noHandleLiveProbe,
    liveStorage: noHandleStorage,
  };
  assert(!noHandleLiveProbe.visible, "guard 4: identity-less incoming publish reached the orb", noHandleLiveProbe);
  assert(
    !noHandleStorage.islandState,
    "guard 4: identity-less incoming publish was persisted as island state",
    noHandleStorage,
  );

  // The mirrored snapshot variant of the same ghost shape across a reload.
  const ghostNoHandleId = `noidentity-${Date.now()}`;
  await clearCallStorage();
  await resetBroadcastLog();
  await seedSessionMirror(mirrorSnapshot({ callId: ghostNoHandleId, handle: "", name: "Fazer user" }));
  await reloadOrbPage();
  const noHandleMirrorProbe = await settleNegative();
  const noHandleMirrorWorker = await workerProbe();
  results.guard4.mirrorProbe = noHandleMirrorProbe;
  results.guard4.mirrorWorkerMemory = noHandleMirrorWorker.memory;
  results.guard4.ghostBroadcastCount = noHandleMirrorWorker.ghostBroadcasts;
  assert(!noHandleMirrorProbe.visible, "guard 4: identity-less mirror snapshot rehydrated", noHandleMirrorProbe);
  assert(noHandleMirrorProbe.visibleIncomingPills === 0, "guard 4: Fazer user incoming pill rendered", noHandleMirrorProbe);
  assert(noHandleMirrorWorker.memory?.callId !== ghostNoHandleId, "guard 4: identity-less mirror entered worker memory", noHandleMirrorWorker.memory);
  assert(noHandleMirrorWorker.ghostBroadcasts === 0, "guard 4: ghost identity state broadcast to orb tabs", noHandleMirrorWorker.broadcasts);

  // Upgrade path: the same call id rewritten with the real handle must publish normally -
  // the identity guard is per-snapshot, never a permanent tombstone keyed by callId.
  await seedSessionMirror(mirrorSnapshot({ callId: ghostNoHandleId, handle: "@realcaller", name: "Real Caller" }));
  await reloadOrbPage();
  const upgradeVisible = await page.waitForFunction(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  }, undefined, { timeout: 5_000 }).then(() => true).catch(() => false);
  const upgradeProbe = await pillProbe();
  const upgradeWorker = await workerProbe();
  results.guard4.upgrade = {
    callId: ghostNoHandleId,
    rehydrated: upgradeVisible,
    probe: upgradeProbe,
    workerMemory: upgradeWorker.memory,
  };
  assert(upgradeVisible, "guard 4: same call id with a real handle failed to upgrade onto the orb");
  assert(
    upgradeWorker.memory?.peerHandle === "@realcaller",
    "guard 4: upgraded pill state lost the real handle",
    upgradeWorker.memory,
  );
  await markEnded([ghostNoHandleId]);
  await publishState(null);

  // Final sweep: no ghost pills anywhere after every terminal hold and slide-out has elapsed.
  await page.waitForTimeout(1_850);
  const finalProbe = await pillProbe();
  const finalWorker = await workerProbe();
  results.final = { probe: finalProbe, workerMemory: finalWorker.memory };
  assert(!finalProbe.visible, "final: orb pill visible after every call ended", finalProbe);
  assert(finalProbe.visibleIncomingPills === 0, "final: a visible incoming-call pill survived", finalProbe);
  assert(!finalWorker.memory, "final: worker memory still holds a call state", finalWorker.memory);

  console.log(JSON.stringify({ ok: true, results }, null, 2));
} finally {
  await context?.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}
