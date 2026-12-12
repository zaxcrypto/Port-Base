#!/usr/bin/env node
/* AUDIT PROBE: does panel.html (the side panel document) load fazer.pro when top-level? */
import { createRequire } from "node:module";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../../apps/web/package.json", import.meta.url));
const { chromium } = require("@playwright/test");

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(scriptDir, "..", "..", "dist");
const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-audit-paneldirect-"));

const context = await chromium.launchPersistentContext(userDataDir, {
  channel: "chromium",
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${distDir}`, `--load-extension=${distDir}`, "--no-first-run"],
});

let worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null));
const extensionId = worker ? new URL(worker.url()).host : null;
console.log("extension id:", extensionId);

for (const page of ["panel.html", "float.html", "pay-modal.html"]) {
  const tab = await context.newPage();
  const lines = [];
  tab.on("console", (m) => lines.push(`[${m.type()}] ${m.text()}`));
  tab.on("pageerror", (e) => lines.push(`[pageerror] ${e.message}`));
  tab.on("requestfailed", (r) => lines.push(`[requestfailed] ${r.url()} :: ${r.failure()?.errorText}`));
  await tab.goto(`chrome-extension://${extensionId}/${page}`, { waitUntil: "domcontentloaded" }).catch((e) => lines.push(`goto fail: ${e.message}`));
  await tab.waitForTimeout(13_000);
  const state = await tab.evaluate(() => {
    const frame = document.getElementById("site");
    return {
      bodyReady: document.body.classList.contains("ready"),
      frameSrc: frame?.src?.slice(0, 90) ?? null,
      recoveryHidden: document.querySelector(".boot-recovery")?.hidden ?? "n/a",
      frames: null,
    };
  }).catch((e) => ({ evalError: e.message }));
  const frames = tab.frames().map((f) => f.url().slice(0, 90));
  console.log(`\n=== ${page} ===`);
  console.log("state:", JSON.stringify(state));
  console.log("frames:", JSON.stringify(frames));
  console.log("console/network:", JSON.stringify(lines.filter((l) => l.includes("fazer") || l.includes("blocked") || l.includes("Framing") || l.includes("requestfailed")).slice(0, 8), null, 1));
  await tab.close();
}
await context.close();
