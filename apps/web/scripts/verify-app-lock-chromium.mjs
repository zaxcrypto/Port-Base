import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

/**
 * Real headless-Chromium verification for the inactivity App Lock boundary.
 *
 * This harness uses the app's supported DOTS_API_MOCKS session fixture for identity, then
 * intercepts only the App Lock API lease endpoints. That interception is necessary because the
 * built-in mock deliberately reports App Lock as not required (see the status route). The UI,
 * inactivity timer, React rendering, hit testing, keyboard focus, navigation, PIN pad, and
 * unlock state transitions are all the real application code.
 */

const baseURL = process.env.APP_LOCK_E2E_BASE_URL ?? "http://localhost:3000";
const outDir = process.env.APP_LOCK_E2E_OUT ?? path.join(process.cwd(), "test-results", "app-lock-chromium");
fs.mkdirSync(outDir, { recursive: true });

const results = {
  baseURL,
  browser: "Chromium headless",
  startedAt: new Date().toISOString(),
  checks: [],
  observations: {},
  api: {},
  screenshots: {},
  pass: true,
};

function addCheck(name, pass, details = {}) {
  results.checks.push({ name, pass, details });
  if (!pass) results.pass = false;
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${Object.keys(details).length ? ` ${JSON.stringify(details)}` : ""}`);
}

async function responseJson(route, body, status = 200) {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function visibleCount(locator) {
  const count = await locator.count();
  let visible = 0;
  for (let i = 0; i < count; i += 1) {
    if (await locator.nth(i).isVisible().catch(() => false)) visible += 1;
  }
  return { count, visible };
}

async function center(locator) {
  const box = await locator.boundingBox();
  return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width, height: box.height } : null;
}

async function hitTest(page, point) {
  if (!point) return null;
  return page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    if (!(el instanceof HTMLElement)) return null;
    const labelled = el.closest("[data-testid], aside, main, nav, a, button, section");
    return {
      tag: el.tagName.toLowerCase(),
      text: (el.innerText || el.getAttribute("aria-label") || "").slice(0, 120),
      testId: el.closest("[data-testid]")?.getAttribute("data-testid") ?? null,
      closest: labelled ? labelled.tagName.toLowerCase() : null,
      outer: el.outerHTML.slice(0, 240),
    };
  }, point);
}

async function focusSample(page, presses = 24) {
  const seen = [];
  for (let i = 0; i < presses; i += 1) {
    await page.keyboard.press("Tab");
    const item = await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return null;
      return {
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || "").slice(0, 80),
        testId: el.closest("[data-testid]")?.getAttribute("data-testid") ?? null,
      };
    });
    if (item) seen.push(item);
  }
  return seen;
}

async function snapshotDomState(page) {
  const asideButtons = page.locator("aside button");
  const settings = page.locator("aside").getByRole("button", { name: "Settings", exact: true });
  const send = page.locator("aside").getByRole("button", { name: "Send", exact: true });
  const portfolio = page.locator("aside").getByRole("button", { name: "Portfolio", exact: true });
  const overlay = page.locator('[data-testid="app-lock-gate"]');
  const prompt = page.getByLabel("Verify your identity");
  return {
    url: page.url(),
    shellCount: await page.locator('[data-app-shell="true"]').count(),
    railNavCount: await page.locator("nav").count(),
    asideCount: await page.locator("aside").count(),
    asideButtonCount: await asideButtons.count(),
    settings: await visibleCount(settings),
    send: await visibleCount(send),
    portfolio: await visibleCount(portfolio),
    promoLinks: await visibleCount(page.locator('aside a[href="/bridge"], aside a[href="/vaults"]')),
    overlay: await visibleCount(overlay),
    prompt: await visibleCount(prompt),
    pinPadCount: await page.locator("[data-pin-pad]").count(),
  };
}

async function main() {
  const health = await fetch(`${baseURL}/sign-in`, { method: "HEAD" }).catch(() => null);
  if (!health || !health.ok) {
    throw new Error(`No reachable app server at ${baseURL}. Start it with DOTS_API_MOCKS=1 pnpm dev.`);
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: "light",
  });
  await context.addCookies([{ name: "fazer_mock_session", value: "ready", url: baseURL }]);

  const api = { status: 0, lock: 0, extend: 0, verify: 0 };
  let serverLocked = false;
  const lease = () => new Date(Date.now() + 30 * 60 * 1000).toISOString();

  await context.route("**/api/security/app-lock/status", async (route) => {
    api.status += 1;
    await responseJson(route, {
      required: true,
      enabled: true,
      unlocked: !serverLocked,
      locked: serverLocked,
      hasPaymentPin: true,
      expiresAt: serverLocked ? null : lease(),
      methods: { pin: true, passkey: false, totp: false },
    });
  });
  await context.route("**/api/security/app-lock/lock", async (route) => {
    api.lock += 1;
    serverLocked = true;
    await responseJson(route, { locked: true });
  });
  await context.route("**/api/security/app-lock/extend", async (route) => {
    api.extend += 1;
    await responseJson(route, serverLocked
      ? { error: { code: "UNAUTHORIZED", message: "Unlock required" } }
      : { unlocked: true, expiresAt: lease() }, serverLocked ? 401 : 200);
  });
  await context.route("**/api/security/app-lock/verify", async (route) => {
    api.verify += 1;
    serverLocked = false;
    await responseJson(route, { unlocked: true, expiresAt: lease() });
  });

  const page = await context.newPage();
  await page.clock.install();
  await page.goto("/wallet", { waitUntil: "domcontentloaded" });

  const asideSettings = page.locator("aside").getByRole("button", { name: "Settings", exact: true });
  const asideSend = page.locator("aside").getByRole("button", { name: "Send", exact: true });
  const asidePortfolio = page.locator("aside").getByRole("button", { name: "Portfolio", exact: true });
  await asideSettings.waitFor({ state: "visible", timeout: 20_000 });
  await asideSend.waitFor({ state: "visible", timeout: 5_000 });
  await asidePortfolio.waitFor({ state: "visible", timeout: 5_000 });

  const baseline = await snapshotDomState(page);
  const hitPoints = {
    settings: await center(asideSettings),
    send: await center(asideSend),
    portfolio: await center(asidePortfolio),
    promo: await center(page.locator('aside a[href="/bridge"], aside a[href="/vaults"]').first()),
    centerFeed: { x: 720, y: 450 },
    rightRail: { x: 1270, y: 180 },
  };
  results.observations.baseline = baseline;
  results.observations.hitPoints = hitPoints;
  addCheck("baseline unlocked shell is visible", baseline.asideCount > 0 && baseline.settings.visible > 0, baseline);
  await page.screenshot({ path: path.join(outDir, "01-unlocked.png"), fullPage: false });
  results.screenshots.unlocked = "01-unlocked.png";

  // Advance the browser's real timer clock through the exact 30-minute inactivity window.
  await page.clock.fastForward(30 * 60 * 1000 + 1_000);
  await page.waitForTimeout(500);

  const locked = await snapshotDomState(page);
  results.observations.afterInactivity = locked;
  await page.screenshot({ path: path.join(outDir, "02-inactivity-locked.png"), fullPage: false });
  results.screenshots.inactivityLocked = "02-inactivity-locked.png";

  addCheck("inactivity lock renders the unlock overlay", locked.overlay.visible > 0, { overlay: locked.overlay });
  addCheck("inactivity lock renders the verification prompt", locked.prompt.visible > 0, { prompt: locked.prompt });
  addCheck("locked shell chrome is not rendered", locked.shellCount === 0 && locked.asideCount === 0 && locked.railNavCount === 0, {
    shellCount: locked.shellCount,
    asideCount: locked.asideCount,
    railNavCount: locked.railNavCount,
  });
  addCheck("locked quick actions are absent from the accessibility tree", locked.settings.visible === 0 && locked.send.visible === 0 && locked.portfolio.visible === 0, {
    settings: locked.settings,
    send: locked.send,
    portfolio: locked.portfolio,
  });
  addCheck("locked promo links are absent from the accessibility tree", locked.promoLinks.visible === 0, locked.promoLinks);

  const hits = {};
  for (const [name, point] of Object.entries(hitPoints)) hits[name] = await hitTest(page, point);
  results.observations.lockedHitTests = hits;
  const hitEscape = Object.values(hits).some((hit) => hit && /settings|send|portfolio|bridge|vault|explore/i.test(hit.text));
  addCheck("hit tests at former shell-control positions cannot reach shell controls", !hitEscape, hits);

  const beforeClickUrl = page.url();
  for (const point of [hitPoints.settings, hitPoints.send, hitPoints.portfolio, hitPoints.promo].filter(Boolean)) {
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(100);
  }
  const afterClicks = await snapshotDomState(page);
  addCheck("pointer clicks at former shell-control positions do not open shell UI or navigate", page.url() === beforeClickUrl && afterClicks.shellCount === 0 && afterClicks.asideCount === 0, {
    beforeClickUrl,
    afterClickUrl: page.url(),
    shellCount: afterClicks.shellCount,
    asideCount: afterClicks.asideCount,
  });

  const focus = await focusSample(page);
  results.observations.lockedTabFocus = focus;
  const focusedShellControl = focus.filter((item) => /^(settings|send|portfolio)$/i.test(item.text.trim()));
  addCheck("keyboard Tab never focuses Settings, Send, or Portfolio while locked", focusedShellControl.length === 0, { focusedShellControl, sampleSize: focus.length });

  const navigationResults = [];
  for (const target of ["/send", "/settings", "/portfolio"]) {
    await page.evaluate((path) => window.history.pushState({}, "", path), target);
    await page.waitForTimeout(700);
    const state = await snapshotDomState(page);
    navigationResults.push({ target, url: page.url(), overlayVisible: state.overlay.visible, promptVisible: state.prompt.visible, shellCount: state.shellCount, asideCount: state.asideCount });
  }
  results.observations.lockedNavigation = navigationResults;
  addCheck("client-side navigation while locked keeps the prompt and never exposes shell chrome", navigationResults.every((r) => r.overlayVisible > 0 && r.promptVisible > 0 && r.shellCount === 0 && r.asideCount === 0), navigationResults);

  // Complete the canonical PIN unlock through the real PinPad buttons.
  await page.evaluate(() => window.history.pushState({}, "", "/wallet"));
  await page.waitForTimeout(250);
  for (const digit of "123456") {
    await page.locator('[data-testid="app-lock-gate"]').getByRole("button", { name: digit, exact: true }).click();
  }
  await page.waitForResponse((response) => response.url().includes("/api/security/app-lock/verify") && response.status() === 200, { timeout: 5_000 }).catch(() => null);
  await asideSettings.waitFor({ state: "visible", timeout: 8_000 }).catch(() => null);
  await page.waitForTimeout(250);

  const unlocked = await snapshotDomState(page);
  results.observations.afterUnlock = unlocked;
  await page.screenshot({ path: path.join(outDir, "03-unlocked-restored.png"), fullPage: false });
  results.screenshots.unlockedRestored = "03-unlocked-restored.png";
  addCheck("canonical PIN unlock restores the normal shell", unlocked.overlay.visible === 0 && unlocked.shellCount > 0 && unlocked.asideCount > 0 && unlocked.settings.visible > 0, unlocked);

  results.api = api;
  addCheck("App Lock API lifecycle was exercised", api.status > 0 && api.lock > 0 && api.verify > 0, api);

  // The exact /call exemption must remain, but it must be an isolated call host rather than
  // a locked-device route into the interactive shell. Force a locked lease and shared state,
  // then load the exemption exactly as an extension accept flow or direct user navigation can.
  serverLocked = true;
  await page.evaluate(() => {
    window.localStorage.setItem("fazer:app_lock_state", JSON.stringify({
      locked: true,
      lastActiveAt: Date.now(),
      updatedAt: Date.now(),
      userId: "usr_mock",
    }));
  });
  await page.goto("/call", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1_200);
  const lockedCall = await snapshotDomState(page);
  const callRailHit = await hitTest(page, { x: 1270, y: 180 });
  results.observations.lockedCallExactExemption = { ...lockedCall, callRailHit };
  await page.screenshot({ path: path.join(outDir, "04-call-exemption-isolated.png"), fullPage: false });
  results.screenshots.callExemptionIsolated = "04-call-exemption-isolated.png";
  addCheck("exact /call exemption stays isolated without shell chrome or an App Lock prompt", lockedCall.shellCount === 0 && lockedCall.asideCount === 0 && lockedCall.overlay.visible === 0 && lockedCall.prompt.visible === 0, lockedCall);
  addCheck("hit test in the right-rail region on /call cannot reach a shell control", !callRailHit || !/settings|send|portfolio|bridge|vault|explore/i.test(callRailHit.text), callRailHit ?? { hit: null });

  const beforeCallClickUrl = page.url();
  await page.mouse.click(1270, 180);
  await page.waitForTimeout(250);
  const afterCallClick = await snapshotDomState(page);
  addCheck("clicking the right-rail region on /call opens no shell UI", page.url() === beforeCallClickUrl && afterCallClick.shellCount === 0 && afterCallClick.asideCount === 0, {
    beforeCallClickUrl,
    afterClickUrl: page.url(),
    shellCount: afterCallClick.shellCount,
    asideCount: afterCallClick.asideCount,
  });

  await page.evaluate(() => window.history.pushState({}, "", "/settings"));
  await page.waitForTimeout(1_200);
  const afterCallToSettings = await snapshotDomState(page);
  results.observations.lockedNavigationFromCall = afterCallToSettings;
  addCheck("leaving /call for /settings immediately restores the locked gate", afterCallToSettings.overlay.visible > 0 && afterCallToSettings.prompt.visible > 0 && afterCallToSettings.shellCount === 0 && afterCallToSettings.asideCount === 0, afterCallToSettings);

  await page.evaluate(() => window.history.pushState({}, "", "/callx"));
  await page.waitForTimeout(700);
  const nonExactCallPath = await snapshotDomState(page);
  results.observations.nonExactCallPath = nonExactCallPath;
  addCheck("similar non-exempt /callx path remains behind App Lock", nonExactCallPath.overlay.visible > 0 && nonExactCallPath.prompt.visible > 0, {
    url: nonExactCallPath.url,
    overlay: nonExactCallPath.overlay,
    prompt: nonExactCallPath.prompt,
  });

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1_200);
  const freshLockedLoad = await snapshotDomState(page);
  results.observations.freshLockedPageLoad = freshLockedLoad;
  await page.screenshot({ path: path.join(outDir, "05-fresh-load-locked.png"), fullPage: false });
  results.screenshots.freshLockedPageLoad = "05-fresh-load-locked.png";
  addCheck("fresh page load into a locked lease renders only the lock gate", freshLockedLoad.overlay.visible > 0 && freshLockedLoad.prompt.visible > 0 && freshLockedLoad.shellCount === 0 && freshLockedLoad.asideCount === 0 && freshLockedLoad.railNavCount === 0, freshLockedLoad);

  await page.goto("/call/mic-permission?callId=fixture", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1_000);
  const micPermission = await snapshotDomState(page);
  results.observations.lockedMicPermissionExactExemption = micPermission;
  addCheck("exact /call/mic-permission exemption remains isolated and unlocked by design", micPermission.shellCount === 0 && micPermission.asideCount === 0 && micPermission.overlay.visible === 0 && micPermission.prompt.visible === 0, {
    url: micPermission.url,
    shellCount: micPermission.shellCount,
    asideCount: micPermission.asideCount,
    overlay: micPermission.overlay,
    prompt: micPermission.prompt,
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1_200);
  const mobileLocked = await snapshotDomState(page);
  const mobileBottomNavHit = await hitTest(page, { x: 195, y: 812 });
  results.observations.mobileLockedPageLoad = { ...mobileLocked, mobileBottomNavHit };
  await page.screenshot({ path: path.join(outDir, "06-mobile-fresh-load-locked.png"), fullPage: false });
  results.screenshots.mobileLockedPageLoad = "06-mobile-fresh-load-locked.png";
  addCheck("mobile fresh page load into a locked lease renders only the lock gate", mobileLocked.overlay.visible > 0 && mobileLocked.prompt.visible > 0 && mobileLocked.shellCount === 0 && mobileLocked.railNavCount === 0, {
    url: mobileLocked.url,
    shellCount: mobileLocked.shellCount,
    railNavCount: mobileLocked.railNavCount,
    overlay: mobileLocked.overlay,
    prompt: mobileLocked.prompt,
  });
  addCheck("mobile bottom-navigation hit test cannot reach a shell control", !mobileBottomNavHit || !/wallet|send|activity|more|settings/i.test(mobileBottomNavHit.text), mobileBottomNavHit ?? { hit: null });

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
  fs.writeFileSync(path.join(outDir, "app-lock-results.json"), JSON.stringify(results, null, 2));
  console.log(`Wrote ${path.join(outDir, "app-lock-results.json")}`);
  if (!results.pass) process.exitCode = 1;
}
