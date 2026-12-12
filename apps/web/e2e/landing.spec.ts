import { expect, test, type Page } from "@playwright/test";

const FORBIDDEN_API = /\/api\/(wallet|notifications|gateway\/)/;
const APP_ROUTES = /^\/(wallet|send|bridge|vaults|gateway|chat|settings|claim|sign-in)(\/|$)/;

function trackRequests(page: Page) {
  const forbidden: string[] = [];
  const prefetches: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (FORBIDDEN_API.test(url.pathname)) forbidden.push(url.pathname);
    const headers = req.headers();
    const isRsc = url.searchParams.has("_rsc") || headers["rsc"] === "1" || headers["next-router-prefetch"] === "1";
    if (isRsc && APP_ROUTES.test(url.pathname)) prefetches.push(url.pathname);
  });
  return { forbidden, prefetches };
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const) {
  test.describe(`landing @phone ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("nav never overlaps hero copy, no overflow, zero app data or prefetch requests", async ({ page }) => {
      const requests = trackRequests(page);
      await page.goto("/");
      const h1 = page.getByRole("heading", { level: 1, name: "Money that moves like a message." });
      await expect(h1).toBeVisible();
      const header = await page.getByTestId("landing-header").boundingBox();
      const title = await h1.boundingBox();
      expect(header && title && header.y + header.height <= title.y).toBeTruthy();
      await expectNoHorizontalOverflow(page);

      for (const id of ["features", "security", "faq"]) {
        await page.locator(`#${id}`).scrollIntoViewIfNeeded();
        await expectNoHorizontalOverflow(page);
      }
      await page.waitForTimeout(800);
      expect(requests.forbidden).toEqual([]);
      expect(requests.prefetches).toEqual([]);
    });

    test("the security controls toggle cleanly in place", async ({ page }) => {
      await page.goto("/");
      await page.locator("#security").scrollIntoViewIfNeeded();
      await expect(page.getByText("3 of 3 active")).toBeVisible();
      await page.getByRole("switch", { name: "Toggle daily spend limit" }).click();
      await expect(page.getByText("2 of 3 active")).toBeVisible();
      expect(new URL(page.url()).pathname).toBe("/");
    });
  });
}

test("hero copy and devices settle fully visible with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const h1 = page.getByRole("heading", { level: 1 });
  await expect(h1).toHaveCSS("opacity", "1");
  await expect(page.getByRole("link", { name: "Launch Fazer" }).first()).toHaveCSS("opacity", "1");
});

test("captures landing screenshots for visual review", async ({ page }) => {
  test.skip(!process.env.LANDING_SHOTS, "Set LANDING_SHOTS=1 to capture review screenshots.");
  const dir = "test-results/landing-shots";
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    for (const vp of [
      { name: "desktop", width: 1440, height: 900 },
      { name: "mobile", width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/");
      await page.evaluate((s) => {
        document.documentElement.classList.toggle("dark", s === "dark");
        localStorage.setItem("theme", s);
      }, scheme);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1200);
      await page.screenshot({ path: `${dir}/${vp.name}-${scheme}-hero.png` });
      await page.evaluate(() => window.scrollTo(0, 620));
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${dir}/${vp.name}-${scheme}-devices.png` });
      await page.locator("#security").evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 40));
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${dir}/${vp.name}-${scheme}-security.png` });
    }
  }
});
