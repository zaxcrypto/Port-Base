import { chromium } from "@playwright/test";

// Regression: the normal web app must still enforce the App Lock on frame one, while only the
// embedded focused-pay wizard bypasses it. Also covers an X focused-pay control.
const baseURL = process.env.EMBED_E2E_BASE_URL ?? "http://localhost:3001";
let pass = true;
const check = (name, ok, details = {}) => {
  if (!ok) pass = false;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${Object.keys(details).length ? " " + JSON.stringify(details) : ""}`);
};

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await context.addCookies([
  { name: "fazer_mock_session", value: "ready", domain: "localhost", path: "/" },
  { name: "fazer_mock_app_lock", value: "locked", domain: "localhost", path: "/" },
]);

// 1. /wallet with a locked lease: the lock gate MUST engage.
const page = await context.newPage();
await page.goto(`${baseURL}/wallet`, { waitUntil: "domcontentloaded", timeout: 45000 });
await page.waitForTimeout(6000);
const walletText = await page.evaluate(() => document.body.innerText);
check("normal app /wallet still locks (PIN pad or lock UI visible)", /Welcome back|Payment PIN|Verify/i.test(walletText), { sample: walletText.slice(0, 120) });
await page.close();

// 2. X focused pay control: same bypass as before the change.
const page2 = await context.newPage();
await page2.goto(`${baseURL}/panel?modal=1&platform=x&to=jack`, { waitUntil: "domcontentloaded", timeout: 45000 });
await page2.waitForTimeout(5500);
const xText = await page2.evaluate(() => document.body.innerText);
const xGate = await page2.locator('[data-testid="app-lock-gate"]').count();
check("x focused pay still bypasses lock", xGate === 0 && !/Welcome back/.test(xText));
check("x pill resolves as before", /Paying @jack/i.test(xText), { sample: xText.slice(0, 200) });
await page2.close();

// 3. GitHub focused pay control.
const page3 = await context.newPage();
await page3.goto(`${baseURL}/panel?modal=1&platform=github&to=octocat`, { waitUntil: "domcontentloaded", timeout: 45000 });
await page3.waitForTimeout(5500);
const ghText = await page3.evaluate(() => document.body.innerText);
const ghGate = await page3.locator('[data-testid="app-lock-gate"]').count();
check("github focused pay still bypasses lock", ghGate === 0 && !/Welcome back/.test(ghText));
check("github pill resolves as before", /Paying @octocat/i.test(ghText), { sample: ghText.slice(0, 200) });
await page3.close();

// 4. Google (email) focused pay from the Gmail button: same bypass, and the pill shows the bare email.
const page4 = await context.newPage();
await page4.goto(`${baseURL}/panel?modal=1&platform=google&to=${encodeURIComponent("yashar@encode.club")}`, { waitUntil: "domcontentloaded", timeout: 45000 });
await page4.waitForTimeout(5500);
const googleText = await page4.evaluate(() => document.body.innerText);
const googleGate = await page4.locator('[data-testid="app-lock-gate"]').count();
check("google focused pay bypasses lock", googleGate === 0 && !/Welcome back/.test(googleText));
check("google pill shows the bare email without a doubled @", /Paying yashar@encode\.club/i.test(googleText) && !/Paying @@/.test(googleText), { sample: googleText.slice(0, 200) });
await page4.close();

// 5. Telegram focused pay: the universality proof. No per-platform code ever whitelisted telegram,
// so if it bypasses the lock here, any platform added to PLATFORMS tomorrow does too.
const page5 = await context.newPage();
await page5.goto(`${baseURL}/panel?modal=1&platform=telegram&to=803511102`, { waitUntil: "domcontentloaded", timeout: 45000 });
await page5.waitForTimeout(5500);
const tgText = await page5.evaluate(() => document.body.innerText);
const tgGate = await page5.locator('[data-testid="app-lock-gate"]').count();
check("telegram focused pay bypasses lock universally", tgGate === 0 && !/Welcome back/.test(tgText), { sample: tgText.slice(0, 160) });
await page5.close();

await browser.close();
console.log(pass ? "ALL PASS" : "FAILURES PRESENT");
process.exit(pass ? 0 : 1);
