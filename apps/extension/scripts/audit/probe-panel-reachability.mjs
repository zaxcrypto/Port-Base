#!/usr/bin/env node
/**
 * AUDIT PROBE (not a pass/fail verification): panel reachability in real Chromium.
 *
 * Loads the production-built unpacked extension, opens the extension's float.html page
 * directly in a tab, and watches what happens to the fazer.pro iframe inside:
 * CSP violations, load errors, the ready/error state machine, and - critically -
 * which element hit-testing reports over the Retry / Open Fazer buttons.
 */
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../../apps/web/package.json", import.meta.url));
const { chromium } = require("@playwright/test");

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(scriptDir, "..", "..");
const distDir = path.join(extensionDir, "dist");
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-audit-panel-"));
console.log(`artifacts: ${artifactDir}`);

const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-audit-chromium-"));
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
      "--no-first-run",
    ],
  });

  let worker = context.serviceWorkers()[0];
  if (!worker) {
    worker = await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null);
  }
  const extensionId = worker ? new URL(worker.url()).host : null;
  console.log("extension id:", extensionId);

  // 1. Open the float page directly in a browser tab (same document the orb sheet frames).
  const page = await context.newPage();
  const consoleLines = [];
  page.on("console", (msg) => consoleLines.push(`[${msg.type()}] ${msg.text()}`));
  page.on("pageerror", (err) => consoleLines.push(`[pageerror] ${err.message}`));

  // Instrument network-level failures on the iframe's document.
  page.on("requestfailed", (req) => consoleLines.push(`[requestfailed] ${req.url()} :: ${req.failure()?.errorText}`));
  page.on("response", (res) => {
    if (res.url().startsWith("https://fazer.pro/")) {
      consoleLines.push(`[response] ${res.status()} ${res.url()}`);
    }
  });

  await page.goto(`chrome-extension://${extensionId}/float.html`, { waitUntil: "domcontentloaded" });

  // Track the iframe's own console errors by watching its child frame.
  await page.waitForTimeout(4_000);

  const frameState = await page.evaluate(() => {
    const frame = document.getElementById("site");
    return {
      frameSrc: frame?.src ?? null,
      bodyReady: document.body.classList.contains("ready"),
      statusText: document.querySelector(".boot-status")?.textContent ?? null,
      statusHidden: document.querySelector(".boot-status")?.hidden ?? null,
      recoveryHidden: document.querySelector(".boot-recovery")?.hidden ?? null,
    };
  });
  console.log("state after 4s:", JSON.stringify(frameState, null, 2));

  // Inspect the child frame: did the fazer.pro document actually load?
  const childFrame = page.frames().find((f) => f.url().includes("fazer.pro"));
  console.log("child frames:", page.frames().map((f) => f.url()));
  if (childFrame) {
    const inner = await childFrame.evaluate(() => ({
      href: location.href,
      readyState: document.readyState,
      title: document.title,
      bodyChildren: document.body?.children.length ?? -1,
    })).catch((e) => ({ error: e.message }));
    console.log("fazer frame inner state:", JSON.stringify(inner, null, 2));
  } else {
    console.log("NO fazer.pro child frame present (blocked or failed).");
  }

  // 2. Hit-test probe: which element sits at the exact center of the Retry button?
  //    This answers definitively why clicks do or do not reach the buttons.
  //    Force the recovery UI visible to measure it even when the frame loads fine.
  const hitTest = await page.evaluate(() => {
    const recovery = document.querySelector(".boot-recovery");
    const status = document.querySelector(".boot-status");
    if (recovery) recovery.hidden = false;
    if (status) {
      status.hidden = false;
      status.textContent = "Unable to reach Fazer right now.";
    }
    const retry = document.querySelector("[data-boot-retry]");
    const openBtn = document.querySelector("[data-boot-open]");
    function probe(el) {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        rect: { x, y, width: r.width, height: r.height },
        hitTag: hit?.tagName ?? null,
        hitId: hit?.id ?? null,
        hitClass: hit?.className ?? null,
        hitIsSelf: hit === el,
        hitChain: (() => {
          const chain = [];
          let node = hit;
          while (node && chain.length < 5) {
            chain.push(node.tagName + (node.id ? `#${node.id}` : "") + (node.className && typeof node.className === "string" ? `.${node.className.split(" ")[0]}` : ""));
            node = node.parentElement;
          }
          return chain;
        })(),
      };
    }
    return { retry: probe(retry), open: probe(openBtn) };
  });
  console.log("hit-test over buttons (forced recovery visible):", JSON.stringify(hitTest, null, 2));

  // 3. Do the click listeners actually fire when a real click lands on them?
  const clickProbe = await page.evaluate(() => {
    const retry = document.querySelector("[data-boot-retry]");
    const openBtn = document.querySelector("[data-boot-open]");
    const log = [];
    if (retry) retry.addEventListener("click", () => log.push("retry-clicked"), true);
    if (openBtn) openBtn.addEventListener("click", () => log.push("open-clicked"), true);
    window.__auditClicks = log;
    return true;
  });
  void clickProbe;

  // Click the center of the Retry button with a real mouse event.
  if (hitTest?.retry) {
    await page.mouse.click(hitTest.retry.rect.x, hitTest.retry.rect.y);
    await page.waitForTimeout(400);
    const clicks = await page.evaluate(() => window.__auditClicks ?? []);
    console.log("capture-phase listener log after real click on Retry coords:", clicks);
  }

  await page.screenshot({ path: path.join(artifactDir, "float-probe.png") });
  console.log("console lines:");
  for (const line of consoleLines) console.log("  " + line);
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}
