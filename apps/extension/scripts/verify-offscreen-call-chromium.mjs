#!/usr/bin/env node
/**
 * Real Chromium proof for the universal extension-owned callee path.
 *
 * The script starts a local authenticated-call API harness, rebuilds the extension against that
 * origin, places https://x.com in the foreground with zero Fazer tabs open, clicks the orb
 * Accept button, and verifies that microphone capture, signaling transport, ownership, mute relay,
 * and terminal cleanup all happen in the extension offscreen document without changing tabs.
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
const subtle = webcrypto.subtle;

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(scriptDir, "..");
const distDir = path.join(extensionDir, "dist");
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-offscreen-artifacts-"));

function fail(message, details) {
  const suffix = details === undefined ? "" : `\n${JSON.stringify(details, null, 2)}`;
  throw new Error(`${message}${suffix}`);
}

function assert(condition, message, details) {
  if (!condition) fail(message, details);
}

function jsonResponse(_request, response, status, body) {
  // Deliberately production-shaped: no CORS allow headers. The extension must rely on its
  // generated host_permissions for service-worker/offscreen API access, not on server CORS.
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function buildKeyPairTag(userA, verA, userB, verB) {
  const pair = [
    { id: userA, ver: verA },
    { id: userB, ver: verB },
  ].sort((a, b) => a.id.localeCompare(b.id));
  return `${pair[0].id}:v${pair[0].ver}|${pair[1].id}:v${pair[1].ver}`;
}

async function exportEcdhKeyPair(userId, keyVersion) {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const privateKeyJwk = await subtle.exportKey("jwk", pair.privateKey);
  const publicKeyJwk = await subtle.exportKey("jwk", pair.publicKey);
  return {
    userId,
    keyVersion,
    privateKeyJwk,
    publicKeyJwk,
    fingerprint: createHash("sha256").update(JSON.stringify(publicKeyJwk)).digest("hex"),
    syncedAt: Date.now(),
  };
}

async function deriveConversationKey(myPrivateKeyJwk, peerPublicKeyJwk, conversationId, keyPairTag) {
  const [privateKey, publicKey] = await Promise.all([
    subtle.importKey("jwk", myPrivateKeyJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
    subtle.importKey("jwk", peerPublicKeyJwk, { name: "ECDH", namedCurve: "P-256" }, false, []),
  ]);
  const sharedBits = await subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const hkdfKey = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode(`fazer-chat-v1:${conversationId}`),
      info: new TextEncoder().encode(keyPairTag),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function base64Bytes(value) {
  return new Uint8Array(Buffer.from(value, "base64"));
}

async function decryptSignal(key, row, fromUserId) {
  const aad = new TextEncoder().encode(`fazer-call-v1:${row.callId}:${row.kind}:${fromUserId}`);
  const plaintext = await subtle.decrypt(
    { name: "AES-GCM", iv: base64Bytes(row.iv), additionalData: aad },
    key,
    base64Bytes(row.ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}

function toBase64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

async function encryptSignal(key, payload, rowCallId, kind, fromUserId) {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(`fazer-call-v1:${rowCallId}:${kind}:${fromUserId}`);
  const encrypted = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    key,
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  return { ciphertext: toBase64(new Uint8Array(encrypted)), iv: toBase64(iv) };
}

const callerId = randomUUID();
const calleeId = randomUUID();
const callId = randomUUID();
const conversationId = randomUUID();
const callerKeyVersion = 2;
const calleeKeyVersion = 3;
const callerKeys = await exportEcdhKeyPair(callerId, callerKeyVersion);
const calleeKeys = await exportEcdhKeyPair(calleeId, calleeKeyVersion);
const keyPairTag = buildKeyPairTag(callerId, callerKeyVersion, calleeId, calleeKeyVersion);
const conversationKey = await deriveConversationKey(
  calleeKeys.privateKeyJwk,
  callerKeys.publicKeyJwk,
  conversationId,
  keyPairTag,
);

const createdAt = new Date().toISOString();
const call = {
  id: callId,
  status: "ringing",
  callerId,
  calleeId,
  createdAt,
  conversationId,
  callerKeyVersion,
  calleeKeyVersion,
  connectedAt: null,
};
const peer = {
  id: callerId,
  name: "Dev Example",
  handle: "@dev",
  avatar: "astro-bot",
  publicKeys: { [callerKeyVersion]: callerKeys.publicKeyJwk },
};

const apiCounts = {
  active: 0,
  accept: 0,
  ice: 0,
  signal: 0,
  signals: 0,
  connected: 0,
  end: 0,
  notifications: 0,
};
/** Wall-clock API arrivals on the same machine as Chromium, used only for latency measurement. */
const apiEvents = [];
function markApiEvent(name) {
  apiEvents.push({ name, atMs: Date.now() });
}
const rawSignalRows = [];
const decryptedSignals = [];
const decryptJobs = [];
const callerSignalRows = [];
const calleePlaintextSignals = [];
const observedRequestCookies = [];
let signalId = 0;
let ended = false;

