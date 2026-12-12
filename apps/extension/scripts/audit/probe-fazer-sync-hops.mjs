#!/usr/bin/env node
/**
 * AUDIT PROBE: isolate exactly which hop of the incoming-call sync pipeline is broken.
 *
 * Hop tests:
 *  A. Is fazer-sync.js alive in the fazer.pro tab? Send CALL_ACTION ACCEPT from the worker;
 *     a live fazer-sync listener always answers (handled/locked/needsMicPermission shape).
 *  B. Does runtime messaging from fazer-sync reach the worker at all? Dispatch
 *     `fazer:notification-event` in the page - fazer-sync forwards `fazer/poll-notifications`,
 *     which the worker handles (ORB_POLL_NOW_MESSAGE). Observe a fresh poll in worker state.
 *  C. Does the window event -> forward hop work? Dispatch `fazer:call-state` and watch storage.
 *  D. Does the worker's fromFazer check pass? Instrument by sending a hand-crafted
 *     CALL_STATE_MESSAGE from the worker-side evaluation is impossible (sender can't be faked),
 *     but we can compare B vs C outcomes.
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

  const fazerPage = await context.newPage();
  await fazerPage.goto("https://fazer.pro/", { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);
  await fazerPage.waitForTimeout(3_000);

  // ---- Hop A: is fazer-sync's runtime listener alive in the tab?
  const hopA = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const fazer = tabs.find((t) => typeof t.url === "string" && t.url.startsWith("https://fazer.pro"));
    if (!fazer?.id) return { error: "no fazer tab", urls: tabs.map((t) => t.url) };
    try {
      const response = await chrome.tabs.sendMessage(fazer.id, {
        type: "fazer/call-action",
        action: "ACCEPT",
        callId: "probe-nonexistent-call",
      });
      return { response, tabUrl: fazer.url, tabId: fazer.id };
    } catch (error) {
      return { error: String(error), tabUrl: fazer.url, tabId: fazer.id };
    }
  });
  console.log("HOP A (worker -> fazer-sync round trip):", JSON.stringify(hopA, null, 2));

  // ---- Hop B: does a runtime message from fazer-sync reach the worker?
  // Dispatch `fazer:notification-event`; fazer-sync forwards fazer/poll-notifications,
  // which the worker answers with a poll outcome. Watch debug state for a fresh attempt.
  const before = await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get("fazer_orb_notify_debug");
    return stored.fazer_orb_notify_debug ?? null;
  });
  await fazerPage.evaluate(() => {
    window.dispatchEvent(new Event("fazer:notification-event"));
  });
  await fazerPage.waitForTimeout(2_500);
  const after = await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get("fazer_orb_notify_debug");
    return stored.fazer_orb_notify_debug ?? null;
  });
  console.log("HOP B: debug before:", JSON.stringify(before));
  console.log("HOP B: debug after notification-event:", JSON.stringify(after));
  console.log("HOP B verdict:", before?.lastAttemptAt !== after?.lastAttemptAt ? "fazer-sync runtime messages DO reach the worker" : "NO fresh poll - fazer-sync messages may not reach the worker");

  // ---- Hop C: the actual call-state window event.
  const state = {
    callId: `probe-hopc-${Date.now()}`,
    phase: "incoming",
    peerName: "Dev",
    peerHandle: "@dev",
    peerAvatar: "astro-bot",
    startedAtMs: null,
    muted: false,
  };
  await fazerPage.evaluate((s) => {
    window.dispatchEvent(new CustomEvent("fazer:call-state", { detail: s }));
  }, state);
  await fazerPage.waitForTimeout(2_000);
  const workerState = await worker.evaluate(async () => {
    const stored = await chrome.storage.session.get("fazerActiveCallIsland");
    return stored.fazerActiveCallIsland ?? null;
  });
  console.log("HOP C: worker session state after fazer:call-state:", JSON.stringify(workerState, null, 2));

  // ---- Hop D supplementary: replicate the worker's fromFazer check against the real sender shape.
  // Ask the worker what sender.tab.url looks like for a message from this tab by round-tripping
  // a CALL_STATE_QUERY-style probe: instead, inspect what chrome.tabs reports for the fazer tab.
  const tabInfo = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    return tabs.map((t) => ({ id: t.id, url: t.url ?? null, hasUrl: typeof t.url === "string" }));
  });
  console.log("HOP D: worker-visible tab info (url visibility = host permission working):", JSON.stringify(tabInfo, null, 2));
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}
