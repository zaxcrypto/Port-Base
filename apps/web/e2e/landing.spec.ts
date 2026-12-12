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

      for (const id of ["surfaces", "features", "security", "faq"]) {
        await page.locator(`#${id}`).scrollIntoViewIfNeeded();
        await expectNoHorizontalOverflow(page);
      }
      await page.waitForTimeout(800);
      expect(requests.forbidden).toEqual([]);
      expect(requests.prefetches).toEqual([]);
    });

    test("the interactive phone demo runs live Fazer UI: tabs, views, and a payment receipt in place", async ({ page }) => {
      await page.goto("/");
      await page.locator("#surfaces").scrollIntoViewIfNeeded();
      await page.getByTestId("surface-telegram").click();
      const phone = page.getByTestId("iphone-mockup-tma");
      await expect(phone).toBeVisible();

      await phone.getByTestId("demo-tab-activity").click();
      await expect(phone.getByTestId("demo-activity-list")).toBeVisible();
      await expect(phone.getByText("@ravi.eth")).toBeVisible();

      await phone.getByTestId("demo-nav-bridge").click();
      await expect(phone.getByText("You'll receive")).toBeVisible();

      await phone.getByTestId("demo-nav-send").click();
      await phone.getByTestId("demo-preset-25").click();
      await phone.getByTestId("demo-review").click();
      await phone.getByTestId("demo-pay").click();
      await expect(phone.getByTestId("demo-receipt")).toBeVisible();
      await expect(phone.getByText("25 USDC sent")).toBeVisible();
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

test("the extension demo opens the Side Panel from the profile Pay button", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator("#surfaces").scrollIntoViewIfNeeded();
  await page.getByTestId("surface-extension").click();
  const browser = page.getByTestId("extension-mockup");
  await expect(browser).toBeVisible();
  await browser.getByTestId("demo-extension-pay").click();
  await expect(browser.getByTestId("demo-extension")).toBeVisible();
  await browser.getByTestId("demo-review").click();
  await browser.getByTestId("demo-pay").click();
  await expect(browser.getByTestId("demo-receipt")).toBeVisible();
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
      for (const s of ["web", "extension", "telegram"] as const) {
        await page.locator("#surfaces").scrollIntoViewIfNeeded();
        await page.getByTestId(`surface-${s}`).click();
        await page.waitForTimeout(700);
        await page.getByTestId(`surface-${s}`).evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 100));
        await page.screenshot({ path: `${dir}/${vp.name}-${scheme}-surface-${s}.png` });
      }
      await page.locator("#security").evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 40));
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${dir}/${vp.name}-${scheme}-security.png` });
    }
  }
});
