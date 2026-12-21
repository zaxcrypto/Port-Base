#!/usr/bin/env node
/**
 * Real Chromium proof for incoming-call Orb synchronization in the three production blind spots:
 * a backgrounded Fazer tab, zero Fazer tabs, and extension storage rebuild after visiting Fazer.
 * The local harness is deliberately production-shaped: extension fetches use credentials:include,
 * notifications carry no call item, and the direct active-call poller must do the zero-tab ring.
 */
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID, webcrypto } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(scriptDir, "..");
const distDir = path.join(extensionDir, "dist");
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-orb-incoming-sync-"));

function assert(condition, message, details) {
  if (!condition) throw new Error(`${message}${details === undefined ? "" : `\n${JSON.stringify(details, null, 2)}`}`);
}
function json(response, status, body) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

const calleeId = randomUUID();
const callerId = randomUUID();
const keyPair = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const privateKeyJwk = await webcrypto.subtle.exportKey("jwk", keyPair.privateKey);
const publicKeyJwk = await webcrypto.subtle.exportKey("jwk", keyPair.publicKey);
const keyRecord = {
  userId: calleeId,
  keyVersion: 3,
  privateKeyJwk,
  publicKeyJwk,
  fingerprint: createHash("sha256").update(JSON.stringify(publicKeyJwk)).digest("hex"),
  syncedAt: Date.now(),
};

let active = null;
let activationAt = 0;
const apiCounts = { active: 0, notifications: 0 };
const cookies = [];
function makeCall(id) {
  return {
    id,
    status: "ringing",
    callerId,
    calleeId,
    createdAt: new Date().toISOString(),
    conversationId: randomUUID(),
    callerKeyVersion: 2,
    calleeKeyVersion: 3,
    connectedAt: null,
  };
}
const peer = {
  id: callerId,
  name: "Dev Example",
  handle: "@dev",
  avatar: "astro-bot",
  isOnline: true,
  activeKeyVersion: 2,
  publicKeys: {},
};

const harnessScript = `
  localStorage.setItem("fazer:active_user_id", ${JSON.stringify(calleeId)});
  const record = ${JSON.stringify(keyRecord)};
  const req = indexedDB.open("fazer-e2ee-keystore", 2);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains("keys")) db.createObjectStore("keys", { keyPath: "storageKey" });
    if (!db.objectStoreNames.contains("pending_outbox")) db.createObjectStore("pending_outbox", { keyPath: "clientId" });
  };
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction("keys", "readwrite");
    const row = { userId: record.userId, keyVersion: record.keyVersion, privateKeyJwk: record.privateKeyJwk, publicKeyJwk: record.publicKeyJwk, fingerprint: record.fingerprint };
    tx.objectStore("keys").put({ storageKey: record.userId + ":v" + record.keyVersion, ...row });
    tx.objectStore("keys").put({ storageKey: record.userId + ":latest", ...row });
  };
  let published = null;
  async function mirrorActiveCall() {
    try {
      const res = await fetch("/api/chat/calls/active", { cache: "no-store" });
      const body = await res.json();
      const call = body.call;
      const peer = body.peer;
      if (!call || !peer || call.status !== "ringing" || peer.id !== call.callerId) return;
      if (published === call.id) return;
      published = call.id;
      window.dispatchEvent(new CustomEvent("fazer:call-state", {
        detail: {
          callId: call.id,
          phase: "incoming",
          peerName: peer.name,
          peerHandle: peer.handle,
          peerAvatar: peer.avatar,
          startedAtMs: null,
          ringStartedAtMs: Date.parse(call.createdAt),
          muted: false,
        },
      }));
    } catch {}
  }
  setInterval(mirrorActiveCall, 250);
  document.addEventListener("visibilitychange", mirrorActiveCall);
  mirrorActiveCall();
`;

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname === "/api/notifications/latest") {
    apiCounts.notifications += 1;
    // Deliberately no incoming-call item: scenario 2 proves active-call polling alone.
    json(response, 200, { items: [], cursor: "0", activeCallId: null, liveCallId: null });
    return;
  }
  if (url.pathname === "/api/chat/calls/active") {
    apiCounts.active += 1;
    cookies.push(String(request.headers.cookie ?? ""));
    json(response, 200, active ? { call: active, peer } : { call: null, peer: null });
    return;
  }
  if (url.pathname === "/" || url.pathname === "/chat") {
    response.writeHead(200, {
      "content-type": "text/html",
      "set-cookie": "fazer_harness_session=extension-credentials; Path=/; HttpOnly; SameSite=Lax",
    });
    response.end(`<!doctype html><title>Fazer harness</title><script>${harnessScript}</script><main>Fazer harness</main>`);
    return;
  }
  json(response, 404, { error: { code: "NOT_FOUND", message: "Not found" } });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object", "harness did not bind");
const webOrigin = `http://127.0.0.1:${address.port}`;

const build = spawnSync(process.execPath, ["build.mjs", "--origin", webOrigin], { cwd: extensionDir, encoding: "utf8" });
assert(build.status === 0, "extension harness build failed", { stdout: build.stdout, stderr: build.stderr });

