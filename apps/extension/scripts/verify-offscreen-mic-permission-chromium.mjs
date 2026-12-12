#!/usr/bin/env node
/**
 * Real Chromium proof for extension-origin microphone permission branches.
 *
 * Prompt state opens the bundled extension helper in a compact popup, resumes the same call after a
 * grant, and never opens a Fazer website tab or normal helper tab. Denied state opens a normal
 * helper tab with recovery instructions and never starts a peer connection or posts accept.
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
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-mic-permission-artifacts-"));

function fail(message, details) {
  const suffix = details === undefined ? "" : `\n${JSON.stringify(details, null, 2)}`;
  throw new Error(`${message}${suffix}`);
}
function assert(condition, message, details) {
  if (!condition) fail(message, details);
}
function jsonResponse(request, response, status, body) {
  const origin = typeof request.headers.origin === "string" ? request.headers.origin : "*";
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
    vary: "origin",
  });
  response.end(JSON.stringify(body));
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

async function makeScenario(label) {
  const callerId = randomUUID();
  const calleeId = randomUUID();
  const callId = randomUUID();
  const callerKeyVersion = 2;
  const calleeKeyVersion = 3;
  const callerKeys = await exportEcdhKeyPair(callerId, callerKeyVersion);
  const calleeKeys = await exportEcdhKeyPair(calleeId, calleeKeyVersion);
  return {
    label,
    callId,
    callerId,
    calleeId,
    calleeKeys,
    call: {
      id: callId,
      status: "ringing",
      callerId,
      calleeId,
      createdAt: new Date().toISOString(),
      conversationId: randomUUID(),
      callerKeyVersion,
      calleeKeyVersion,
      connectedAt: null,
    },
    peer: {
      id: callerId,
      name: "Dev Example",
      handle: "@dev",
      avatar: "astro-bot",
      publicKeys: { [callerKeyVersion]: callerKeys.publicKeyJwk },
    },
    counts: { active: 0, accept: 0, ice: 0, end: 0, signal: 0 },
  };
}

const scenarios = {
  prompt: await makeScenario("prompt"),
  denied: await makeScenario("denied"),
  close: await makeScenario("close"),
};
let current = scenarios.prompt;

const server = http.createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "OPTIONS") {
      jsonResponse(request, response, 204, {});
      return;
    }
    if (url.pathname === "/api/notifications/latest") {
      jsonResponse(request, response, 200, { items: [], cursor: "0", activeCallId: null, liveCallId: null });
      return;
    }
    if (url.pathname === "/api/chat/calls/active") {
      current.counts.active += 1;
      const live = current.call.status === "ended" ? null : current.call;
      jsonResponse(request, response, 200, { call: live, peer: live ? current.peer : null });
      return;
    }
    if (url.pathname === "/api/chat/calls/ice") {
      current.counts.ice += 1;
      jsonResponse(request, response, 200, { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      return;
    }
    const acceptMatch = /^\/api\/chat\/calls\/([0-9a-f-]{36})\/accept$/.exec(url.pathname);
    if (acceptMatch && request.method === "POST") {
      current.counts.accept += 1;
      if (acceptMatch[1] !== current.callId) {
        jsonResponse(request, response, 404, { error: { code: "NOT_FOUND", message: "Not found" } });
        return;
      }
      current.call.status = "accepted";
      jsonResponse(request, response, 200, { call: { ...current.call } });
      return;
    }
    const endMatch = /^\/api\/chat\/calls\/([0-9a-f-]{36})\/end$/.exec(url.pathname);
    if (endMatch && request.method === "POST") {
      current.counts.end += 1;
      current.call.status = "ended";
      jsonResponse(request, response, 200, { ok: true, call: { ...current.call } });
      return;
    }
    const signalMatch = /^\/api\/chat\/calls\/([0-9a-f-]{36})\/signal$/.exec(url.pathname);
    if (signalMatch && request.method === "POST") {
      current.counts.signal += 1;
      jsonResponse(request, response, 200, { ok: true, signal: { id: current.counts.signal } });
      return;
    }
    const signalsMatch = /^\/api\/chat\/calls\/([0-9a-f-]{36})\/signals$/.exec(url.pathname);
    if (signalsMatch) {
      jsonResponse(request, response, 200, { signals: [] });
      return;
    }
    jsonResponse(request, response, 404, { error: { code: "NOT_FOUND", message: "Not found" } });
  })().catch((error) => {
    jsonResponse(request, response, 500, { error: { code: "HARNESS_ERROR", message: error instanceof Error ? error.message : String(error) } });
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object", "local permission API harness did not bind a port");
const webOrigin = `http://127.0.0.1:${address.port}`;
const build = spawnSync(process.execPath, ["build.mjs", "--origin", webOrigin], { cwd: extensionDir, encoding: "utf8" });
assert(build.status === 0, "extension build for the permission harness failed", { stdout: build.stdout, stderr: build.stderr });

async function launchHarness() {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-permission-chromium-"));
  const context = await chromium.launchPersistentContext(userDataDir, {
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
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null);
  assert(worker, "extension service worker did not start");
  await worker.evaluate(() => {
    const calls = [];
    const wrap = (object, objectName, method) => {
      const original = object?.[method];
      if (typeof original !== "function") return;
      object[method] = (...args) => {
        const record = { api: `${objectName}.${method}`, args, result: null };
        calls.push(record);
        const result = original.apply(object, args);
        if (result && typeof result.then === "function") {
          void result.then((created) => {
            record.result = created && typeof created === "object"
              ? {
                  id: created.id ?? null,
                  type: created.type ?? null,
                  width: created.width ?? null,
                  height: created.height ?? null,
                  left: created.left ?? null,
                  top: created.top ?? null,
                  focused: created.focused ?? null,
                  active: created.active ?? null,
                  windowId: created.windowId ?? null,
                }
              : null;
          }).catch(() => {});
        }
        return result;
      };
    };
    wrap(chrome.tabs, "chrome.tabs", "create");
    wrap(chrome.windows, "chrome.windows", "create");
    globalThis.__micSurfaceApiCalls = calls;
  });
  const workerUrl = new URL(worker.url());
  const extensionOrigin = `${workerUrl.protocol}//${workerUrl.host}`;
  const examplePage = context.pages()[0] ?? (await context.newPage());
  await examplePage.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await examplePage.bringToFront();
  await examplePage.waitForFunction(() => Boolean(document.querySelector('[data-dots-pay="wallet"]')), undefined, { timeout: 10_000 });
  return { context, userDataDir, worker, extensionOrigin, examplePage };
}

async function setExtensionPermission(context, extensionOrigin, setting) {
  const setupPage = await context.newPage();
  await setupPage.goto(`${extensionOrigin}/permission-probe.html`, { waitUntil: "domcontentloaded" });
  const cdp = await context.newCDPSession(setupPage);
  await cdp.send("Browser.setPermission", { permission: { name: "microphone" }, setting, origin: extensionOrigin });
  const state = await setupPage.evaluate(async () => (await navigator.permissions.query({ name: "microphone" })).state);
  assert(state === setting, "CDP did not install the requested extension microphone state", { setting, state });
  return { setupPage, cdp, state };
}

async function surfaceApiCalls(worker) {
  return worker.evaluate(() => globalThis.__micSurfaceApiCalls ?? []);
}

function helperSurfaceCalls(calls, extensionOrigin) {
  return {
    popupCreates: calls.filter((call) => call.api === "chrome.windows.create" && String(call.args?.[0]?.url ?? "").startsWith(`${extensionOrigin}/mic-permission.html`)),
    tabCreates: calls.filter((call) => call.api === "chrome.tabs.create" && String(call.args?.[0]?.url ?? "").startsWith(`${extensionOrigin}/mic-permission.html`)),
  };
}

async function waitForHelperPage(context, extensionOrigin) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 5_000) {
    const page = context.pages().find((candidate) => candidate.url().startsWith(`${extensionOrigin}/mic-permission.html`));
    if (page) return page;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  return null;
}

const HELPER_MEDIA_PROBE_KEY = "fazer.micPermissionMediaProbe.v1";

async function hangHelperGetUserMedia(context) {
  await context.addInitScript(() => {
    if (!window.location.pathname.endsWith("/mic-permission.html")) return;
    navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
  });
}

async function clickOrbAccept(worker, examplePage, scenario) {
  const item = {
    id: `incoming-call:${scenario.callId}`,
    type: "system",
    category: "call",
    title: "Incoming call",
    body: "Incoming call from @dev",
    summary: "Incoming call from @dev",
    handle: "@dev",
    avatar: "astro-bot",
    callId: scenario.callId,
    createdAt: new Date().toISOString(),
    url: `/chat?callId=${scenario.callId}&callAction=accept&answerCall=${scenario.callId}`,
    route: `/chat?callId=${scenario.callId}&callAction=accept&answerCall=${scenario.callId}`,
  };
  const delivery = await worker.evaluate(async (orbItem) => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs.find((candidate) => candidate.id !== undefined);
    if (!tab?.id) return { displayed: false, reason: "active tab not found" };
    try {
      const response = await chrome.tabs.sendMessage(tab.id, { type: "fazer/orb-notify", items: [orbItem] });
      return { displayed: Boolean(response?.displayed), response, tabId: tab.id };
    } catch (error) {
      return { displayed: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }, item);
  assert(delivery.displayed === true, "incoming ring was not displayed", delivery);
  await examplePage.waitForFunction(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    if (!(host instanceof HTMLElement) || host.hidden) return false;
    const rect = host.getBoundingClientRect();
    return rect.width > 120 && rect.height > 30;
  }, undefined, { timeout: 5_000 });
  await examplePage.waitForTimeout(350);
  const rect = await examplePage.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    if (!(host instanceof HTMLElement)) return null;
    const box = host.getBoundingClientRect();
    return { right: box.right, top: box.top, height: box.height };
  });
  assert(rect, "ring disappeared before click");
  await examplePage.mouse.click(rect.right - 24, rect.top + rect.height / 2);
  return delivery;
}

async function installMirroredKey(worker, scenario) {
  await worker.evaluate(async ({ keyRecord }) => {
    await chrome.storage.local.set({
      "fazer.call.e2eeKey.v1": keyRecord,
      sync: { signedIn: true, theme: "light", updatedAt: Date.now() },
    });
  }, { keyRecord: scenario.calleeKeys });
}

async function runPromptScenario() {
  current = scenarios.prompt;
  const harness = await launchHarness();
  const { context, userDataDir, worker, extensionOrigin, examplePage } = harness;
  try {
    const permission = await setExtensionPermission(context, extensionOrigin, "prompt");
    await installMirroredKey(worker, current);
    await examplePage.bringToFront();
    const countsBeforeGrant = { ...current.counts };
    const helperPagePromise = context.waitForEvent("page", { timeout: 5_000 }).catch(() => null);
    await clickOrbAccept(worker, examplePage, current);

    const helperPage = await helperPagePromise;
    assert(helperPage, "prompt state did not open the extension microphone helper popup");
    await helperPage.waitForFunction((prefix) => window.location.href.startsWith(prefix), `${extensionOrigin}/mic-permission.html`, { timeout: 5_000 }).catch(() => undefined);
    assert(helperPage.url().startsWith(`${extensionOrigin}/mic-permission.html`), "helper was not extension-origin", { url: helperPage.url() });
    assert(helperPage.url().includes(`callId=${current.callId}`), "helper did not carry the pending call id", { url: helperPage.url() });
    await helperPage.waitForLoadState("domcontentloaded").catch(() => undefined);
    const surfaceCalls = helperSurfaceCalls(await surfaceApiCalls(worker), extensionOrigin);
    assert(surfaceCalls.popupCreates.length === 1, "prompt branch did not create exactly one compact popup", surfaceCalls);
    assert(surfaceCalls.tabCreates.length === 0, "prompt branch incorrectly opened a normal helper tab", surfaceCalls);
    const popupCreate = surfaceCalls.popupCreates[0]?.args?.[0] ?? {};
    const popupWindow = surfaceCalls.popupCreates[0]?.result ?? null;
    assert(popupCreate.type === "popup", "prompt helper window was not type popup", popupCreate);
    assert(popupCreate.width === 420 && popupCreate.height === 280, "prompt helper popup was not 420x280", popupCreate);
    assert(popupCreate.focused === true, "prompt helper popup was not focused", popupCreate);
    assert(Number.isFinite(popupCreate.left) && Number.isFinite(popupCreate.top), "prompt helper popup was not positioned explicitly", popupCreate);
    assert(popupWindow?.type === "popup", "created Chromium window was not actually a popup", { popupWindow, popupCreate });
    assert(popupWindow?.width === 420 && popupWindow?.height === 280, "created Chromium popup was not actually 420x280", { popupWindow, popupCreate });
    const promptCopy = await helperPage.evaluate(() => ({
      title: document.getElementById("title")?.textContent,
      copy: document.getElementById("copy")?.textContent,
      button: document.getElementById("continue-button")?.textContent,
      active: document.visibilityState,
    })).catch(() => null);

    // Chromium's fake media UI accepts the helper's own getUserMedia request. Do not flip the
    // permission externally here: the real path under test is the helper acquiring then immediately
    // stopping a track before it asks the worker to resume the pending call.
    if (!helperPage.isClosed()) await helperPage.waitForEvent("close", { timeout: 5_000 }).catch(() => undefined);

    const started = await worker.evaluate(async (expectedCallId) => {
      const startedAt = Date.now();
      while (Date.now() - startedAt < 8_000) {
        const debug = await globalThis.__fazerTestOffscreenDebug?.();
        const owner = await globalThis.__fazerTestOffscreenOwner?.();
        if (debug?.active === true && debug?.hasPeerConnection === true && owner === expectedCallId) return { ready: true, debug, owner };
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return { ready: false, debug: await globalThis.__fazerTestOffscreenDebug?.(), owner: await globalThis.__fazerTestOffscreenOwner?.() };
    }, current.callId);
    const terminalReason = await worker.evaluate(() => globalThis.__fazerTestOffscreenTerminalReason?.() ?? null);
    const startFailure = await worker.evaluate(() => globalThis.__fazerTestOffscreenStartFailure?.() ?? null);
    assert(started.ready === true, "grant in the permission helper did not resume the same call in offscreen", {
      started,
      counts: current.counts,
      terminalReason,
      startFailure,
    });
    const acceptAttempts = await worker.evaluate((id) => globalThis.__fazerTestAcceptAttempts?.(id), current.callId);
    const acceptAttemptLog = await worker.evaluate(() => globalThis.__fazerTestAcceptAttemptLog?.() ?? []);
    assert(current.counts.accept === 1 && acceptAttempts === 2, "permission flow did not skip the prompt accept and then resume exactly once", {
      counts: current.counts,
      countsBeforeGrant,
      acceptAttempts,
      acceptAttemptLog,
      started,
    });
    assert(started.debug.steps?.includes("mic_granted"), "permission-resumed call did not capture extension-origin microphone", started.debug);
    const helperMediaProbe = await permission.setupPage.evaluate((probeKey) => {
      try {
        return JSON.parse(window.localStorage.getItem(probeKey) ?? "null");
      } catch {
        return null;
      }
    }, HELPER_MEDIA_PROBE_KEY);
    assert(helperMediaProbe?.acquires === 1, "prompt helper did not call getUserMedia exactly once before closing", helperMediaProbe);
    assert(helperMediaProbe?.tracks > 0, "prompt helper captured no microphone tracks", helperMediaProbe);
    assert(helperMediaProbe?.stopped === helperMediaProbe?.tracks, "prompt helper did not stop every acquired track immediately", helperMediaProbe);
    await permission.setupPage.close().catch(() => undefined);
    const helperStillOpen = context.pages().some((page) => page.url().startsWith(`${extensionOrigin}/mic-permission.html`));
    assert(helperStillOpen === false, "permission helper did not close after the grant", { pages: context.pages().map((page) => page.url()) });
    const exampleActive = await examplePage.evaluate(() => document.visibilityState === "visible").catch(() => false);
    assert(exampleActive, "example.com did not become visible again after the helper closed");
    await worker.evaluate((id) => globalThis.__fazerTestOffscreenControl?.(id, "END"), current.callId);
    await examplePage.waitForTimeout(700);
    return {
      promptState: permission.state,
      promptCopy,
      popupCreate,
      popupWindow,
      popupCreates: surfaceCalls.popupCreates.length,
      normalHelperTabCreates: surfaceCalls.tabCreates.length,
      helperClicked: false,
      helperClosed: !helperStillOpen,
      exampleVisibleAfterClose: exampleActive,
      owner: started.owner,
      acceptCount: current.counts.accept,
      acceptAttempts,
      acceptAttemptLog,
      helperMediaProbe,
      steps: started.debug.steps,
      screenshot: path.join(artifactDir, "mic-prompt.png"),
    };
  } finally {
    await context.close().catch(() => undefined);
    await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function runCloseScenario() {
  current = scenarios.close;
  const harness = await launchHarness();
  const { context, userDataDir, worker, extensionOrigin, examplePage } = harness;
  try {
    const permission = await setExtensionPermission(context, extensionOrigin, "prompt");
    await installMirroredKey(worker, current);
    // Keep the native permission request pending so closing the window exercises abandonment,
    // not the successful auto-grant path used by the prompt scenario above.
    await hangHelperGetUserMedia(context);
    await examplePage.bringToFront();
    await clickOrbAccept(worker, examplePage, current);

    const helperPage = await waitForHelperPage(context, extensionOrigin);
    assert(helperPage, "close scenario did not open the prompt helper popup");
    await helperPage.waitForLoadState("domcontentloaded").catch(() => undefined);
    const surfaceCalls = helperSurfaceCalls(await surfaceApiCalls(worker), extensionOrigin);
    assert(surfaceCalls.popupCreates.length === 1, "close scenario did not use the compact popup", surfaceCalls);
    const connectingState = await worker.evaluate(() => globalThis.__fazerTestActiveCallState?.() ?? null);
    assert(connectingState?.callId === current.callId && connectingState?.phase === "connecting", "close scenario did not begin from optimistic connecting state", connectingState);

    await helperPage.close().catch(() => undefined);
    const restored = await worker.evaluate(async (expectedCallId) => {
      const startedAt = Date.now();
      while (Date.now() - startedAt < 4_000) {
        const state = globalThis.__fazerTestActiveCallState?.() ?? null;
        const stored = await chrome.storage.session.get("fazer.pendingMicAccept.v1");
        const pending = stored["fazer.pendingMicAccept.v1"] ?? null;
        if (state?.callId === expectedCallId && state?.phase === "incoming" && !pending) {
          return { ready: true, state, pending };
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const state = globalThis.__fazerTestActiveCallState?.() ?? null;
      const stored = await chrome.storage.session.get("fazer.pendingMicAccept.v1");
      return { ready: false, state, pending: stored["fazer.pendingMicAccept.v1"] ?? null };
    }, current.callId);
    assert(restored.ready === true, "closing the prompt helper before grant did not restore the incoming ring and clear pending state", restored);
    assert(
      typeof connectingState.ringStartedAtMs === "number" && restored.state?.ringStartedAtMs === connectingState.ringStartedAtMs,
      "closing the prompt helper restarted the original ring timestamp",
      { connectingState, restoredState: restored.state },
    );
    const owner = await worker.evaluate(() => globalThis.__fazerTestOffscreenOwner?.() ?? null);
    const debug = await worker.evaluate(() => globalThis.__fazerTestOffscreenDebug?.());
    assert(current.counts.accept === 0, "closing the helper before grant incorrectly posted accept", current.counts);
    assert(!owner, "closing the helper before grant incorrectly reserved offscreen ownership", { owner });
    assert(debug?.hasPeerConnection !== true, "closing the helper before grant incorrectly constructed a peer connection", debug);
    const exampleVisible = await examplePage.evaluate(() => document.visibilityState === "visible").catch(() => false);
    assert(exampleVisible, "example.com did not regain visibility after the prompt helper closed");
    const ringVisible = await examplePage.evaluate(() => {
      const host = document.querySelector('[data-dots-pay="notify"]');
      return host instanceof HTMLElement && !host.hidden;
    });
    assert(ringVisible, "closing the prompt helper before grant did not show the restored incoming ring");
    await permission.setupPage.close().catch(() => undefined);
    return {
      promptState: permission.state,
      popupCreates: surfaceCalls.popupCreates.length,
      normalHelperTabCreates: surfaceCalls.tabCreates.length,
      connectingPhase: connectingState.phase,
      restoredPhase: restored.state?.phase ?? null,
      ringStartedAtMs: connectingState.ringStartedAtMs ?? null,
      restoredRingStartedAtMs: restored.state?.ringStartedAtMs ?? null,
      pendingCleared: restored.pending === null,
      acceptCount: current.counts.accept,
      owner: owner ?? null,
      exampleVisibleAfterClose: exampleVisible,
    };
  } finally {
    await context.close().catch(() => undefined);
    await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function runDeniedScenario() {
  current = scenarios.denied;
  const harness = await launchHarness();
  const { context, userDataDir, worker, extensionOrigin, examplePage } = harness;
  try {
    const permission = await setExtensionPermission(context, extensionOrigin, "denied");
    await installMirroredKey(worker, current);
    // The worker cannot inspect visible-page microphone permission silently: Chromium reports
    // offscreen permission state unreliably. A prior denial is therefore represented by the same
    // durable hint the helper writes when a real user denies access.
    await worker.evaluate(async () => {
      await chrome.storage.local.set({ "fazer.extensionMicPermission.v1": "denied" });
    });
    await examplePage.bringToFront();
    await clickOrbAccept(worker, examplePage, current);

    const helperPage = await waitForHelperPage(context, extensionOrigin);
    assert(helperPage, "denied state did not open the extension microphone helper tab");
    const deniedSurfaceCalls = helperSurfaceCalls(await surfaceApiCalls(worker), extensionOrigin);
    assert(deniedSurfaceCalls.tabCreates.length === 1, "denied branch did not create exactly one normal helper tab", deniedSurfaceCalls);
    assert(deniedSurfaceCalls.popupCreates.length === 0, "denied branch incorrectly opened a compact popup", deniedSurfaceCalls);
    await helperPage.waitForLoadState("domcontentloaded").catch(() => undefined);
    await helperPage.waitForTimeout(250);
    const deniedCopy = await helperPage.evaluate(() => ({
      title: document.getElementById("title")?.textContent,
      copy: document.getElementById("copy")?.textContent,
      button: document.getElementById("continue-button")?.textContent,
      deniedStepsHidden: document.getElementById("denied-steps")?.hasAttribute("hidden") ?? null,
      visible: document.visibilityState,
    }));
    assert(deniedCopy.title === "Microphone is off", "denied branch did not render blocked microphone copy", deniedCopy);
    assert(deniedCopy.deniedStepsHidden === false, "denied branch did not render recovery instructions", deniedCopy);
    await examplePage.screenshot({ path: path.join(artifactDir, "mic-denied.png") }).catch(() => undefined);

    await worker.evaluate(async () => {
      const startedAt = Date.now();
      while (Date.now() - startedAt < 1_500) await new Promise((resolve) => setTimeout(resolve, 100));
    });
    const debug = await worker.evaluate(() => globalThis.__fazerTestOffscreenDebug?.());
    const owner = await worker.evaluate(() => globalThis.__fazerTestOffscreenOwner?.());
    assert(current.counts.accept === 0, "denied microphone state incorrectly posted call accept", current.counts);
    assert(!owner, "denied microphone state incorrectly reserved offscreen ownership", { owner });
    assert(debug?.hasPeerConnection !== true, "denied microphone state incorrectly constructed a peer connection", debug);
    assert(context.pages().some((page) => page.url().startsWith(`${extensionOrigin}/mic-permission.html`)), "denied helper closed instead of remaining available for recovery");
    await permission.setupPage.close().catch(() => undefined);
    return {
      deniedState: permission.state,
      deniedCopy,
      normalHelperTabCreates: deniedSurfaceCalls.tabCreates.length,
      popupCreates: deniedSurfaceCalls.popupCreates.length,
      acceptCount: current.counts.accept,
      owner: owner ?? null,
      helperRemainedOpen: true,
      screenshot: path.join(artifactDir, "mic-denied.png"),
    };
  } finally {
    await context.close().catch(() => undefined);
    await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

try {
  const prompt = await runPromptScenario();
  const close = await runCloseScenario();
  const denied = await runDeniedScenario();
  console.log(JSON.stringify({
    ok: true,
    browser: "real Chromium",
    headless: process.env.FAZER_CHROMIUM_HEADFUL !== "1",
    webOrigin,
    prompt,
    close,
    denied,
  }, null, 2));
} finally {
  await new Promise((resolve) => server.close(resolve));
}
