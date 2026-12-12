import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

/**
 * Real headless-Chromium multi-tab verification for App Lock synchronization and dead-end
 * skeleton recovery. Uses the app's supported DOTS_API_MOCKS session fixture and intercepts
 * only the App Lock lease endpoints (the built-in mock deliberately reports not-required).
 *
 * Scenarios:
 *  1. Tab 1 unlocked -> open Tab 2 -> Tab 2 hydrates into the interactive dashboard.
 *  2. Both tabs open -> lock triggers in Tab 1 -> BOTH tabs lock with a visible clickable
 *     prompt -> unlock in Tab 1 -> Tab 2 auto-unlocks within 1s without reload.
 *  3. Stalled session hydration and stalled lock-status check (>4s) -> interactive recovery
 *     cards with Retry and Sign out instead of a dead-end skeleton.
 *  4. rAF-starved tab (worst-case backgroundthrottling) -> unlock prompt still visible
 *     and clickable, PIN unlock still completes.
 */

const baseURL = process.env.APP_LOCK_E2E_BASE_URL ?? "http://localhost:3000";
const outDir = process.env.APP_LOCK_E2E_OUT ?? path.join(process.cwd(), "test-results", "app-lock-multitab-chromium");
fs.mkdirSync(outDir, { recursive: true });

const results = { baseURL, startedAt: new Date().toISOString(), checks: [], observations: {}, pass: true };

