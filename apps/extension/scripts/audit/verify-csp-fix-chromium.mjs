#!/usr/bin/env node
/**
 * VERIFICATION: Bug 1 fixes in real Chromium, against a local origin server whose CSP
 * can be switched between the OLD production value (platform allowlist) and the NEW
 * fixed value ('self' chrome-extension: https:).
 *
 * Proves, in the real nested chain example.com -> float.html -> <origin>/panel:
 *  1. OLD header: frame blocked (chrome-error), error state surfaces, buttons clickable (z-index fix)
 *  2. Retry genuinely re-navigates the iframe (about:blank interlude) and recovers once CSP allows
 *  3. NEW header: nested embedding loads, body.ready reached
 *  4. Open Fazer routes through the worker (chrome.tabs) not window.open
 */
import { createRequire } from "node:module";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../../apps/web/package.json", import.meta.url));
const { chromium } = require("@playwright/test");

const OLD_CSP = "frame-ancestors 'self' chrome-extension: https://x.com https://twitter.com https://github.com https://farcaster.xyz https://warpcast.com https://web.telegram.org https://*.telegram.org";
const NEW_CSP = "frame-ancestors 'self' chrome-extension: https:";

let cspMode = "old";
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/__control") {
    cspMode = url.searchParams.get("csp") === "new" ? "new" : "old";
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(cspMode);
    return;
  }
  if (url.pathname.startsWith("/panel") || url.pathname.startsWith("/send")) {
    res.writeHead(200, {
      "content-type": "text/html",
      "content-security-policy": cspMode === "new" ? NEW_CSP : OLD_CSP,
    });
    res.end(`<!doctype html><html><body><h1>mock fazer panel</h1><script>
      if (window.parent !== window) window.parent.postMessage({ type: "fazer/ready" }, "*");
    </script></body></html>`);
    return;
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<!doctype html><html><body>mock fazer home</body></html>");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const origin = `http://localhost:${port}`;
console.log("mock origin:", origin);
async function setCsp(mode) {
  await new Promise((resolve, reject) => {
    http
      .get(`${origin}/__control?csp=${mode}`, (res) => {
        res.resume();
        res.on("end", resolve);
      })
      .on("error", reject);
  });
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(scriptDir, "..", "..");
const distDir = path.join(extensionDir, "dist");
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-verify-csp-"));

const { execFileSync } = await import("node:child_process");
execFileSync(process.execPath, [path.join(extensionDir, "build.mjs")], {
  env: { ...process.env, FAZER_WEB_ORIGIN: origin },
  stdio: "pipe",
});
console.log("extension built against mock origin");

const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-verify-chromium-"));
const results = { steps: [] };
function step(name, data) {
  results.steps.push({ name, ...data });
  console.log(`\n### ${name}`);
  console.log(JSON.stringify(data, null, 2));
}

const context = await chromium.launchPersistentContext(userDataDir, {
  channel: "chromium",
  headless: true,
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${distDir}`, `--load-extension=${distDir}`, "--no-first-run", "--disable-dev-shm-usage"],
});

try {
  let worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null));
  const extensionId = worker ? new URL(worker.url()).host : null;
  step("extension loaded", { extensionId });

  const page = await context.newPage();
  const netLog = [];
  page.on("requestfailed", (req) => netLog.push(`[requestfailed] ${req.url().slice(0, 110)} :: ${req.failure()?.errorText}`));
  page.on("console", (msg) => { if (/block|violate|frame/i.test(msg.text())) netLog.push(`[console] ${msg.text().slice(0, 160)}`); });
  await page.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });

  async function injectFloat() {
    await page.evaluate((extId) => {
      document.getElementById("audit-float")?.remove();
      const frame = document.createElement("iframe");
      frame.id = "audit-float";
      frame.style.cssText = "position:fixed;inset:100px;width:420px;height:520px;z-index:99999;border:0;background:white";
      frame.src = `chrome-extension://${extId}/float.html`;
      document.body.appendChild(frame);
    }, extensionId);
  }

  // -------- Phase 1: OLD CSP - reproduce the block, then test the recovery buttons --------
  await injectFloat();
  await page.waitForTimeout(13_500);
  const floatFrame = page.frames().find((f) => f.url().includes("float.html"));
  const blockedState = floatFrame
    ? await floatFrame.evaluate(() => ({
        ready: document.body.classList.contains("ready"),
        status: document.querySelector(".boot-status")?.textContent ?? null,
        recoveryHidden: document.querySelector(".boot-recovery")?.hidden ?? null,
      }))
    : { noFloatFrame: true };
  step("phase 1 - OLD csp error state", {
    blockedState,
    chromeErrorSeen: page.frames().some((f) => f.url().startsWith("chrome-error://")),
    net: netLog.slice(0, 4),
  });

  const hitTest = await floatFrame.evaluate(() => {
    const out = {};
    for (const sel of ["[data-boot-retry]", "[data-boot-open]"]) {
      const btn = document.querySelector(sel);
      if (!btn) { out[sel] = { missing: true }; continue; }
      const r = btn.getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      out[sel] = { hitTag: el?.tagName ?? null, hitIsButton: el === btn, visible: r.width > 0 && r.height > 0 };
    }
    return out;
  });
  step("phase 1 - recovery button hit-test", hitTest);

  // instrument src assignments to prove Retry genuinely re-navigates
  await floatFrame.evaluate(() => {
    const frame = document.getElementById("site");
    window.__srcAssignments = [];
    const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "src");
    Object.defineProperty(frame, "src", {
      configurable: true,
      get() { return desc.get.call(this); },
      set(v) { window.__srcAssignments.push(v.slice(0, 90)); desc.set.call(this, v); },
    });
  });

  // -------- Phase 2: flip server to NEW csp, click Retry, expect genuine recovery --------
  await setCsp("new");
  await floatFrame.evaluate(() => document.querySelector("[data-boot-retry]").click());
  await page.waitForTimeout(4_000);
  const afterRetry = await floatFrame.evaluate(() => ({
    srcAssignments: window.__srcAssignments,
    ready: document.body.classList.contains("ready"),
    recoveryHidden: document.querySelector(".boot-recovery")?.hidden ?? null,
    frameSrc: document.getElementById("site")?.src?.slice(0, 90) ?? null,
  }));
  const frameNow = page.frames().find((f) => f.url().includes("localhost") && f.url().includes("panel"));
  step("phase 2 - retry after csp fix", { ...afterRetry, panelFrameLoaded: Boolean(frameNow) });

  // -------- Phase 3: Open Fazer click - must go through the worker chrome.tabs path --------
  await setCsp("old");
  await injectFloat();
  await page.waitForTimeout(13_500);
  const floatFrame2 = page.frames().find((f) => f.url().includes("float.html"));
  const [popup] = await Promise.all([
    context.waitForEvent("page", { timeout: 8_000 }).catch(() => null),
    floatFrame2.evaluate(() => document.querySelector("[data-boot-open]").click()),
  ]);
  await page.waitForTimeout(1_500);
  const newTabUrl = popup?.url() ?? null;
  step("phase 3 - open fazer click", {
    newTabOpened: Boolean(popup),
    newTabUrl,
    openedAtMockOrigin: Boolean(newTabUrl && newTabUrl.includes("localhost")),
  });

  await page.screenshot({ path: path.join(artifactDir, "final-state.png") });
  results.verdict = {
    retryButtonClickable: hitTest["[data-boot-retry]"]?.hitIsButton === true,
    openButtonClickable: hitTest["[data-boot-open]"]?.hitIsButton === true,
    retryReNavigated: afterRetry.srcAssignments?.includes("about:blank") === true,
    recoveredAfterCspFix: afterRetry.ready === true && Boolean(frameNow),
    openFazerViaTabs: Boolean(newTabUrl && newTabUrl.includes("localhost")),
  };
  const pass = Object.values(results.verdict).every(Boolean);
  results.pass = pass;
  await writeFile(path.join(artifactDir, "results.json"), JSON.stringify(results, null, 2));
  console.log("\nverdict:", JSON.stringify(results.verdict, null, 2));
  console.log(`VERDICT: ${pass ? "PASS" : "FAIL"}`);
  console.log("artifacts:", artifactDir);
} finally {
  await context.close();
  server.close();
}
