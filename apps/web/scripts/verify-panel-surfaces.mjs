import { chromium } from "@playwright/test";

// Smoke: the compact extension surfaces render cleanly after the Extension Mode overhaul.
// Outside an extension frame the side-panel header button and the extension settings group
// must stay hidden (they only exist inside chrome-extension frames), the bell must render,
// and no runtime errors may appear.
const baseURL = process.env.EMBED_E2E_BASE_URL ?? "http://localhost:3001";
let pass = true;
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`);
  if (!ok) pass = false;
};

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
await context.addCookies([
  { name: "fazer_mock_session", value: "ready", domain: "localhost", path: "/" },
]);

for (const surface of ["popup", "float"]) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  const consoleErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  await page.goto(`${baseURL}/panel?view=wallet&surface=${surface}`, { waitUntil: "networkidle", timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(2500);

  const bell = await page.locator('button[aria-label="Open notifications"]').count();
  check(`${surface}: notification bell renders in compact header`, bell === 1, `count=${bell}`);

  const panelButton = await page.locator('button[aria-label="Open in Side Panel"]').count();
  check(`${surface}: side panel button hidden outside extension frames`, panelButton === 0, `count=${panelButton}`);

  const unexpected = consoleErrors.filter((text) => !/401|403|423|Failed to load resource|fazer_mock|net::/i.test(text));
  check(`${surface}: zero unexpected console errors`, unexpected.length === 0, unexpected[0] ?? "");
  check(`${surface}: zero uncaught page errors`, errors.length === 0, errors[0] ?? "");
  await page.close();
}

// The panel settings view renders its grouped layout; the Extension group stays hidden without
// the extension's answer, and nothing crashes.
{
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.goto(`${baseURL}/panel?view=wallet&surface=popup`, { waitUntil: "networkidle", timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const settingsButton = page.locator('button:has-text("Settings"), [aria-label*="Settings"]').first();
  if (await settingsButton.count()) {
    await settingsButton.click().catch(() => {});
    await page.waitForTimeout(1200);
  }
  const bodyText = await page.locator("body").innerText();
  check("settings: no crash opening panel settings", errors.length === 0, errors[0] ?? "");
  check("settings: extension mode row hidden outside extension frames", !bodyText.includes("Extension Mode"));
  await page.close();
}

await browser.close();
console.log(pass ? "ALL PASS" : "FAILURES");
process.exit(pass ? 0 : 1);
