#!/usr/bin/env node
/**
 * Real Chromium verification for stale notification replay, orb call clearing/handle preservation,
 * and microphone helper surface selection. Uses the production unpacked extension in dist/.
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
const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-stale-call-mic-"));

function assert(condition, message, details) {
  if (!condition) {
    throw new Error(`${message}${details === undefined ? "" : `\n${JSON.stringify(details, null, 2)}`}`);
  }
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
      "--use-fake-device-for-media-stream",
      "--no-first-run",
    ],
  });

  let worker = context.serviceWorkers()[0];
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null);
  assert(worker, "extension service worker did not start");

  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(document.querySelector('[data-dots-pay="wallet"]')), undefined, { timeout: 10_000 });
  await page.evaluate(() => {
    window.__orbRevealCount = 0;
    const host = document.querySelector('[data-dots-pay="notify"]');
    if (!host) return;
    if (host instanceof HTMLElement) host.hidden = true;
    const count = () => {
      if (host instanceof HTMLElement && !host.hidden) window.__orbRevealCount += 1;
    };
    new MutationObserver(count).observe(host, { attributes: true, attributeFilter: ["hidden"] });
    let wasVisible = host instanceof HTMLElement && !host.hidden;
    setInterval(() => {
      const visible = host instanceof HTMLElement && !host.hidden;
      if (visible && !wasVisible) window.__orbRevealCount += 1;
      wasVisible = visible;
    }, 10);
    count();
  });

  await worker.evaluate(() => {
    globalThis.__notificationQueue = [];
    const originalFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/notifications/latest")) {
        const next = globalThis.__notificationQueue.shift() ?? globalThis.__notificationDefault ?? { items: [], cursor: "empty", activeCallId: null, liveCallId: null };
        return Promise.resolve(new Response(JSON.stringify(next), {
          status: 200,
          headers: { ETag: `W/"${next.cursor || "empty"}"` },
        }));
      }
      return originalFetch(input, init);
    };
  });

  const now = Date.now();
  const makeItem = (id, ageMs, overrides = {}) => ({
    id,
    type: "payment",
    category: "payment",
    title: "USDC Received",
    body: `Received 10.00 USDC for ${id}`,
    summary: `Received 10.00 USDC for ${id}`,
    createdAt: new Date(now - ageMs).toISOString(),
    url: "/activity",
    ...overrides,
  });

  async function setNotifyState(state) {
    return worker.evaluate(async (nextState) => {
      await chrome.storage.local.set({ orbNotifyState: nextState });
      return true;
    }, state);
  }
  async function queueResponse(response) {
    return worker.evaluate(async (next) => {
      globalThis.__notificationQueue.push(next);
      return true;
    }, response);
  }
  async function poll() {
    return worker.evaluate(async () => await globalThis.__fazerTestOrbPoll({ force: true }));
  }
  async function readNotifyState() {
    return worker.evaluate(async () => (await chrome.storage.local.get("orbNotifyState")).orbNotifyState);
  }

  await setNotifyState({ cursor: null, etag: null, seenIds: [], lastPollAt: 0, authBackoffUntil: 0, baselineHydrated: false });
  const baselineItem = makeItem("baseline-old", 120_000);
  await queueResponse({ items: [baselineItem], cursor: "baseline", activeCallId: null });
  const baselineOutcome = await poll();
  const baselineState = await readNotifyState();
  const baselineVisible = await page.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  });
  assert(baselineOutcome.delivered === 0, "initial hydration delivered a live alert", { baselineOutcome });
  assert(!baselineVisible, "initial hydration revealed the orb pill", { baselineVisible });
  assert(baselineState?.baselineHydrated === true, "baseline hydration flag was not persisted", baselineState);
  assert(
    baselineState?.seenIds?.includes(`${baselineItem.id}:${baselineItem.createdAt}`),
    "baseline occurrence was not silently ledgered",
    baselineState,
  );

  const freshId = "fresh-live-once";
  const freshItem = makeItem(freshId, 5_000);
  await queueResponse({
    items: [
      makeItem("stale-delta", 91_000),
      freshItem,
    ],
    cursor: "delta",
    activeCallId: null,
  });
  const deltaOutcome = await poll();
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  }, undefined, { timeout: 3_000 });
  const freshVisible = await page.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  });
  assert(deltaOutcome.delivered === 1, "fresh unseen delta did not display exactly one item", { deltaOutcome });
  assert(freshVisible, "fresh delta did not reveal the orb pill", { freshVisible });

  // Let the transient 5s payment pill finish so any later visibility can only be a replay.
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && host.hidden;
  }, undefined, { timeout: 7_000 });
  await queueResponse({ items: [freshItem], cursor: "delta-repeat", activeCallId: null });
  const replayOutcome = await poll();
  await page.waitForTimeout(350);
  const replayVisible = await page.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  });
  assert(replayOutcome.delivered === 0, "seen id replay was delivered", { replayOutcome });
  assert(!replayVisible, "seen id replay revealed the pill again", { replayVisible });

  await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(document.querySelector('[data-dots-pay="wallet"]')), undefined, { timeout: 10_000 });
  await page.evaluate(() => {
    window.__orbRevealCount = 0;
    const host = document.querySelector('[data-dots-pay="notify"]');
    if (!host) return;
    let wasVisible = host instanceof HTMLElement && !host.hidden;
    setInterval(() => {
      const visible = host instanceof HTMLElement && !host.hidden;
      if (visible && !wasVisible) window.__orbRevealCount += 1;
      wasVisible = visible;
    }, 10);
  });
  await queueResponse({ items: [freshItem], cursor: "delta-repeat-after-reload", activeCallId: null });
  const postReloadOutcome = await poll();
  await page.waitForTimeout(350);
  const postReloadVisible = await page.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  });
  assert(postReloadOutcome.delivered === 0, "seen id replayed after page reload", { postReloadOutcome });
  assert(!postReloadVisible, "pill appeared again after page reload", { postReloadVisible });

  // Real caller handle proof: a rendered incoming-call notification is accepted by its green control,
  // and the worker's persisted optimistic state preserves the exact handle. Keep the permission
  // pending in this section so the ring remains in connecting state while the server-truth polling
  // semantics below are exercised; the dedicated permission harness proves the grant completion.
  const workerUrl = new URL(worker.url());
  const extensionOrigin = `${workerUrl.protocol}//${workerUrl.host}`;
  const earlyPermissionPage = await context.newPage();
  await earlyPermissionPage.goto(`${extensionOrigin}/permission-probe.html`, { waitUntil: "domcontentloaded" });
  const earlyPermissionCdp = await context.newCDPSession(earlyPermissionPage);
  await earlyPermissionCdp.send("Browser.setPermission", {
    permission: { name: "microphone" },
    setting: "prompt",
    origin: extensionOrigin,
  });
  const earlyPermissionState = await earlyPermissionPage.evaluate(async () => (await navigator.permissions.query({ name: "microphone" })).state);
  assert(earlyPermissionState === "prompt", "extension microphone prompt setup failed", { state: earlyPermissionState });
  await earlyPermissionPage.close().catch(() => undefined);
  await page.bringToFront();
  await worker.evaluate(async () => {
    await chrome.storage.local.set({ "fazer.extensionMicPermission.v1": "prompt" });
  });
  const callId = crypto.randomUUID();
  const callItem = {
    id: `incoming-call:${callId}`,
    type: "system",
    category: "call",
    title: "Incoming call",
    body: "Incoming call from @realcaller",
    summary: "Incoming call from @realcaller",
    handle: "@realcaller",
    avatar: "astro-bot",
    callId,
    createdAt: new Date().toISOString(),
    url: `/chat?callId=${callId}&callAction=accept&answerCall=${callId}`,
    route: `/chat?callId=${callId}&callAction=accept&answerCall=${callId}`,
  };
  const delivery = await worker.evaluate(async ({ item }) => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs.find((candidate) => candidate.id !== undefined && !String(candidate.url ?? "").startsWith("https://fazer.pro/"));
    if (!tab?.id) return { displayed: false };
    const response = await chrome.tabs.sendMessage(tab.id, { type: "fazer/orb-notify", items: [item] }).catch(() => null);
    return { displayed: Boolean(response?.displayed), tabId: tab.id };
  }, { item: callItem });
  assert(delivery.displayed, "incoming call notification did not render");
  await page.waitForTimeout(350);
  const rect = await page.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    if (!(host instanceof HTMLElement)) return null;
    const box = host.getBoundingClientRect();
    return { right: box.right, top: box.top, height: box.height, width: box.width };
  });
  assert(rect && rect.width > 120, "incoming call pill was not measurable", rect);
  // Seed the watcher's server-truth call cursor exactly as the production latest endpoint does
  // while the call is ringing: activeCallId is the ring row and liveCallId tracks the live call.
  const ringingLatest = { items: [], cursor: "ringing-live-call", activeCallId: callId, liveCallId: callId };
  await queueResponse(ringingLatest);
  await poll();
  // Popup focus changes trigger real background polls. A latest endpoint is stateful, not a
  // one-shot queue, so focus-triggered rereads must keep seeing the same ringing server truth.
  await worker.evaluate(async (next) => {
    globalThis.__notificationDefault = next;
  }, ringingLatest);
  await page.mouse.click(rect.right - 24, rect.top + rect.height / 2);
  await page.waitForTimeout(600);
  const persistedHandle = await worker.evaluate(async () => {
    const stored = await chrome.storage.session.get("fazerActiveCallIsland");
    return stored.fazerActiveCallIsland?.state ?? null;
  });
  const acceptDiagnostics = await worker.evaluate(async ({ expectedCallId }) => ({
    attempts: globalThis.__fazerTestAcceptAttempts?.(expectedCallId) ?? null,
    attemptLog: globalThis.__fazerTestAcceptAttemptLog?.() ?? null,
    activeState: globalThis.__fazerTestActiveCallState?.() ?? null,
    offscreenOwner: globalThis.__fazerTestOffscreenOwner?.() ?? null,
    offscreenFailure: globalThis.__fazerTestOffscreenStartFailure?.() ?? null,
    offscreenDebug: await globalThis.__fazerTestOffscreenDebug?.().catch(() => null),
    localPermission: (await chrome.storage.local.get("fazer.extensionMicPermission.v1"))["fazer.extensionMicPermission.v1"] ?? null,
  }), { expectedCallId: callId }).catch(() => null);
  assert(persistedHandle?.peerHandle === "@realcaller", "real caller handle was not preserved", { persistedHandle, acceptDiagnostics });

  // Regression for silent Accept: once the callee answers, activeCallId disappears because ringing
  // is over, but liveCallId remains while media connects. That is not a terminal transition.
  const acceptedLatest = { items: [], cursor: "accepted-still-live", activeCallId: null, liveCallId: callId };
  await queueResponse(acceptedLatest);
  await poll();
  await worker.evaluate(async (next) => {
    globalThis.__notificationDefault = next;
  }, acceptedLatest);
  await page.waitForTimeout(300);
  const persistedAfterAcceptedPoll = await worker.evaluate(async () => {
    const stored = await chrome.storage.session.get("fazerActiveCallIsland");
    return stored.fazerActiveCallIsland?.state ?? null;
  });
  assert(
    persistedAfterAcceptedPoll?.callId === callId,
    "accepted ringing call was incorrectly cleared when ringing activeCallId disappeared",
    persistedAfterAcceptedPoll,
  );
  const visibleAfterAcceptedPoll = await page.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  });
  assert(visibleAfterAcceptedPoll, "accepted ringing call pill was hidden while media was still connecting");

  // Once media is active, liveCallId disappearing is the server-side terminal transition and must clear.
  await worker.evaluate(async ({ expectedCallId }) => {
    const stored = await chrome.storage.session.get("fazerActiveCallIsland");
    const value = stored.fazerActiveCallIsland;
    if (!value?.state || value.state.callId !== expectedCallId) return;
    await chrome.storage.session.set({
      fazerActiveCallIsland: {
        ...value,
        state: { ...value.state, phase: "active", startedAtMs: Date.now() },
      },
    });
  }, { expectedCallId: callId });
  const terminalLatest = { items: [], cursor: "active-ended-no-live-call", activeCallId: null, liveCallId: null };
  await queueResponse(terminalLatest);
  await poll();
  await worker.evaluate(async (next) => {
    globalThis.__notificationDefault = next;
  }, terminalLatest);
  await page.waitForTimeout(300);
  const persistedAfterActiveTerminalPoll = await worker.evaluate(async () => {
    const stored = await chrome.storage.session.get("fazerActiveCallIsland");
    return stored.fazerActiveCallIsland?.state ?? null;
  });
  assert(
    persistedAfterActiveTerminalPoll === null,
    "active call was not cleared after its server-side terminal transition",
    persistedAfterActiveTerminalPoll,
  );

  await worker.evaluate(async ({ tabId, endedCallId }) => {
    await chrome.tabs.sendMessage(tabId, { type: "fazer/call-state", state: {
      callId: endedCallId,
      phase: "connecting",
      peerName: "@realcaller",
      peerHandle: "@realcaller",
      peerAvatar: null,
      startedAtMs: null,
      muted: false,
    } }).catch(() => undefined);
  }, { tabId: delivery.tabId, endedCallId: callId });
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  }, undefined, { timeout: 5_000 });
  await worker.evaluate(async ({ tabId }) => {
    await chrome.tabs.sendMessage(tabId, { type: "fazer/orb-call-ended", callId: "different-old-call" }).catch(() => undefined);
  }, { tabId: delivery.tabId });
  await page.waitForTimeout(200);
  const visibleAfterMismatch = await page.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  });
  assert(visibleAfterMismatch, "older mismatched terminal event incorrectly hid the newer call pill");
  await worker.evaluate(async ({ tabId, endedCallId }) => {
    await chrome.tabs.sendMessage(tabId, { type: "fazer/orb-call-ended", callId: endedCallId }).catch(() => undefined);
  }, { tabId: delivery.tabId, endedCallId: callId });
  await page.waitForTimeout(250);
  const visibleTerminalHold = await page.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  });
  assert(visibleTerminalHold, "matching call end did not hold a short terminal pill state");
  await page.waitForTimeout(1_650);
  const visibleAfterEnd = await page.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  });
  assert(!visibleAfterEnd, "matching call end did not clear the orb pill after its terminal hold");

  // The first call-flow section intentionally leaves its prompt helper pending. Close that popup
  // only after the terminal server transition so premature-close ring restoration cannot race the
  // assertions above, and so later surface counting starts from a clean window set.
  await Promise.all(
    context.pages()
      .filter((candidate) => candidate.url().startsWith(`${extensionOrigin}/mic-permission.html`))
      .map((candidate) => candidate.close().catch(() => undefined)),
  );
  await page.bringToFront();

  // Regression for the external-tab ghost pill: terminal broadcasts only reach currently active
  // orb tabs, so tab activation itself must rebroadcast null and clear stale pill DOM there.
  const tabIdsBeforeGhost = await worker.evaluate(async () => (await chrome.tabs.query({})).map((tab) => tab.id));
  const ghostPage = await context.newPage();
  await ghostPage.goto("https://example.com/?ghost-call-tab", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await ghostPage.waitForFunction(() => Boolean(document.querySelector('[data-dots-pay="wallet"]')), undefined, { timeout: 10_000 });
  const ghostTabId = await worker.evaluate(async (beforeIds) => {
    const before = new Set(beforeIds);
    // This extension intentionally has no broad tabs permission, so tab.url can be unavailable
    // for example.com even though the content script is injected. The new tab id delta is enough.
    return (await chrome.tabs.query({})).find((tab) => typeof tab.id === "number" && !before.has(tab.id))?.id ?? null;
  }, tabIdsBeforeGhost);
  assert(typeof ghostTabId === "number", "ghost regression tab id was not found");
  await worker.evaluate(async ({ tabId, endedCallId }) => {
    await chrome.tabs.sendMessage(tabId, { type: "fazer/call-state", state: {
      callId: endedCallId,
      phase: "connecting",
      peerName: "@realcaller",
      peerHandle: "@realcaller",
      peerAvatar: null,
      startedAtMs: null,
      muted: false,
    } }).catch(() => undefined);
  }, { tabId: ghostTabId, endedCallId: callId });
  await ghostPage.waitForFunction(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  }, undefined, { timeout: 5_000 });
  await page.bringToFront();
  await page.waitForTimeout(150);
  await ghostPage.bringToFront();
  await ghostPage.waitForTimeout(1_900);
  const ghostVisibleAfterActivation = await ghostPage.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    return host instanceof HTMLElement && !host.hidden;
  });
  assert(!ghostVisibleAfterActivation, "inactive tab kept a ghost call pill after activation and terminal teardown");
  await ghostPage.close().catch(() => undefined);
  await page.bringToFront();

  // Remove every Fazer tab so the microphone launch decision is owned by the extension origin.
  await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.filter((tab) => typeof tab.url === "string" && tab.url.startsWith("https://fazer.pro/") && typeof tab.id === "number").map((tab) => chrome.tabs.remove(tab.id).catch(() => undefined)));
  });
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
    globalThis.__micApiCalls = calls;
  });

  const permissionSetupPage = await context.newPage();
  await permissionSetupPage.goto(`${extensionOrigin}/permission-probe.html`, { waitUntil: "domcontentloaded" });
  const permissionCdp = await context.newCDPSession(permissionSetupPage);
  const setExtensionMicPermission = async (setting) => {
    await permissionCdp.send("Browser.setPermission", {
      permission: { name: "microphone" },
      setting,
      origin: extensionOrigin,
    });
    const state = await permissionSetupPage.evaluate(async () => (await navigator.permissions.query({ name: "microphone" })).state);
    assert(state === setting, "extension microphone permission setup failed", { setting, state });
  };
  await page.bringToFront();
  await page.bringToFront();

  await setExtensionMicPermission("denied");
  await worker.evaluate(async () => {
    await chrome.storage.local.set({ "fazer.extensionMicPermission.v1": "denied" });
  });
  const deniedAcceptOutcome = await worker.evaluate(async ({ nextCallId }) => await globalThis.__fazerTestAcceptCall(nextCallId, { handle: "@realcaller" }), { nextCallId: crypto.randomUUID() });
  await page.waitForTimeout(600);
  const deniedCalls = await worker.evaluate(() => globalThis.__micApiCalls ?? []);
  const deniedHelperPages = context.pages().filter((candidate) => candidate.url().startsWith(`${extensionOrigin}/mic-permission.html`));
  const deniedWindowCreates = deniedCalls.filter((call) => call.api === "chrome.windows.create");
  const deniedTabCreateCalls = deniedCalls.filter((call) => call.api === "chrome.tabs.create" && String(call.args?.[0]?.url ?? "").includes("mic-permission.html"));
  assert(deniedTabCreateCalls.length === 1, "denied mic flow did not open exactly one normal extension helper tab", {
    deniedCalls,
    deniedAcceptOutcome,
    pages: context.pages().map((candidate) => candidate.url()),
  });
  assert(deniedHelperPages.length === 1, "denied helper page did not become visible exactly once", {
    pages: context.pages().map((candidate) => candidate.url()),
  });
  assert(await deniedHelperPages[0].evaluate(() => document.visibilityState) === "visible", "denied mic helper tab was not active");
  assert(deniedWindowCreates.length === 0, "denied mic flow incorrectly opened a popup window", deniedCalls);
  const deniedTabCreates = deniedTabCreateCalls.map((call) => ({ url: call.args?.[0]?.url ?? null, active: call.args?.[0]?.active ?? null }));

  await worker.evaluate(async (origin) => {
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.filter((tab) => typeof tab.url === "string" && tab.url.startsWith(`${origin}/mic-permission.html`) && typeof tab.id === "number").map((tab) => chrome.tabs.remove(tab.id).catch(() => undefined)));
    globalThis.__micApiCalls.length = 0;
  }, extensionOrigin);
  await setExtensionMicPermission("prompt");
  await worker.evaluate(async () => {
    await chrome.storage.local.set({ "fazer.extensionMicPermission.v1": "prompt" });
  });
  await worker.evaluate(async ({ nextCallId }) => await globalThis.__fazerTestAcceptCall(nextCallId, { handle: "@realcaller" }), { nextCallId: crypto.randomUUID() });
  await page.waitForTimeout(600);
  const promptCalls = await worker.evaluate(() => globalThis.__micApiCalls ?? []);
  const promptWindowCreates = promptCalls.filter((call) => call.api === "chrome.windows.create");
  const promptTabCreateCalls = promptCalls.filter((call) => call.api === "chrome.tabs.create" && String(call.args?.[0]?.url ?? "").includes("mic-permission.html"));
  const promptHelperPages = context.pages().filter((candidate) => candidate.url().startsWith(`${extensionOrigin}/mic-permission.html`));
  assert(promptWindowCreates.length === 1, "prompt mic flow did not open exactly one compact popup window", promptCalls);
  const popupCreate = promptWindowCreates[0]?.args?.[0] ?? {};
  const popupWindow = promptWindowCreates[0]?.result ?? null;
  assert(popupCreate.type === "popup", "prompt helper window was not type popup", popupCreate);
  assert(popupCreate.width === 420 && popupCreate.height === 280, "prompt helper popup was not 420x280", popupCreate);
  assert(popupCreate.focused === true, "prompt helper popup was not focused", popupCreate);
  assert(Number.isFinite(popupCreate.left) && Number.isFinite(popupCreate.top), "prompt helper popup was not centered with explicit coordinates", popupCreate);
  assert(popupWindow?.type === "popup", "created Chromium window was not actually a popup", { popupWindow, popupCreate });
  assert(popupWindow?.width === 420 && popupWindow?.height === 280, "created Chromium popup was not actually 420x280", { popupWindow, popupCreate });
  assert(promptTabCreateCalls.length === 0, "prompt mic flow incorrectly opened a normal helper tab", promptCalls);
  assert(promptHelperPages.length === 1, "prompt helper page did not become visible exactly once", {
    promptCalls,
    pages: context.pages().map((candidate) => candidate.url()),
  });
  assert(await promptHelperPages[0].evaluate(() => document.visibilityState) === "visible", "prompt mic helper popup was not active");
  const promptTabCreates = promptTabCreateCalls.map((call) => ({ url: call.args?.[0]?.url ?? null, active: call.args?.[0]?.active ?? null }));
  await permissionSetupPage.close().catch(() => undefined);

  console.log(JSON.stringify({
    ok: true,
    browser: "real Chromium",
    notifications: {
      baselineOutcome,
      baselineVisible,
      deltaOutcome,
      freshVisible,
      replayOutcome,
      replayVisible,
      postReloadOutcome,
      postReloadVisible,
      ledgerSize: (await readNotifyState())?.seenIds?.length ?? null,
    },
    call: {
      persistedHandle,
      persistedAfterAcceptedPoll,
      visibleAfterAcceptedPoll,
      persistedAfterActiveTerminalPoll,
      visibleAfterMismatch,
      visibleAfterEnd,
      ghostVisibleAfterActivation,
    },
    microphone: {
      deniedTabCreates: deniedTabCreates.length,
      deniedWindowCreates: deniedWindowCreates.length,
      deniedFirstCreate: deniedTabCreates[0] ?? null,
      promptWindowCreates: promptWindowCreates.length,
      promptTabCreates: promptTabCreates.length,
      promptFirstCreate: promptWindowCreates[0]?.args?.[0] ?? null,
      promptFirstWindow: promptWindowCreates[0]?.result ?? null,
    },
  }, null, 2));
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}
