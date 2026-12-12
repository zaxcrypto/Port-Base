#!/usr/bin/env node
/**
 * Real Chromium regression proof for incoming-call orb Accept.
 *
 * Loads the unpacked extension from apps/extension/dist, puts https://example.com in the active
 * tab with Fazer open behind it, injects a realistic incoming-call orb notification through the
 * extension worker, clicks the green Accept control by coordinates (the pill intentionally uses
 * a closed shadow root), and verifies the active browser tab never leaves example.com.
 */
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const { chromium } = require("@playwright/test");

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(scriptDir, "..");
const distDir = path.join(extensionDir, "dist");
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-orb-artifacts-"));

function fail(message, details) {
  const suffix = details === undefined ? "" : `\n${JSON.stringify(details, null, 2)}`;
  throw new Error(`${message}${suffix}`);
}

function assert(condition, message, details) {
  if (!condition) fail(message, details);
}

const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-orb-chromium-"));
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
  await context.grantPermissions(["microphone"], { origin: "https://fazer.pro" });

  let worker = context.serviceWorkers()[0];
  if (!worker) {
    worker = await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null);
  }
  assert(worker, "extension service worker did not start in real Chromium");

  // Silent accept is measured with the extension-origin microphone permission already granted,
  // matching a user who completed the one-time extension helper. The web-origin grant above is
  // retained for the Fazer-tab branch; it is not a substitute for extension-origin access.
  const workerUrl = new URL(worker.url());
  const extensionOrigin = `${workerUrl.protocol}//${workerUrl.host}`;
  const permissionSetupPage = await context.newPage();
  await permissionSetupPage.goto(`${extensionOrigin}/permission-probe.html`, { waitUntil: "domcontentloaded" });
  const permissionCdp = await context.newCDPSession(permissionSetupPage);
  await permissionCdp.send("Browser.setPermission", {
    permission: { name: "microphone" },
    setting: "granted",
    origin: extensionOrigin,
  });
  const extensionMicState = await permissionSetupPage.evaluate(async () => (await navigator.permissions.query({ name: "microphone" })).state);
  assert(extensionMicState === "granted", "extension microphone permission setup failed", { extensionMicState, extensionOrigin });
  await permissionSetupPage.close().catch(() => undefined);
  // The real helper writes this durable hint when the user completes it. Seed that completed-helper
  // state directly so this coordinate-focus regression measures only the silent post-permission accept.
  await worker.evaluate(async () => {
    await chrome.storage.local.set({ "fazer.extensionMicPermission.v1": "granted" });
  });

  const examplePage = context.pages()[0] ?? (await context.newPage());
  await examplePage.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });

  const fazerPage = await context.newPage();
  await fazerPage.goto("https://fazer.pro/", { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);

  // Creating the Fazer tab necessarily makes it active during setup. Return to the external site
  // before the measured action begins; every subsequent activation is part of the assertion.
  await examplePage.bringToFront();
  await examplePage.waitForFunction(
    () => Boolean(document.querySelector('[data-dots-pay="wallet"]')),
    undefined,
    { timeout: 10_000 },
  );

  const callId = `chromium-accept-${Date.now()}`;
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

  const delivery = await worker.evaluate(async (orbItem) => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    // Without the broad tabs permission Chrome omits tab.url on example.com. The active tab is
    // therefore identified by stable tab id; its in-page URL and visibility are asserted below.
    const tab = tabs.find((candidate) => candidate.id !== undefined && !String(candidate.url ?? "").startsWith("https://fazer.pro/"));
    if (!tab?.id) return { displayed: false, reason: "example.com active tab not found", tabs };
    try {
      const response = await chrome.tabs.sendMessage(tab.id, { type: "fazer/orb-notify", items: [orbItem] });
      return { displayed: Boolean(response?.displayed), response, tabId: tab.id };
    } catch (error) {
      return { displayed: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }, item);
  assert(delivery.displayed === true, "incoming-call orb notification was not displayed on example.com", delivery);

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

  // Let the pill's entrance transform finish before measuring and clicking, matching a real user
  // who taps the rendered green action rather than the pill's pre-animation layout position.
  await examplePage.waitForTimeout(350);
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
      globalThis.__fazerOrbAcceptApiCalls = calls;
      return true;
    } catch {
      return false;
    }
  });

  // In the call layout the green Accept control is the final 28px action button inside a pill
  // with 10px right padding. Coordinates avoid depending on closed-shadow internals.
  const click = {
    x: rect.right - 24,
    y: rect.top + rect.height / 2,
  };
  await examplePage.screenshot({ path: path.join(artifactDir, "orb-accept-before-click.png") }).catch(() => undefined);
  await examplePage.mouse.move(click.x, click.y);
  await examplePage.mouse.click(click.x, click.y);
  await examplePage.waitForTimeout(1_500);
  await examplePage.screenshot({ path: path.join(artifactDir, "orb-accept-after-click.png") }).catch(() => undefined);

  const activeTabs = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({ active: true });
    return tabs.map((tab) => ({ id: tab.id, windowId: tab.windowId, url: tab.url ?? null }));
  });
  const exampleVisible = await examplePage.evaluate(() => ({
    url: window.location.href,
    visibilityState: document.visibilityState,
    hasFocus: document.hasFocus(),
  }));
  const apiCalls = instrumented
    ? await worker.evaluate(() => globalThis.__fazerOrbAcceptApiCalls ?? [])
    : [{ api: "instrumentation-unavailable", args: [] }];
  const persistedAccept = await worker.evaluate(async (expectedCallId) => {
    const stored = await chrome.storage.session.get("fazerActiveCallIsland");
    const value = stored.fazerActiveCallIsland;
    return {
      callId: value?.state?.callId ?? null,
      phase: value?.state?.phase ?? null,
      matches: value?.state?.callId === expectedCallId,
    };
  }, callId);

  assert(
    persistedAccept.matches,
    "the coordinate click did not reach the pill's green Accept control",
    { persistedAccept, rect, click },
  );
  assert(
    activeTabs.some((tab) => tab.id === delivery.tabId),
    "active tab id changed away from the original https://example.com tab after orb Accept",
    { activeTabs, exampleVisible, apiCalls, expectedTabId: delivery.tabId, rect, click },
  );
  assert(
    !activeTabs.some((tab) => typeof tab.url === "string" && tab.url.startsWith("https://fazer.pro/")),
    "Fazer became the active tab after orb Accept",
    { activeTabs, exampleVisible, apiCalls },
  );
  assert(exampleVisible.visibilityState === "visible", "example.com is no longer the visible tab", {
    activeTabs,
    exampleVisible,
    apiCalls,
  });
  assert(
    !apiCalls.some((call) => ["chrome.windows.update", "chrome.windows.create", "chrome.tabs.update", "chrome.tabs.create", "chrome.tabs.highlight"].includes(call.api)),
    "orb Accept invoked a Chrome focus/activation API",
    { activeTabs, exampleVisible, apiCalls },
  );

  console.log(JSON.stringify({
    ok: true,
    browser: "real Chromium",
    headless: process.env.FAZER_CHROMIUM_HEADFUL !== "1",
    activeTabRemained: "https://example.com/",
    extensionMicrophonePermission: extensionMicState,
    activeTabs,
    exampleVisible,
    chromeApiCalls: apiCalls,
    persistedAccept,
    click,
    artifact: path.join(artifactDir, "orb-accept-after-click.png"),
  }, null, 2));
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}
