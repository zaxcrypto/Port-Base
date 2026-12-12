#!/usr/bin/env node
/**
 * AUDIT PROBE: in the real error state (fazer frame blocked inside the nested chain),
 * hit-test the exact center of the Retry / Open Fazer buttons inside float.html and
 * attempt real mouse clicks at their coordinates. Records whether the click listeners fire.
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
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-audit-buttons-"));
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

  let worker = context.serviceWorkers()[0];
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null);
  const extensionId = worker ? new URL(worker.url()).host : null;

  const page = await context.newPage();
  await page.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });

  await page.evaluate(async (extId) => {
    const frame = document.createElement("iframe");
    frame.id = "audit-float";
    frame.style.cssText = "position:fixed;left:100px;top:80px;width:400px;height:520px;z-index:99999;border:0;background:white";
    frame.src = `chrome-extension://${extId}/float.html`;
    document.body.appendChild(frame);
  }, extensionId);

  // Wait for the error state inside float.html (12s timeout + margin).
  let floatFrame = null;
  const deadline = Date.now() + 16_000;
  while (Date.now() < deadline) {
    floatFrame = page.frames().find((f) => f.url().includes("float.html")) ?? floatFrame;
    if (floatFrame) {
      const errored = await floatFrame.evaluate(() => {
        const recovery = document.querySelector(".boot-recovery");
        return recovery && !recovery.hidden;
      }).catch(() => false);
      if (errored) break;
    }
    await page.waitForTimeout(400);
  }

  if (!floatFrame) {
    console.log("FATAL: float frame never appeared");
    process.exit(1);
  }

  // Instrument both buttons with capture-phase listeners + count real clicks.
  await floatFrame.evaluate(() => {
    window.__clickLog = [];
    for (const sel of ["[data-boot-retry]", "[data-boot-open]"]) {
      const btn = document.querySelector(sel);
      btn?.addEventListener("click", () => window.__clickLog.push(sel), true);
    }
    // Track navigations triggered by the retry path.
    window.__srcSets = [];
    const frame = document.getElementById("site");
    if (frame) {
      const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "src");
      Object.defineProperty(frame, "src", {
        configurable: true,
        enumerable: true,
        get() { return desc.get.call(this); },
        set(v) { window.__srcSets.push(v); desc.set.call(this, v); },
      });
    }
  });

  const probe = await floatFrame.evaluate(() => {
    function hitProbe(sel) {
      const btn = document.querySelector(sel);
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        selector: sel,
        rect: { left: r.left, top: r.top, width: r.width, height: r.height, cx: x, cy: y },
        visible: r.width > 0 && r.height > 0,
        hitTag: hit?.tagName ?? null,
        hitId: hit?.id ?? null,
        hitIsButton: hit === btn,
      };
    }
    return {
      ready: document.body.classList.contains("ready"),
      status: document.querySelector(".boot-status")?.textContent ?? null,
      retry: hitProbe("[data-boot-retry]"),
      open: hitProbe("[data-boot-open]"),
    };
  });
  console.log("error-state hit-test inside float.html:", JSON.stringify(probe, null, 2));

  // Real mouse click at the Retry button's page coordinates. The float frame is offset
  // inside the host iframe inside the page: compute the absolute position.
  const hostBox = await page.evaluate(() => {
    const host = document.getElementById("audit-float");
    const r = host.getBoundingClientRect();
    return { left: r.left, top: r.top };
  });

  if (probe.retry?.visible) {
    const absX = hostBox.left + probe.retry.rect.cx;
    const absY = hostBox.top + probe.retry.rect.cy;
    await page.mouse.click(absX, absY);
    await page.waitForTimeout(600);
  }
  if (probe.open?.visible) {
    const absX = hostBox.left + probe.open.rect.cx;
    const absY = hostBox.top + probe.open.rect.cy;
    await page.mouse.click(absX, absY);
    await page.waitForTimeout(600);
  }

  const clickLog = await floatFrame.evaluate(() => window.__clickLog ?? []);
  const srcSets = await floatFrame.evaluate(() => window.__srcSets ?? []);
  console.log("capture-phase click listeners fired:", clickLog);
  console.log("iframe src assignments observed:", srcSets);

  // Did window.open spawn any popup? (Open Fazer path)
  console.log("pages after clicks:", context.pages().map((p) => p.url()));

  await page.screenshot({ path: path.join(artifactDir, "dead-buttons-probe.png") }).catch(() => undefined);
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}
