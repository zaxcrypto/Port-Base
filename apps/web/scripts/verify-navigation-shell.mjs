// Headless Chromium latency + shell-stability verification for instant navigation.
// Must run against a PRODUCTION server (`next build && next start`) because prefetching
// - the mechanism that makes loading.tsx skeletons instant - is disabled in dev.
//
// The test loads /wallet unthrottled so router prefetch can cache each route's instant
// loading state, then arms a 2s delay on /bridge and /vaults RSC/document requests to
// simulate slow server work, clicks the sidebar links, and asserts:
//   1. the middle column shows its route skeleton within 300ms of the click
//   2. the left nav rail and right quick-actions aside never unmount or skeletonize
import { chromium } from "@playwright/test";

const BASE = process.env.FAZER_TEST_BASE ?? "http://localhost:3001";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addCookies([
  { name: "fazer_mock_session", value: "ready", url: BASE },
  { name: "fazer_mock_app_lock", value: "unlocked", url: BASE },
]);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

await page.goto(`${BASE}/wallet`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("[data-app-shell]", { timeout: 20000 });
// Give router prefetch a quiet window to cache the routes' instant loading states
// before any throttling applies.
await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(1500);

// Arm the 2s slow-server simulation only after prefetch had its chance.
await page.route(/\/(bridge|vaults)(\?|#|$)/, async (route) => {
  await new Promise((r) => setTimeout(r, 2000));
  await route.continue();
});

await page.evaluate(() => {
  document.querySelector("nav")?.setAttribute("data-rail-mark", "persistent");
  document.querySelector("aside")?.setAttribute("data-aside-mark", "persistent");
});

for (const target of ["bridge", "vaults"]) {
  const t0 = Date.now();
  await page.click(`nav a[href="/${target}"]`);
  let skeletonAt = -1;
  let railsStable = true;
  for (let i = 0; i < 40; i++) {
    const state = await page.evaluate(() => ({
      skeleton: document.querySelector("[data-route-skeleton]") !== null,
      rail: document.querySelector("[data-rail-mark]") !== null,
      aside: document.querySelector("[data-aside-mark]") !== null,
    }));
    if (!state.rail || !state.aside) railsStable = false;
    if (state.skeleton && skeletonAt === -1) skeletonAt = Date.now() - t0;
    await new Promise((r) => setTimeout(r, 25));
  }

  check(`/${target}: middle skeleton appears within 300ms`, skeletonAt !== -1 && skeletonAt < 300, skeletonAt === -1 ? "never appeared" : `${skeletonAt}ms`);
  check(`/${target}: nav rail + quick actions stay mounted through transition`, railsStable);
  await page.waitForSelector("[data-route-skeleton]", { state: "detached", timeout: 9000 }).catch(() => {});
  await page.evaluate(() => {
    document.querySelector("nav")?.setAttribute("data-rail-mark", "persistent");
    document.querySelector("aside")?.setAttribute("data-aside-mark", "persistent");
  });
  await page.waitForTimeout(200);
}

check("no page errors during navigation", errors.length === 0, errors[0] ?? "");

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} PASS`);
process.exit(failed ? 1 : 0);