function addCheck(name, pass, details = {}) {
  results.checks.push({ name, pass, details });
  if (!pass) results.pass = false;
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${Object.keys(details).length ? ` ${JSON.stringify(details)}` : ""}`);
}

async function responseJson(route, body, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

function lease() {
  return new Date(Date.now() + 30 * 60 * 1000).toISOString();
}

/** Intercepts the App Lock lease endpoints with a controllable serverLocked flag. */
async function interceptLockApi(context, state) {
  await context.route("**/api/security/app-lock/status", async (route) => {
    state.statusCalls += 1;
    if (state.stallStatus) {
      await new Promise((resolve) => setTimeout(resolve, 12_000));
    }
    await responseJson(route, {
      required: true,
      enabled: true,
      unlocked: !state.serverLocked,
      locked: state.serverLocked,
      hasPaymentPin: true,
      expiresAt: state.serverLocked ? null : lease(),
      methods: { pin: true, passkey: false, totp: false },
    });
  });
  await context.route("**/api/security/app-lock/lock", async (route) => {
    state.serverLocked = true;
    await responseJson(route, { locked: true });
  });
  await context.route("**/api/security/app-lock/extend", async (route) => {
    await responseJson(
      route,
      state.serverLocked ? { error: { code: "UNAUTHORIZED", message: "Unlock required" } } : { unlocked: true, expiresAt: lease() },
      state.serverLocked ? 401 : 200,
    );
  });
  await context.route("**/api/security/app-lock/verify", async (route) => {
    state.serverLocked = false;
    await responseJson(route, { unlocked: true, expiresAt: lease() });
  });
}

async function gateProbe(page) {
  return page.evaluate(() => {
    const gate = document.querySelector('[data-testid="app-lock-gate"]');
    const dialog = document.querySelector('[data-testid="app-lock-gate"] [role="dialog"]');
    const boot = document.querySelector('[data-testid="fazer-boot"]');
    const aside = document.querySelector("aside");
    const recovery = document.querySelector('[data-testid="app-lock-recovery"], [data-testid="session-hydration-recovery"]');
    let dialogHit = null;
    if (dialog) {
      const rect = dialog.getBoundingClientRect();
      const cx = Math.min(Math.max(rect.x + rect.width / 2, 2), window.innerWidth - 2);
      const cy = Math.min(Math.max(rect.y + rect.height / 2, 2), window.innerHeight - 2);
      const el = document.elementFromPoint(cx, cy);
      dialogHit = {
        rect: { y: Math.round(rect.y), bottom: Math.round(rect.bottom), height: Math.round(rect.height) },
        viewportH: window.innerHeight,
        inDialog: el ? dialog.contains(el) : false,
        hitTag: el?.tagName ?? null,
      };
    }
    return {
      gatePresent: Boolean(gate),
      dialogPresent: Boolean(dialog),
      bootPresent: Boolean(boot),
      asidePresent: Boolean(aside),
      recoveryPresent: Boolean(recovery),
      recoveryTestId: recovery?.getAttribute("data-testid") ?? null,
      dialogHit,
    };
  });
}

async function pinDigitHitTest(page, digit) {
  const button = page.locator('[data-testid="app-lock-gate"]').getByRole("button", { name: digit, exact: true });
  const box = await button.boundingBox().catch(() => null);
  if (!box) return { found: false };
  return page.evaluate(
    ({ x, y, digitText }) => {
      const el = document.elementFromPoint(x, y);
      return {
        found: true,
        hitText: (el?.innerText || "").slice(0, 12),
        hitIsDigit: (el?.innerText || "").trim() === digitText || Boolean(el?.closest("button")?.innerText.trim() === digitText),
      };
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2, digitText: digit },
  );
}

async function enterPin(page, pin) {
  for (const digit of pin) {
    await page.locator('[data-testid="app-lock-gate"]').getByRole("button", { name: digit, exact: true }).click();
  }
}

async function main() {
  const health = await fetch(`${baseURL}/sign-in`, { method: "HEAD" }).catch(() => null);
  if (!health || !health.ok) {
    throw new Error(`No reachable app server at ${baseURL}. Start it with DOTS_API_MOCKS=1 pnpm dev.`);
  }

  const browser = await chromium.launch({ headless: true });

  // ---------- Scenario 1: Tab 1 unlocked -> Tab 2 hydrates into the interactive dashboard ----------
  {
    const state = { serverLocked: false, statusCalls: 0, stallStatus: false };
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
    await context.addCookies([{ name: "fazer_mock_session", value: "ready", url: baseURL }]);
    await interceptLockApi(context, state);

    const tab1 = await context.newPage();
    await tab1.goto("/wallet", { waitUntil: "domcontentloaded" });
    await tab1.locator("aside").first().waitFor({ state: "visible", timeout: 20_000 }).catch(() => null);
    await tab1.waitForTimeout(1_000);
    const probe1 = await gateProbe(tab1);

    const tab2 = await context.newPage();
    const t0 = Date.now();
    await tab2.goto("/send", { waitUntil: "domcontentloaded" });
    await tab2.locator("aside").first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => null);
    const hydrateMs = Date.now() - t0;
    await tab2.waitForTimeout(750);
    const probe2 = await gateProbe(tab2);
    results.observations.scenario1 = { probe1, probe2, hydrateMs };
    addCheck("S1: tab1 interactive and unlocked", probe1.asidePresent && !probe1.gatePresent, { probe1 });
    addCheck("S1: tab2 hydrates into interactive dashboard, never stuck on skeleton", probe2.asidePresent && !probe2.gatePresent && !probe2.bootPresent, {
      hydrateMs,
      probe2,
    });
    await tab2.screenshot({ path: path.join(outDir, "s1-tab2-dashboard.png") });
    await context.close();
  }

  // ---------- Scenario 2: lock propagates to both tabs, unlock in tab1 auto-unlocks tab2 <1s ----------
  {
    const state = { serverLocked: false, statusCalls: 0, stallStatus: false };
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
    await context.addCookies([{ name: "fazer_mock_session", value: "ready", url: baseURL }]);
    await interceptLockApi(context, state);

    const tab1 = await context.newPage();
    await tab1.clock.install();
    await tab1.goto("/wallet", { waitUntil: "domcontentloaded" });
    await tab1.locator("aside").first().waitFor({ state: "visible", timeout: 20_000 }).catch(() => null);

    const tab2 = await context.newPage();
    await tab2.goto("/wallet", { waitUntil: "domcontentloaded" });
    await tab2.locator("aside").first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => null);
    await tab1.waitForTimeout(500);

    // Trigger the inactivity lock in tab1 by advancing its real timer clock through 30 minutes.
    await tab1.clock.fastForward(30 * 60 * 1000 + 2_000);
    await tab1.waitForTimeout(1_000);
    // Allow the cross-tab broadcast to land in tab2 (real-time, no reload).
    let lockPropMs = null;
    const lt0 = Date.now();
    for (let i = 0; i < 60; i += 1) {
      const probe = await gateProbe(tab2);
      if (probe.gatePresent && probe.dialogPresent) { lockPropMs = Date.now() - lt0 + 1000; break; }
      await tab2.waitForTimeout(50);
    }
    const locked1 = await gateProbe(tab1);
    const locked2 = await gateProbe(tab2);
    results.observations.scenario2Locked = { locked1, locked2, lockPropMs };

    addCheck("S2: inactivity lock in tab1 shows gate with visible dialog in tab1", locked1.gatePresent && locked1.dialogPresent && locked1.dialogHit?.inDialog === true, {
      locked1,
    });
    addCheck("S2: lock propagates to tab2 with visible dialog above the blurred skeleton", locked2.gatePresent && locked2.dialogPresent && locked2.dialogHit?.inDialog === true, {
      lockPropMs,
      locked2,
    });
    const digitHit1 = await pinDigitHitTest(tab1, "5");
    const digitHit2 = await pinDigitHitTest(tab2, "5");
    addCheck("S2: PIN pad digit hit-testable through the overlay in BOTH tabs", digitHit1.hitIsDigit === true && digitHit2.hitIsDigit === true, { digitHit1, digitHit2 });
    await tab1.screenshot({ path: path.join(outDir, "s2-tab1-locked.png") });
    await tab2.screenshot({ path: path.join(outDir, "s2-tab2-locked.png") });

    // Unlock in tab1 with the real PIN pad; measure tab2 auto-unlock latency from the verify response.
    const verifySeen = tab1.waitForResponse((r) => r.url().includes("/api/security/app-lock/verify") && r.status() === 200, { timeout: 8_000 });
    await enterPin(tab1, "123456");
    await verifySeen.catch(() => null);
    const u0 = Date.now();
    let tab2UnlockMs = null;
    for (let i = 0; i < 100; i += 1) {
      const gone = await tab2.evaluate(() => !document.querySelector('[data-testid="app-lock-gate"]'));
      if (gone) { tab2UnlockMs = Date.now() - u0; break; }
      await tab2.waitForTimeout(25);
    }
    const unlocked2 = await gateProbe(tab2);
    results.observations.scenario2Unlock = { tab2UnlockMs, unlocked2 };
    addCheck("S2: unlock in tab1 auto-unlocks tab2 within 1s without reload", tab2UnlockMs !== null && tab2UnlockMs < 1_000, { tab2UnlockMs });
    addCheck("S2: tab2 interactive dashboard after auto-unlock", unlocked2.asidePresent && !unlocked2.gatePresent, { unlocked2 });
    await tab2.screenshot({ path: path.join(outDir, "s2-tab2-auto-unlocked.png") });
    await context.close();
  }

  // ---------- Scenario 3: stalled hydration -> recovery card with Retry + Sign out ----------
  {
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
    await context.addCookies([{ name: "fazer_mock_session", value: "ready", url: baseURL }]);
    // Stall /api/me for 12s: hydration can never resolve inside the 4s watchdog.
    await context.route("**/api/me", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 12_000));
      await responseJson(route, { error: { code: "UNAUTHORIZED", message: "Sign in to continue" } }, 401);
    });
    const page = await context.newPage();
    await page.goto("/wallet", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2_000);
    const early = await page.evaluate(() => ({
      boot: Boolean(document.querySelector('[data-testid="fazer-boot"]')),
      recovery: Boolean(document.querySelector('[data-testid="session-hydration-recovery"]')),
    }));
    await page.waitForTimeout(3_500);
    const probe = await gateProbe(page);
    const retryBtn = page.locator('[data-testid="session-hydration-recovery"]').getByRole("button", { name: /retry/i });
    const signOutBtn = page.locator('[data-testid="session-hydration-recovery"]').getByRole("button", { name: /sign out/i });
    const retryVisible = await retryBtn.isVisible().catch(() => false);
    const signOutVisible = await signOutBtn.isVisible().catch(() => false);
    results.observations.scenario3 = { early, probe, retryVisible, signOutVisible };
    addCheck("S3: first 2s of stalled hydration shows branded boot, not a dead end", early.boot === true, { early });
    addCheck("S3: stalled hydration >4s renders the recovery card", probe.recoveryPresent && probe.recoveryTestId === "session-hydration-recovery", { probe });
    addCheck("S3: recovery card exposes visible Retry and Sign out actions", retryVisible && signOutVisible, { retryVisible, signOutVisible });
    await page.screenshot({ path: path.join(outDir, "s3-hydration-recovery.png") });
    await context.close();
  }

  // ---------- Scenario 3b: stalled app-lock status check -> app-lock recovery card ----------
  {
    const state = { serverLocked: true, statusCalls: 0, stallStatus: true };
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
    await context.addCookies([{ name: "fazer_mock_session", value: "ready", url: baseURL }]);
    await interceptLockApi(context, state);
    const page = await context.newPage();
    await page.goto("/wallet", { waitUntil: "domcontentloaded" });
    // Wait past the 4s checking watchdog.
    await page.waitForTimeout(6_500);
    const probe = await gateProbe(page);
    const retryVisible = await page.locator('[data-testid="app-lock-recovery"]').getByRole("button", { name: /retry/i }).isVisible().catch(() => false);
    const signOutVisible = await page.locator('[data-testid="app-lock-recovery"]').getByRole("button", { name: /sign out/i }).isVisible().catch(() => false);
    results.observations.scenario3b = { probe, retryVisible, signOutVisible };
    addCheck("S3b: stalled lock-status check >4s renders the app-lock recovery card", probe.recoveryPresent && probe.recoveryTestId === "app-lock-recovery", { probe });
    addCheck("S3b: app-lock recovery card exposes visible Retry and Sign out actions", retryVisible && signOutVisible, { retryVisible, signOutVisible });
    await page.screenshot({ path: path.join(outDir, "s3b-app-lock-recovery.png") });
    await context.close();
  }

  // ---------- Scenario 3c: sign-out in one tab signs every tab out in real time ----------
  {
    const state = { serverLocked: true, statusCalls: 0, stallStatus: false };
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
    await context.addCookies([{ name: "fazer_mock_session", value: "ready", url: baseURL }]);
    await interceptLockApi(context, state);
    const tab1 = await context.newPage();
    await tab1.goto("/wallet", { waitUntil: "domcontentloaded" });
    await tab1.waitForTimeout(2_500);
    const tab2 = await context.newPage();
    await tab2.goto("/wallet", { waitUntil: "domcontentloaded" });
    await tab2.waitForTimeout(2_500);
    const lockedProbe = await gateProbe(tab2);
    // Sign out through the real lock-gate Sign out pill in tab1.
    const signOutBtn = tab1.locator('[data-testid="app-lock-gate"]').getByRole("button", { name: /sign out/i }).first();
    const canSignOut = await signOutBtn.isVisible().catch(() => false);
    const s0 = Date.now();
    let tab2SignOutMs = null;
    if (canSignOut) {
      await signOutBtn.click();
      for (let i = 0; i < 100; i += 1) {
        await tab2.waitForTimeout(100);
        const onSignIn = await tab2.evaluate(() => window.location.pathname.startsWith("/sign-in")).catch(() => false);
        if (onSignIn) { tab2SignOutMs = Date.now() - s0; break; }
      }
      // The measurement includes dev-server compile time for the full sign-out API chain
      // (logout + sign-out + /api/me revalidation + client navigation), so the bound is
      // generous - what matters is that tab2 lands on sign-in without any reload or input.
    }
    const tab2Settled = await tab2.evaluate(() => window.location.pathname).catch(() => "");
    results.observations.scenario3c = { lockedProbe, canSignOut, tab2SignOutMs, tab2Settled };
    addCheck("S3c: sign-out in tab1 propagates to tab2 in real time without reload", canSignOut && tab2SignOutMs !== null && tab2SignOutMs < 9_000 && tab2Settled.startsWith("/sign-in"), {
      canSignOut,
      tab2SignOutMs,
      tab2Settled,
    });
    await context.close();
  }

  // ---------- Scenario 4: rAF-starved tab still shows a clickable unlock prompt ----------
  {
    const state = { serverLocked: true, statusCalls: 0, stallStatus: false };
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
    await context.addCookies([{ name: "fazer_mock_session", value: "ready", url: baseURL }]);
    // Worst-case background-tab throttling: requestAnimationFrame never fires at all.
    await context.addInitScript(() => {
      window.requestAnimationFrame = () => 0;
      window.cancelAnimationFrame = () => {};
    });
    await interceptLockApi(context, state);
    const page = await context.newPage();
    await page.goto("/wallet", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4_000);
    const probe = await gateProbe(page);
    const digitHit = await pinDigitHitTest(page, "5");
    results.observations.scenario4 = { probe, digitHit };
    addCheck("S4: rAF-starved tab still mounts the unlock dialog inside the viewport", probe.dialogPresent && probe.dialogHit !== null && probe.dialogHit.rect.bottom <= probe.dialogHit.viewportH && probe.dialogHit.rect.y >= 0, {
      dialogHit: probe.dialogHit,
    });
    addCheck("S4: rAF-starved tab PIN digit is hit-testable", digitHit.hitIsDigit === true, { digitHit });
    // The PIN unlock must still complete end-to-end without any animation frame.
    await enterPin(page, "123456");
    await page.waitForTimeout(2_500);
    const after = await gateProbe(page);
    addCheck("S4: PIN unlock completes in an rAF-starved tab", !after.gatePresent && after.asidePresent, { after });
    await page.screenshot({ path: path.join(outDir, "s4-raf-starved-unlocked.png") });
    await context.close();
  }

  await browser.close();
}

try {
  await main();
} catch (error) {
  results.pass = false;
  results.fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(results.fatal);
} finally {
  results.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(outDir, "app-lock-multitab-results.json"), JSON.stringify(results, null, 2));
  console.log(`Wrote ${path.join(outDir, "app-lock-multitab-results.json")}`);
  if (!results.pass) process.exitCode = 1;
}
