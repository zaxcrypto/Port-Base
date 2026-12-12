#!/usr/bin/env node
/**
 * AUDIT PROBE: the real nested embedding chain used by the orb wallet sheet:
 *   example.com (top) -> chrome-extension://<id>/float.html -> https://fazer.pro/panel?...
 *
 * Answers definitively whether CSP frame-ancestors on fazer.pro is enforced against
 * every ancestor (which would block the sheet on any non-allowlisted site) or not.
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
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-audit-nested-"));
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
  console.log("extension id:", extensionId);

  const page = await context.newPage();
  const consoleLines = [];
  page.on("console", (msg) => consoleLines.push(`[page:${msg.type()}] ${msg.text()}`));
  page.on("requestfailed", (req) => consoleLines.push(`[requestfailed] ${req.url()} :: ${req.failure()?.errorText}`));

  await page.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });

  // Exactly what content.ts does when the orb is clicked: frame float.html in the page.
  const result = await page.evaluate(async (extId) => {
    const frame = document.createElement("iframe");
    frame.id = "audit-float";
    frame.style.cssText = "position:fixed;inset:100px;width:400px;height:500px;z-index:99999;border:0;background:white";
    frame.src = `chrome-extension://${extId}/float.html`;
    document.body.appendChild(frame);
    return { floatSrc: frame.src };
  }, extensionId);
  console.log("injected:", result.floatSrc);

  // Watch the nested frame tree for 14 seconds (past the 12s error timeout).
  const deadline = Date.now() + 14_000;
  let floatFrame = null;
  let fazerFrame = null;
  while (Date.now() < deadline) {
    const frames = page.frames();
    floatFrame = frames.find((f) => f.url().includes("float.html")) ?? floatFrame;
    fazerFrame = frames.find((f) => f.url().includes("fazer.pro")) ?? fazerFrame;
    if (fazerFrame) {
      const ready = await floatFrame?.evaluate(() => document.body.classList.contains("ready")).catch(() => null);
      if (ready) break;
    }
    await page.waitForTimeout(500);
  }

  console.log("frames seen:", page.frames().map((f) => f.url()));

  if (floatFrame) {
    const floatState = await floatFrame.evaluate(() => ({
      ready: document.body.classList.contains("ready"),
      status: document.querySelector(".boot-status")?.textContent ?? null,
      statusHidden: document.querySelector(".boot-status")?.hidden ?? null,
      recoveryHidden: document.querySelector(".boot-recovery")?.hidden ?? null,
      frameSrc: document.getElementById("site")?.src ?? null,
    })).catch((e) => ({ error: e.message }));
    console.log("float.html state after wait:", JSON.stringify(floatState, null, 2));
    const floatConsole = [];
    void floatConsole;
  } else {
    console.log("float.html frame never appeared");
  }

  if (fazerFrame) {
    const inner = await fazerFrame.evaluate(() => ({
      href: location.href,
      readyState: document.readyState,
      bodyChildren: document.body?.children.length ?? -1,
    })).catch((e) => ({ error: e.message }));
    console.log("fazer frame inner:", JSON.stringify(inner, null, 2));
  } else {
    console.log("NO fazer.pro frame in the tree - embedding was blocked.");
  }

  await page.screenshot({ path: path.join(artifactDir, "nested-embedding.png") }).catch(() => undefined);
  console.log("console lines:");
  for (const line of consoleLines) console.log("  " + line);
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}
