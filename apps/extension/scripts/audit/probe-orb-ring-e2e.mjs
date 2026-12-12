#!/usr/bin/env node
/**
 * AUDIT PROBE: decisive end-to-end test of pipeline A with realistic timing.
 * example.com is the active tab; fazer.pro sits fully loaded in a background tab.
 * Dispatch the exact CallProvider window event in the fazer tab, then watch example.com's orb.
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
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-audit-e2e-"));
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

  const examplePage = context.pages()[0] ?? (await context.newPage());
  await examplePage.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await examplePage.waitForFunction(
    () => Boolean(document.querySelector('[data-dots-pay="wallet"]')),
    undefined,
    { timeout: 10_000 },
  );

  const fazerPage = await context.newPage();
  await fazerPage.goto("https://fazer.pro/", { waitUntil: "load", timeout: 45_000 }).catch(() => undefined);
  // Give fazer-sync.js (document_idle) time to inject and settle.
  await fazerPage.waitForTimeout(5_000);
  await examplePage.bringToFront();
  await examplePage.waitForTimeout(500);

  const callId = `probe-e2e-${Date.now()}`;
  const state = {
    callId,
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

  // Watch for the pill for up to 5s.
  let pillState = null;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    pillState = await examplePage.evaluate(() => {
      const host = document.querySelector('[data-dots-pay="notify"]');
      if (!(host instanceof HTMLElement)) return { mounted: false };
      const rect = host.getBoundingClientRect();
      return { mounted: true, hidden: host.hidden, width: rect.width, height: rect.height };
    });
    if (pillState.mounted && !pillState.hidden && pillState.width > 100) break;
    await examplePage.waitForTimeout(250);
  }
  console.log("example.com pill after fazer:call-state:", JSON.stringify(pillState, null, 2));

  const workerState = await worker.evaluate(async () => {
    const stored = await chrome.storage.session.get("fazerActiveCallIsland");
    return stored.fazerActiveCallIsland ?? null;
  });
  console.log("worker persisted:", JSON.stringify(workerState, null, 2));

  // Where did the worker broadcast? Inspect which tabs it considers orb-mountable.
  const broadcastVisibility = await worker.evaluate(async () => {
    const queries = [
      { active: true, lastFocusedWindow: true, windowType: "normal" },
      { active: true, currentWindow: true, windowType: "normal" },
      { active: true, windowType: "normal" },
    ];
    const out = [];
    for (const q of queries) {
      const tabs = await chrome.tabs.query(q);
      out.push({ query: q, tabs: tabs.map((t) => ({ id: t.id, url: t.url ?? null, active: t.active, windowType: t.windowType })) });
    }
    return out;
  });
  console.log("worker tab visibility for broadcast:", JSON.stringify(broadcastVisibility, null, 2));

  await examplePage.screenshot({ path: path.join(artifactDir, "e2e-pill.png") }).catch(() => undefined);
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}