async function queueCallerSignal(payload) {
  const kind = payload.type;
  const encrypted = await encryptSignal(conversationKey, payload, callId, kind, callerId);
  callerSignalRows.push({
    id: ++signalId,
    callId,
    fromUserId: callerId,
    kind,
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
  });
}

const server = http.createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "OPTIONS") {
      jsonResponse(request, response, 204, {});
      return;
    }
    if (url.pathname === "/api/notifications/latest") {
      apiCounts.notifications += 1;
      jsonResponse(request, response, 200, { items: [], cursor: "0", activeCallId: null, liveCallId: null });
      return;
    }
    if (url.pathname === "/api/chat/calls/active") {
      apiCounts.active += 1;
      observedRequestCookies.push(String(request.headers.cookie ?? ""));
      jsonResponse(request, response, 200, ended ? { call: null, peer: null } : { call, peer });
      return;
    }
    if (url.pathname === "/api/chat/calls/ice") {
      apiCounts.ice += 1;
      markApiEvent("ice");
      jsonResponse(request, response, 200, { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      return;
    }
    if (url.pathname === `/api/chat/calls/${callId}/accept` && request.method === "POST") {
      apiCounts.accept += 1;
      markApiEvent("accept");
      call.status = "accepted";
      jsonResponse(request, response, 200, { call: { ...call } });
      return;
    }
    if (url.pathname === `/api/chat/calls/${callId}/connected` && request.method === "POST") {
      apiCounts.connected += 1;
      markApiEvent("connected");
      call.connectedAt = call.connectedAt ?? new Date().toISOString();
      jsonResponse(request, response, 200, { connectedAt: call.connectedAt });
      return;
    }
    if (url.pathname === `/api/chat/calls/${callId}/end` && request.method === "POST") {
      apiCounts.end += 1;
      ended = true;
      call.status = "ended";
      jsonResponse(request, response, 200, { ok: true, call: { ...call } });
      return;
    }
    if (url.pathname === `/api/chat/calls/${callId}/signal` && request.method === "POST") {
      apiCounts.signal += 1;
      markApiEvent("signal");
      const body = await readBody(request);
      const row = { id: ++signalId, callId, fromUserId: calleeId, ...body };
      rawSignalRows.push({ kind: row.kind, keys: Object.keys(body).sort(), ciphertextLength: String(row.ciphertext ?? "").length, ivLength: String(row.iv ?? "").length });
      decryptJobs.push(
        decryptSignal(conversationKey, row, calleeId).then((plaintext) => {
          calleePlaintextSignals.push(plaintext);
          decryptedSignals.push({ kind: row.kind, plaintextType: plaintext.type, hasSdp: typeof plaintext.sdp === "string", candidateCount: Array.isArray(plaintext.candidates) ? plaintext.candidates.length : plaintext.candidate ? 1 : 0 });
        }),
      );
      jsonResponse(request, response, 200, { ok: true, signal: { id: row.id } });
      return;
    }
    if (url.pathname === `/api/chat/calls/${callId}/signals`) {
      apiCounts.signals += 1;
      const after = Number(url.searchParams.get("after") ?? "0");
      const signals = callerSignalRows
        .filter((row) => row.id > after)
        .sort((a, b) => a.id - b.id);
      jsonResponse(request, response, 200, { signals });
      return;
    }
    if (url.pathname === "/key-seed") {
      response.writeHead(200, {
        "content-type": "text/html",
        "set-cookie": "fazer_harness_session=extension-credentials; Path=/; HttpOnly; SameSite=Lax",
      });
      response.end(`<!doctype html><title>Fazer key seed</title><script>
        localStorage.setItem("fazer:active_user_id", ${JSON.stringify(calleeId)});
        const record = ${JSON.stringify(calleeKeys)};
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
      </script><main>Fazer key seed</main>`);
      return;
    }
    if (url.pathname === "/" || url.pathname === "/chat") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><title>Fazer harness</title><main>Fazer harness</main>");
      return;
    }
    jsonResponse(request, response, 404, { error: { code: "NOT_FOUND", message: "Not found" } });
  })().catch((error) => {
    jsonResponse(request, response, 500, { error: { code: "HARNESS_ERROR", message: error instanceof Error ? error.message : String(error) } });
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object", "local call API harness did not bind a port");
const webOrigin = `http://127.0.0.1:${address.port}`;

const build = spawnSync(process.execPath, ["build.mjs", "--origin", webOrigin], {
  cwd: extensionDir,
  encoding: "utf8",
});
assert(build.status === 0, "extension build for the local Chromium harness failed", {
  stdout: build.stdout,
  stderr: build.stderr,
});

const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-offscreen-chromium-"));
let context;
try {
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: process.env.FAZER_CHROMIUM_HEADFUL !== "1",
    viewport: { width: 1280, height: 800 },
    args: [
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`,
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--disable-dev-shm-usage",
      "--no-first-run",
    ],
  });

  let worker = context.serviceWorkers()[0];
  if (!worker) {
    worker = await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null);
  }
  assert(worker, "extension service worker did not start in real Chromium");
  const workerUrl = new URL(worker.url());
  const extensionOrigin = `${workerUrl.protocol}//${workerUrl.host}`;

  const examplePage = context.pages()[0] ?? (await context.newPage());
  await examplePage.route("https://x.com/**", route => route.fulfill({ contentType: "text/html", body: "<main>Fixture</main>" }));
  await examplePage.goto("https://x.com/home", { waitUntil: "domcontentloaded", timeout: 30_000 });

  // Exercise the production first-party mirror rather than injecting the private key directly:
  // a temporary Fazer-origin tab writes the unlocked IndexedDB key, fazer-sync copies it into
  // account-bound extension storage, and the tab is closed before the zero-Fazer-tab call begins.
  const keySeedPage = await context.newPage();
  await keySeedPage.goto(`${webOrigin}/key-seed`, { waitUntil: "domcontentloaded", timeout: 10_000 });
  const keyMirror = await worker.evaluate(async (expected) => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 6_000) {
      const stored = await chrome.storage.session.get("fazer.call.e2eeKey.v1");
      const key = stored["fazer.call.e2eeKey.v1"];
      if (key?.userId === expected.userId && key?.keyVersion === expected.keyVersion && key?.fingerprint === expected.fingerprint) {
        return { mirrored: true, userId: key.userId, keyVersion: key.keyVersion, fingerprint: key.fingerprint };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const stored = await chrome.storage.session.get("fazer.call.e2eeKey.v1");
    const key = stored["fazer.call.e2eeKey.v1"];
    return {
      mirrored: false,
      shape: key ? { userId: key.userId ?? null, keyVersion: key.keyVersion ?? null, fingerprint: key.fingerprint ?? null } : null,
    };
  }, { userId: calleeId, keyVersion: calleeKeyVersion, fingerprint: calleeKeys.fingerprint });
  assert(keyMirror.mirrored === true, "fazer-sync did not mirror the unlocked IndexedDB key into extension storage", keyMirror);
  await keySeedPage.close();
  for (const page of context.pages()) if (page !== examplePage && page.url().startsWith(webOrigin)) await page.close();
  await examplePage.bringToFront();

  // Grant extension-origin microphone access through the real helper once before the measured
  // flow. That helper is also what writes the durable extension grant hint the worker uses on later
  // accepts; the helper closes itself, and this setup all happens before API instrumentation begins.
  const permissionSetupPage = await context.newPage();
  await permissionSetupPage.goto(`${extensionOrigin}/mic-permission.html`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
  const extensionPermissionSetup = await worker.evaluate(async () => {
    const key = "fazer.extensionMicPermission.v1";
    const startedAt = Date.now();
    while (Date.now() - startedAt < 5_000) {
      const stored = await chrome.storage.local.get(key);
      if (stored[key] === "granted") return { state: "granted" };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const stored = await chrome.storage.local.get(key);
    return { state: stored[key] ?? null };
  });
  if (!permissionSetupPage.isClosed()) await permissionSetupPage.close().catch(() => undefined);
  await examplePage.bringToFront();
  const permissionStateAtExtensionOrigin = extensionPermissionSetup.state;
  assert(permissionStateAtExtensionOrigin === "granted", "the real helper did not publish its extension microphone grant", {
    extensionOrigin,
    extensionPermissionSetup,
  });

  await worker.evaluate(async (syncValue) => {
    await chrome.storage.local.set({ sync: syncValue });
  }, { signedIn: true, theme: "light", updatedAt: Date.now() });

  await examplePage.waitForFunction(
    () => Boolean(document.querySelector('[data-dots-pay="wallet"]')),
    undefined,
    { timeout: 10_000 },
  );

  const item = {
    id: `incoming-call:${callId}`,
    type: "system",
    category: "call",
    title: "Incoming call",
    body: "Incoming call from @dev",
    summary: "Incoming call from @dev",
    handle: "@dev",
    avatar: "astro-bot",
    callId,
    createdAt: new Date().toISOString(),
    url: `/chat?callId=${callId}&callAction=accept&answerCall=${callId}`,
    route: `/chat?callId=${callId}&callAction=accept&answerCall=${callId}`,
  };

  await worker.evaluate(() => globalThis.__fazerTestActiveCallPoll());
  const delivery = await worker.evaluate(async (orbItem) => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs.find((candidate) => candidate.id !== undefined);
    if (!tab?.id) return { displayed: false, reason: "active tab not found", tabs };
    try {
      const response = await chrome.tabs.sendMessage(tab.id, { type: "fazer/orb-notify", items: [orbItem] });
      return { displayed: Boolean(response?.displayed), response, tabId: tab.id };
    } catch (error) {
      return { displayed: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }, item);
  assert(delivery.displayed === true, "incoming-call orb notification was not displayed on x.com", delivery);

  await examplePage.waitForFunction(
    () => {
      const host = document.querySelector('[data-dots-pay="notify"]');
      if (!(host instanceof HTMLElement) || host.hidden) return false;
      const rect = host.getBoundingClientRect();
      return rect.width > 120 && rect.height > 30;
    },
    undefined,
    { timeout: 5_000 },
  );
  await examplePage.waitForTimeout(1200);
  const rect = await examplePage.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    if (!(host instanceof HTMLElement)) return null;
    const box = host.getBoundingClientRect();
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
  });
  assert(rect, "orb notification host disappeared before Accept click");

  const instrumented = await worker.evaluate(() => {
    try {
      const calls = [];
      const wrap = (object, objectName, method) => {
        const original = object?.[method];
        if (typeof original !== "function") return;
        object[method] = (...args) => {
          calls.push({ api: `${objectName}.${method}`, args });
          return original.apply(object, args);
        };
      };
      wrap(chrome.tabs, "chrome.tabs", "update");
      wrap(chrome.tabs, "chrome.tabs", "create");
      wrap(chrome.tabs, "chrome.tabs", "highlight");
      wrap(chrome.windows, "chrome.windows", "update");
      wrap(chrome.windows, "chrome.windows", "create");
      wrap(chrome.offscreen, "chrome.offscreen", "createDocument");
      wrap(chrome.offscreen, "chrome.offscreen", "closeDocument");
      globalThis.__fazerOffscreenVerifyApiCalls = calls;
      return true;
    } catch {
      return false;
    }
  });
  assert(instrumented, "could not instrument Chrome extension APIs in the worker");

  const cdp = await context.newCDPSession(examplePage);
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const findAccept = node => node.attributes?.includes("Accept call") ? node : [...(node.children || []), ...(node.shadowRoots || [])].map(findAccept).find(Boolean);
  const button = findAccept(root);
  assert(button, "No Accept call control");
  const { model: { border } } = await cdp.send("DOM.getBoxModel", { nodeId: button.nodeId });
  const click = { x: (border[0] + border[4]) / 2, y: (border[1] + border[5]) / 2 };
  await examplePage.screenshot({ path: path.join(artifactDir, "offscreen-accept-before.png") }).catch(() => undefined);
  const acceptClickAtMs = Date.now();
  await examplePage.mouse.move(click.x, click.y);
  await examplePage.waitForTimeout(200);
  await examplePage.mouse.click(click.x, click.y, { delay: 90 });

  const started = await worker.evaluate(async (expectedCallId) => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 8_000) {
      const debug = await globalThis.__fazerTestOffscreenDebug?.();
      const owner = await globalThis.__fazerTestOffscreenOwner?.();
      const state = await globalThis.__fazerTestActiveCallState?.();
      if (debug?.active === true && debug?.hasPeerConnection === true && owner === expectedCallId) {
        return { ready: true, debug, owner, state };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const debug = await globalThis.__fazerTestOffscreenDebug?.();
    const owner = await globalThis.__fazerTestOffscreenOwner?.();
    const state = await globalThis.__fazerTestActiveCallState?.();
    return { ready: false, debug, owner, state };
  }, callId);
  assert(started.ready === true, "offscreen call did not reach an owned PeerConnection state", {
    started,
    apiCounts,
    rawSignalRows,
  });
  await examplePage.screenshot({ path: path.join(artifactDir, "offscreen-accept-after.png") }).catch(() => undefined);

  const activeTabs = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({ active: true });
    return tabs.map((tab) => ({ id: tab.id, windowId: tab.windowId, url: tab.url ?? null }));
  });
  const exampleVisible = await examplePage.evaluate(() => ({
    url: window.location.href,
    visibilityState: document.visibilityState,
    hasFocus: document.hasFocus(),
  }));
  const fazerTabs = context.pages().filter((page) => page.url().startsWith(webOrigin)).map((page) => page.url());
  const permissionTabs = context.pages().filter((page) => page.url().includes("mic-permission.html")).map((page) => page.url());

  assert(activeTabs.some((tab) => tab.id === delivery.tabId), "active tab id changed away from x.com", {
    activeTabs,
    exampleVisible,
  });
  assert(exampleVisible.url === "https://x.com/home" && exampleVisible.visibilityState === "visible", "x.com did not remain the visible foreground tab", {
    activeTabs,
    exampleVisible,
  });
  assert(fazerTabs.length === 0, "a Fazer website tab was opened during universal extension accept", { fazerTabs });
  assert(permissionTabs.length === 0, "the permission helper opened even though extension microphone access was granted", { permissionTabs });

  const beforeMute = started.debug;
  assert(beforeMute.media?.localAudioTracks?.length === 1, "offscreen engine did not capture exactly one local audio track", beforeMute);
  assert(beforeMute.media.localAudioTracks[0].readyState === "live", "offscreen local audio track was not live", beforeMute);
  assert(beforeMute.hasPeerConnection === true, "offscreen PeerConnection was not constructed", beforeMute);

  // Complete a real browser WebRTC handshake against a caller harness. The harness page is also
  // extension-origin so even the test caller never borrows x.com's microphone permission.
  const callerPage = await context.newPage();
  await callerPage.goto(`${extensionOrigin}/permission-probe.html`, { waitUntil: "domcontentloaded" });
  const callerOffer = await callerPage.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      video: false,
    });
    const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: "max-bundle" });
    for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
    const control = pc.createDataChannel("ctl", { negotiated: true, id: 0 });
    const harness = {
      pc,
      stream,
      control,
      candidates: [],
      pendingIce: [],
      states: [],
      controlMessages: [],
    };
    pc.onicecandidate = (event) => {
      if (event.candidate) harness.candidates.push(event.candidate.toJSON());
    };
    pc.onconnectionstatechange = () => harness.states.push(pc.connectionState);
    pc.oniceconnectionstatechange = () => harness.states.push(`ice:${pc.iceConnectionState}`);
    control.onmessage = (event) => harness.controlMessages.push(String(event.data));
    window.__fazerCallerHarness = harness;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    return { sdp: pc.localDescription?.sdp ?? offer.sdp ?? null };
  });
  assert(typeof callerOffer.sdp === "string" && callerOffer.sdp.includes("m=audio"), "caller harness did not create an audio offer");
  const callerOfferQueuedAtMs = Date.now();
  await queueCallerSignal({ type: "offer", sdp: callerOffer.sdp });

  async function pumpCallerHarness() {
    while (calleePlaintextSignals.length > 0) {
      const signal = calleePlaintextSignals.shift();
      if (!signal) continue;
      await callerPage.evaluate(async (incoming) => {
        const harness = window.__fazerCallerHarness;
        if (!harness) return { ok: false };
        if ((incoming.type === "answer" || incoming.type === "offer") && typeof incoming.sdp === "string") {
          await harness.pc.setRemoteDescription({ type: incoming.type, sdp: incoming.sdp });
          for (const candidate of harness.pendingIce.splice(0)) await harness.pc.addIceCandidate(candidate).catch(() => undefined);
        }
        if (incoming.type === "ice") {
          const candidates = Array.isArray(incoming.candidates) ? incoming.candidates : incoming.candidate ? [incoming.candidate] : [];
          for (const candidate of candidates) {
            if (harness.pc.remoteDescription) await harness.pc.addIceCandidate(candidate).catch(() => undefined);
            else harness.pendingIce.push(candidate);
          }
        }
        return { ok: true };
      }, signal);
    }
    const candidates = await callerPage.evaluate(() => {
      const harness = window.__fazerCallerHarness;
      return harness ? harness.candidates.splice(0) : [];
    });
    if (candidates.length > 0) {
      await queueCallerSignal({ type: "ice", candidates });
    }
  }

  const connected = await (async () => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 12_000) {
      await pumpCallerHarness();
      const debug = await worker.evaluate(() => globalThis.__fazerTestOffscreenDebug?.());
      const state = await worker.evaluate(() => globalThis.__fazerTestActiveCallState?.());
      const caller = await callerPage.evaluate(() => {
        const harness = window.__fazerCallerHarness;
        return harness
          ? {
              connectionState: harness.pc.connectionState,
              iceConnectionState: harness.pc.iceConnectionState,
              signalingState: harness.pc.signalingState,
              states: [...harness.states],
            }
          : null;
      });
      if (
        debug?.media?.connectionState === "connected" &&
        state?.phase === "active" &&
        typeof state?.startedAtMs === "number" &&
        caller?.connectionState === "connected"
      ) {
        return { ready: true, debug, state, caller };
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return { ready: false };
  })();
  assert(connected.ready === true, "offscreen callee and caller harness did not complete a real WebRTC handshake", {
    connected,
    apiCounts,
    decryptedSignals,
  });
  assert(apiCounts.connected === 1, "connected PeerConnection did not post the existing connected route exactly once", apiCounts);
  assert(connected.debug.remoteAudio?.attached === true, "offscreen remote audio element did not receive the caller stream", connected.debug);
  const beforeStable = apiCounts.signals;
  await examplePage.waitForTimeout(6_000);
  const stableReads = apiCounts.signals - beforeStable;
  assert(stableReads >= 1 && stableReads <= 2, "connected audio must use sparse fallback reads", { stableReads });
  console.log("Stable signal reads in six seconds", stableReads);

  await worker.evaluate((id) => globalThis.__fazerTestOffscreenControl?.(id, "TOGGLE_MUTE"), callId);
  const muted = await worker.evaluate(async (expectedCallId) => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 3_000) {
      const debug = await globalThis.__fazerTestOffscreenDebug?.();
      const state = await globalThis.__fazerTestActiveCallState?.();
      if (debug?.muted === true && state?.callId === expectedCallId && state?.muted === true) return { ready: true, debug, state };
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    return { ready: false, debug: await globalThis.__fazerTestOffscreenDebug?.(), state: await globalThis.__fazerTestActiveCallState?.() };
  }, callId);
  assert(muted.ready === true, "mute control did not relay from background to offscreen media and back to orb state", muted);
  assert(muted.debug.media?.localAudioTracks?.[0]?.enabled === false, "mute did not disable the offscreen audio track", muted.debug);

  await worker.evaluate((id) => globalThis.__fazerTestOffscreenControl?.(id, "END"), callId);
  const endedState = await worker.evaluate(async () => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 5_000) {
      const debug = await globalThis.__fazerTestOffscreenDebug?.();
      const owner = await globalThis.__fazerTestOffscreenOwner?.();
      const state = await globalThis.__fazerTestActiveCallState?.();
      if (debug?.documentOpen === false && !owner && !state) return { ready: true, debug, owner, state };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return {
      ready: false,
      debug: await globalThis.__fazerTestOffscreenDebug?.(),
      owner: await globalThis.__fazerTestOffscreenOwner?.(),
      state: await globalThis.__fazerTestActiveCallState?.(),
    };
  });
  assert(endedState.ready === true, "terminal hangup did not clear ownership, orb state, and the offscreen document", endedState);

  await Promise.allSettled(decryptJobs);
  const apiCalls = await worker.evaluate(() => globalThis.__fazerOffscreenVerifyApiCalls ?? []);
  const createCount = apiCalls.filter((call) => call.api === "chrome.offscreen.createDocument").length;
  const closeCount = apiCalls.filter((call) => call.api === "chrome.offscreen.closeDocument").length;
  assert(createCount === 1, "exactly one offscreen document was not created for the call", { apiCalls });
  assert(closeCount >= 1, "the offscreen document was not closed after terminal cleanup", { apiCalls });
  assert(
    !apiCalls.some((call) => ["chrome.windows.update", "chrome.windows.create", "chrome.tabs.update", "chrome.tabs.create", "chrome.tabs.highlight"].includes(call.api)),
    "universal offscreen accept invoked a tab or window focus API",
    { apiCalls },
  );
  assert(apiCounts.ice >= 1, "offscreen engine never fetched the existing ICE configuration route", apiCounts);
  assert(
    observedRequestCookies.some((cookie) => cookie.includes("fazer_harness_session=extension-credentials")),
    "offscreen API fetch did not include the web origin session cookie with credentials:include",
    { observedRequestCookies },
  );
  assert(apiCounts.accept === 1, "offscreen engine did not POST the callee accept exactly once", apiCounts);
  assert(apiCounts.end >= 1, "offscreen terminal cleanup did not POST the end route", apiCounts);
  assert(decryptedSignals.some((signal) => signal.plaintextType === "renegotiate"), "offscreen callee never sent its encrypted renegotiate request", {
    rawSignalRows,
    decryptedSignals,
  });
  assert(
    rawSignalRows.every((row) => row.keys.join(",") === "ciphertext,iv,kind" && row.ciphertextLength > 0 && row.ivLength > 0),
    "a signaling POST did not use the exact encrypted ciphertext/iv envelope",
    { rawSignalRows, decryptedSignals },
  );

  const firstApiEvent = (name) => apiEvents.find((event) => event.name === name)?.atMs ?? null;
  const latencyMs = {
    clickToIce: firstApiEvent("ice") === null ? null : firstApiEvent("ice") - acceptClickAtMs,
    clickToServerAccept: firstApiEvent("accept") === null ? null : firstApiEvent("accept") - acceptClickAtMs,
    clickToFirstEncryptedSignal: firstApiEvent("signal") === null ? null : firstApiEvent("signal") - acceptClickAtMs,
    clickToServerConnectedStamp: firstApiEvent("connected") === null ? null : firstApiEvent("connected") - acceptClickAtMs,
    callerOfferToServerConnectedStamp: firstApiEvent("connected") === null ? null : firstApiEvent("connected") - callerOfferQueuedAtMs,
  };

  console.log(JSON.stringify({
    ok: true,
    browser: "real Chromium",
    headless: process.env.FAZER_CHROMIUM_HEADFUL !== "1",
    webOrigin,
    extensionOrigin,
    callId,
    zeroFazerTabs: fazerTabs.length === 0,
    activeTabRemained: exampleVisible.url,
    exampleVisible,
    extensionMicrophonePermission: permissionStateAtExtensionOrigin,
    keyMirror: {
      mirroredThroughFazerSync: keyMirror.mirrored === true,
      userId: keyMirror.userId ?? null,
      keyVersion: keyMirror.keyVersion ?? null,
      fingerprint: keyMirror.fingerprint ?? null,
    },
    permissionTabsOpened: permissionTabs.length,
    offscreen: {
      createCount,
      closeCount,
      beforeMute,
      muted: muted.debug,
      ended: endedState.debug,
    },
    ownership: {
      ownerDuringCall: started.owner,
      ownerAfterEnd: endedState.owner,
    },
    orbState: {
      duringCall: started.state,
      muted: muted.state,
      afterEnd: endedState.state,
    },
    apiCounts,
    latencyMs,
    sessionCookieIncluded: observedRequestCookies.some((cookie) => cookie.includes("fazer_harness_session=extension-credentials")),
    handshakeProof: {
      callerConnectionState: connected.caller?.connectionState ?? null,
      callerIceConnectionState: connected.caller?.iceConnectionState ?? null,
      callerStates: connected.caller?.states ?? [],
      offscreenConnectionState: connected.debug?.media?.connectionState ?? null,
      offscreenIceConnectionState: connected.debug?.media?.iceConnectionState ?? null,
      remoteAudioAttached: connected.debug?.remoteAudio?.attached === true,
      remoteAudioPaused: connected.debug?.remoteAudio?.paused ?? null,
      remoteAudioReadyState: connected.debug?.remoteAudio?.readyState ?? null,
    },
    encryptedSignals: {
      rawSignalRows,
      decryptedSignals,
    },
    chromeApiCalls: apiCalls,
    artifact: path.join(artifactDir, "offscreen-accept-after.png"),
  }, null, 2));
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
  await new Promise((resolve) => server.close(resolve));
}