const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-orb-incoming-sync-profile-"));
let context;
const report = { browser: "real Chromium", headless: process.env.FAZER_CHROMIUM_HEADFUL !== "1", webOrigin };
try {
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: report.headless,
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

  const example = context.pages()[0] ?? (await context.newPage());
  await example.route("https://x.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<main>Local fixture</main>" }));
  await example.goto("https://x.com/home", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await example.waitForFunction(() => Boolean(document.querySelector('[data-dots-pay="wallet"]')), undefined, { timeout: 10_000 });

  await worker.evaluate(() => {
    globalThis.__broadcastLog = [];
    const originalSendMessage = chrome.tabs.sendMessage.bind(chrome.tabs);
    chrome.tabs.sendMessage = (tabId, message, ...rest) => {
      if (message?.type === "fazer/call-state") globalThis.__broadcastLog.push({ tabId, state: message.state ?? null, at: Date.now() });
      return originalSendMessage(tabId, message, ...rest);
    };
  });

  // Caller details belong inside the closed shadow root. Inspect the local fixture via DevTools.
  const devtools = await context.newCDPSession(example);
  async function probeOrb() {
    const { nodes } = await devtools.send("DOM.getFlattenedDocument", { depth: -1, pierce: true });
    const pill = nodes.find((node) => node.attributes?.includes("data-call-peer"));
    if (!pill) return null;
    const attr = (name) => pill.attributes[pill.attributes.indexOf(name) + 1];
    const box = await devtools.send("DOM.getBoxModel", { nodeId: pill.nodeId }).catch(() => null);
    return { phase: attr("data-phase"), peer: attr("data-call-peer"), actions: attr("data-call-actions"),
      visible: Boolean(box?.model.height), width: box?.model.width ?? 0 };
  }
  await devtools.send("DOM.enable");
  async function waitRing(callId, timeoutMs) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      const probe = await probeOrb();
      if (probe?.phase === "incoming" && probe.visible && probe.width > 100) {
        return { ...probe, elapsedMs: Date.now() - startedAt, wallElapsedMs: Date.now() - activationAt };
      }
      await new Promise((resolve) => setTimeout(resolve, 75));
    }
    assert(false, "Missing incoming ring", { callId, probe: await probeOrb(), memory: await memoryState() });
  }
  async function broadcastsFor(callId) {
    return worker.evaluate((id) => (globalThis.__broadcastLog ?? []).filter((entry) => entry.state?.callId === id), callId);
  }
  async function resetBroadcasts() {
    await worker.evaluate(() => { globalThis.__broadcastLog = []; });
  }
  async function memoryState() {
    return worker.evaluate(() => globalThis.__fazerTestActiveCallState?.() ?? null);
  }
  async function waitMemoryNull() {
    const started = Date.now();
    while (Date.now() - started < 6_000) {
      if (!(await memoryState())) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert(false, "worker call state did not clear", { memory: await memoryState() });
  }
  async function storageSnapshot() {
    return worker.evaluate(async () => {
      const local = await chrome.storage.local.get(["sync", "fazer.call.e2eeKey.v1"]);
      if (local["fazer.call.e2eeKey.v1"]) throw new Error("Call key persisted outside session storage");
      const session = await chrome.storage.session.get("fazer.call.e2eeKey.v1");
      const key = session["fazer.call.e2eeKey.v1"];
      return { sync: local.sync ?? null, key: key ? { userId: key.userId, fingerprint: key.fingerprint } : null };
    });
  }
  async function waitStorageSync(timeoutMs = 3_000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const stored = await storageSnapshot();
      if (stored.sync?.signedIn === true && stored.key?.userId === calleeId && stored.key?.fingerprint === keyRecord.fingerprint) {
        return { ok: true, elapsedMs: Date.now() - started, stored };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { ok: false, elapsedMs: Date.now() - started, stored: await storageSnapshot() };
  }

  // Seed the first-party session/key mirror, then keep this Fazer harness open as a background tab.
  const fazer = await context.newPage();
  await fazer.goto(`${webOrigin}/`, { waitUntil: "domcontentloaded", timeout: 10_000 });
  const seeded = await waitStorageSync();
  assert(seeded.ok, "initial Fazer visit did not establish sync and the unlocked key mirror", seeded);
  await example.bringToFront();
  assert(fazer.isClosed() === false, "background Fazer harness unexpectedly closed");

  // Scenario 1: Fazer is open but backgrounded. The harness mirrors the production CallProvider's
  // canonical fazer:call-state event; the worker must broadcast exactly once and polling must dedupe.
  const call1 = makeCall(randomUUID());
  await resetBroadcasts();
  activationAt = Date.now();
  active = call1;
  const ring1 = await waitRing(call1.id, 5_000);
  const broadcasts1 = await broadcastsFor(call1.id);
  assert(ring1.visible && ring1.width > 100, "background-tab incoming call pill did not expand", ring1);
  assert(ring1.peer === "@dev", "background-tab ring lost the real caller handle", ring1);
  assert(ring1.actions === "accept,decline", "background-tab ring lacks Accept and Decline controls", ring1);
  assert(ring1.wallElapsedMs < 5_000, "background-tab ring exceeded its bounded latency", ring1);
  assert(broadcasts1.length === 1, "background-tab ring broadcast was missing or duplicated", { ring1, broadcasts1 });
  report.backgroundTab = { callId: call1.id, ring: ring1, broadcasts: broadcasts1.length };

  // Scenario 2: close every Fazer tab and wait for the owner-close cleanup, then start a fresh
  // ring. Notifications intentionally contain no call row, so only background active polling can ring.
  active = null;
  await fazer.close();
  for (const page of context.pages()) {
    if (page.url().startsWith(webOrigin)) await page.close();
  }
  await example.bringToFront();
  await waitMemoryNull();
  assert(context.pages().every((page) => !page.url().startsWith(webOrigin)), "a Fazer tab survived scenario setup");
  await resetBroadcasts();
  const activeBefore = apiCounts.active;
  const call2 = makeCall(randomUUID());
  activationAt = Date.now();
  active = call2;
  // Simulate the push wake. The production worker deliberately has no idle polling timer.
  await worker.evaluate(() => globalThis.__fazerTestActiveCallPoll());
  const ring2 = await waitRing(call2.id, 7_000);
  const broadcasts2 = await broadcastsFor(call2.id);
  assert(ring2.visible && ring2.width > 100, "zero-tab incoming call pill did not expand", ring2);
  assert(ring2.peer === "@dev", "zero-tab ring lost the real caller handle", ring2);
  assert(ring2.actions === "accept,decline", "zero-tab ring lacks Accept and Decline controls", ring2);
  assert(ring2.wallElapsedMs < 7_000, "zero-tab ring exceeded its bounded latency", ring2);
  assert(broadcasts2.length === 1, "zero-tab ring broadcast was missing or duplicated", { ring2, broadcasts2 });
  assert(apiCounts.active > activeBefore, "active-call route was not polled during the zero-tab scenario", { activeBefore, after: apiCounts.active });
  assert(cookies.some((cookie) => cookie.includes("fazer_harness_session=extension-credentials")), "active polling did not include the session cookie");
  report.zeroFazerTabs = { callId: call2.id, ring: ring2, broadcasts: broadcasts2.length, activePolls: apiCounts.active - activeBefore, cookieIncluded: true };

  // Scenario 3: wipe extension storage, visit Fazer, and prove forced load/visibility/unlock
  // resync restores the signed-in hint and account-bound unlocked key without weakening lock wipe.
  active = null;
  await waitMemoryNull();
  await worker.evaluate(async () => { await chrome.storage.local.clear(); await chrome.storage.session.remove("fazer.call.e2eeKey.v1"); });
  const cleared = await storageSnapshot();
  assert(!cleared.sync && !cleared.key, "storage clear did not remove sync/key state", cleared);
  const resyncPage = await context.newPage();
  await resyncPage.goto(`${webOrigin}/`, { waitUntil: "domcontentloaded", timeout: 10_000 });
  const loadResync = await waitStorageSync();
  assert(loadResync.ok, "fresh Fazer visit after storage clear did not restore sync/key state", loadResync);

  await worker.evaluate(async () => { await chrome.storage.local.clear(); await chrome.storage.session.remove("fazer.call.e2eeKey.v1"); });
  await example.bringToFront();
  await resyncPage.bringToFront();
  let visibilityResync = await waitStorageSync(1_200);
  let visibilityEvent = "browser-focus";
  if (!visibilityResync.ok) {
    // Headless Chromium can keep every target visibly focused even after target activation. In
    // that mode no visibilitychange/focus transition exists, so dispatch the same document event
    // the browser fires on real tab activation; the extension-side listener and storage write are real.
    visibilityEvent = "document-visibilitychange";
    await resyncPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    visibilityResync = await waitStorageSync();
  }
  assert(visibilityResync.ok, "visibility restoration did not force sync/key resync", visibilityResync);

  await worker.evaluate(async () => { await chrome.storage.local.clear(); await chrome.storage.session.remove("fazer.call.e2eeKey.v1"); });
  await resyncPage.evaluate(() => {
    const hint = { locked: false, lastActiveAt: Date.now(), updatedAt: Date.now() };
    localStorage.setItem("fazer:app_lock_state", JSON.stringify(hint));
    window.dispatchEvent(new CustomEvent("fazer:app-lock-state", { detail: JSON.stringify(hint) }));
  });
  const unlockResync = await waitStorageSync();
  assert(unlockResync.ok, "App Lock unlock did not force sync/key resync", unlockResync);
  report.storageReloadResync = {
    loadMs: loadResync.elapsedMs,
    visibilityMs: visibilityResync.elapsedMs,
    visibilityEvent,
    unlockMs: unlockResync.elapsedMs,
    keyFingerprint: unlockResync.stored.key.fingerprint,
    signedIn: unlockResync.stored.sync.signedIn,
  };
  report.apiCounts = apiCounts;
  report.artifact = artifactDir;
  console.log(JSON.stringify({ ok: true, ...report }, null, 2));
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
  await new Promise((resolve) => server.close(resolve));
}
