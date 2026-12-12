#!/usr/bin/env node
/**
 * AUDIT PROBE: incoming-call ring pipeline A (Fazer tab open in background):
 *   fazer.pro tab dispatches the exact `fazer:call-state` window event CallProvider emits
 *   -> fazer-sync.js content script -> background CALL_STATE_MESSAGE -> broadcast -> example.com orb.
 *
 * Records each hop: whether the worker persisted the state, whether the example.com tab's
 * content script rendered the pill, and any console errors along the way.
 */
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../../apps/web/package.json", import.meta.url));
const { chromium } = require("@playwright/test");

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(scriptDir, "..", "..", "dist");
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-audit-ring-"));
console.log(`artifacts: ${artifactDir}`);

const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-audit-chromium-"));
let context;
try {
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: [
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`,
      "--disable-dev-shm-usage",
      "--no-first-run",
    ],
  });
  await context.grantPermissions(["microphone"], { origin: "https://fazer.pro" });

  let worker = context.serviceWorkers()[0];
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null);
  console.log("worker:", worker?.url() ?? null);

  const workerLogs = [];
  worker?.on("console", (msg) => workerLogs.push(`[worker:${msg.type()}] ${msg.text()}`));

  // example.com active tab with the orb.
  const examplePage = context.pages()[0] ?? (await context.newPage());
  await examplePage.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await examplePage.waitForFunction(
    () => Boolean(document.querySelector('[data-dots-pay="wallet"]')),
    undefined,
    { timeout: 10_000 },
  ).catch(() => console.log("WARN: orb wallet host never mounted on example.com"));

  // Fazer tab in the background.
  const fazerPage = await context.newPage();
  const fazerConsole = [];
  fazerPage.on("console", (msg) => fazerConsole.push(`[fazer:${msg.type()}] ${msg.text()}`));
  await fazerPage.goto("https://fazer.pro/", { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);
  await examplePage.bringToFront();

  // Sanity: is fazer-sync.js even running in the fazer tab? Probe its effect indirectly:
  // dispatching the window event and checking for worker state. First check content script presence
  // by evaluating whether the window event listener exists - impossible directly, so instrument
  // the worker side instead.
  const callId = `probe-ring-${Date.now()}`;
  const state = {
    callId,
    phase: "incoming",
    peerName: "Dev",
    peerHandle: "@dev",
    peerAvatar: "astro-bot",
    startedAtMs: null,
    muted: false,
  };

  const dispatched = await fazerPage.evaluate((s) => {
    try {
      window.dispatchEvent(new CustomEvent("fazer:call-state", { detail: s }));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }, state);
  console.log("dispatched fazer:call-state in fazer tab:", dispatched);

  await examplePage.waitForTimeout(2_500);

  // Hop 2: did the worker persist/broadcast the state?
  const workerState = await worker.evaluate(async () => {
    const stored = await chrome.storage.session.get("fazerActiveCallIsland");
    return stored.fazerActiveCallIsland ?? null;
  });
  console.log("worker persisted call island:", JSON.stringify(workerState, null, 2));

  // Hop 3: did example.com render the pill?
  const pill = await examplePage.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    if (!(host instanceof HTMLElement)) return { hostPresent: false };
    const rect = host.getBoundingClientRect();
    return {
      hostPresent: true,
      hidden: host.hidden,
      width: rect.width,
      height: rect.height,
    };
  });
  console.log("example.com notify pill:", JSON.stringify(pill, null, 2));

  // Also test what the content script answers to a direct CALL_STATE_MESSAGE (isolates broadcast).
  const directDelivery = await worker.evaluate(async (s) => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs.find((t) => t.id !== undefined && !String(t.url ?? "").startsWith("https://fazer.pro/"));
    if (!tab?.id) return { error: "no external active tab" };
    try {
      const response = await chrome.tabs.sendMessage(tab.id, { type: "fazer/call-state", state: s });
      return { response };
    } catch (error) {
      return { error: String(error) };
    }
  }, state);
  console.log("direct CALL_STATE_MESSAGE to example.com:", JSON.stringify(directDelivery, null, 2));

  await examplePage.waitForTimeout(1_000);
  const pillAfterDirect = await examplePage.evaluate(() => {
    const host = document.querySelector('[data-dots-pay="notify"]');
    if (!(host instanceof HTMLElement)) return { hostPresent: false };
    const rect = host.getBoundingClientRect();
    return { hostPresent: true, hidden: host.hidden, width: rect.width, height: rect.height };
  });
  console.log("example.com notify pill after direct message:", JSON.stringify(pillAfterDirect, null, 2));

  await examplePage.screenshot({ path: path.join(artifactDir, "orb-ring-pipeline.png") }).catch(() => undefined);
  console.log("worker console:", workerLogs.slice(0, 20));
  console.log("fazer console (first 15):", fazerConsole.slice(0, 15));
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}
