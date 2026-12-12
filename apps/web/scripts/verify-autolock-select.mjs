import { chromium } from "@playwright/test";

// Visual regression: the Auto-lock after picker must render Fazer's canonical curved Select menu
// (rounded card, curved items, check indicator), never the flat native OS dropdown.
const baseURL = process.env.EMBED_E2E_BASE_URL ?? "http://localhost:3001";
let pass = true;
const check = (name, ok, details = {}) => {
  if (!ok) pass = false;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${Object.keys(details).length ? " " + JSON.stringify(details) : ""}`);
};

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await context.addCookies([{ name: "fazer_mock_session", value: "ready", domain: "localhost", path: "/" }]);

const page = await context.newPage();
await page.goto(`${baseURL}/settings/security`, { waitUntil: "domcontentloaded", timeout: 45000 });
await page.waitForTimeout(5000);

// No native select element may remain on the page.
const nativeSelects = await page.locator("select").count();
check("zero native <select> elements on security settings", nativeSelects === 0, { count: nativeSelects });

// The trigger is the canonical pill.
const trigger = page.locator('[data-slot="select-trigger"][aria-label="Auto-lock after"]');
check("canonical select trigger present", (await trigger.count()) === 1);

if ((await trigger.count()) === 1) {
  await trigger.click();
  await page.waitForTimeout(900);
  const content = page.locator('[data-slot="select-content"]');
  check("dropdown content opens", (await content.count()) === 1);
  if ((await content.count()) === 1) {
    const box = await content.evaluate((el) => {
      const style = getComputedStyle(el);
      return { radius: style.borderRadius, text: el.innerText, items: el.querySelectorAll('[data-slot="select-item"]').length };
    });
    const radiusPx = parseFloat(box.radius);
    check("menu card is curved (radius >= 20px)", radiusPx >= 20, { radius: box.radius });
    check("all four durations listed", box.items === 4 && /30 mins/.test(box.text) && /5 hr/.test(box.text), { items: box.items });
    await page.screenshot({ path: "test-results/autolock-select-open.png" });
    // Pick 1 hr: the trigger updates.
    await page.locator('[data-slot="select-item"]', { hasText: "1 hr" }).first().click();
    await page.waitForTimeout(800);
    const triggerText = await trigger.innerText();
    check("selection updates the pill", /1 hr/.test(triggerText), { triggerText });
    await page.screenshot({ path: "test-results/autolock-select-picked.png" });
  }
}

const errors = [];
page.on("pageerror", (err) => errors.push(String(err)));
await browser.close();
console.log(pass ? "ALL PASS" : "FAILURES PRESENT");
process.exit(pass ? 0 : 1);
