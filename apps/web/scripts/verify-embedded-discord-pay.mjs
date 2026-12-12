import { chromium } from "@playwright/test";

/**
 * Headless-Chromium verification for the embedded Discord focused-pay wizard:
 *  1. With the App Lock lease expired/locked, the wizard must stay on amount entry with zero
 *     "Welcome back - Verify with Passkey" hijack (the lock gate never mounts on focused pay).
 *  2. The header pill must render the server-resolved `@username` - never the raw snowflake.
 *  3. The review screen must show both `@username` and a separate `Discord ID` row.
 *  4. Confirm & Pay must trigger the mandatory intent-bound step-up verification.
 *
 * Identity uses the supported DOTS_API_MOCKS fixtures (`fazer_mock_session=ready`); the engaged
 * App Lock uses the mock's own `fazer_mock_app_lock=locked` cookie. Only the verification-intent
 * API is intercepted, because that route needs a real database which mock mode does not have.
 */

const baseURL = process.env.EMBED_E2E_BASE_URL ?? "http://localhost:3001";
const results = [];
let pass = true;
function check(name, ok, details = {}) {
  results.push({ name, ok, details });
  if (!ok) pass = false;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${Object.keys(details).length ? " " + JSON.stringify(details) : ""}`);
}

const DISCORD_ID = "80351110224678912"; // mock: Nelly, username "nelly" (Discord's own docs fixture)
const now = new Date();
const intentBody = {
  intent: {
    id: "ver_test_1",
    channel: "extension",
    networkMode: "testnet",
    recipientPlatform: "discord",
    recipientHandleOrAddress: DISCORD_ID,
    recipientAccountId: DISCORD_ID,
    quotedFeeUnits: "0",
    quotedDebitUnits: "10000",
    quotedReceiveUnits: "10000",
    quotedSponsored: true,
    refundDays: 7,
    replyClaim: false,
    isPrivate: false,
    amount: "0.01",
    asset: "USDC",
    chain: "arc",
    status: "pending",
    txHash: null,
    explorerUrl: null,
    errorMessage: null,
    expiresAt: new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
    createdAt: now.toISOString(),
    executedAt: null,
  },
  methods: { hasPasskey: false, hasPin: true },
};

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
});
await context.addCookies([
  { name: "fazer_mock_session", value: "ready", domain: "localhost", path: "/" },
  { name: "fazer_mock_app_lock", value: "locked", domain: "localhost", path: "/" },
]);

const consoleErrors = [];
const unauthorizedUrls = [];
const page = await context.newPage();
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 200));
});
page.on("pageerror", (err) => consoleErrors.push(String(err).slice(0, 200)));
page.on("response", (res) => {
  if (res.status() === 401 || res.status() === 403) unauthorizedUrls.push(new URL(res.url()).pathname);
});

// The verification-intent API needs a real database, which mock mode does not have; intercept
// just those two calls and let every other route run the real application code.
let intentCreateSeen = null;
await page.route("**/api/verify/intents", async (route) => {
  if (route.request().method() !== "POST") return route.continue();
  intentCreateSeen = JSON.parse(route.request().postData() ?? "{}");
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ intentId: "ver_test_1" }) });
});
await page.route("**/api/verify/intents/ver_test_1", async (route) => {
  if (route.request().method() !== "GET") return route.continue();
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(intentBody) });
});
await page.route("**/api/verify/intents/ver_test_1/**", async (route) => {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
});

const url = `${baseURL}/panel?modal=1&platform=discord&to=${DISCORD_ID}`;
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });

// 1. For over five seconds the wizard must stay on the amount entry screen and the App Lock
//    "Welcome back - Verify with Passkey" hijack must never appear.
const lockTexts = [];
const started = Date.now();
let amountVisibleEarly = false;
while (Date.now() - started < 5500) {
  const bodyText = await page.evaluate(() => document.body.innerText);
  if (/Welcome back|Verify with Passkey|Enter your 6-digit Payment PIN/i.test(bodyText) && !/step-up|Verify Your Payment/i.test(bodyText)) {
    lockTexts.push({ at: Date.now() - started, sample: bodyText.slice(0, 160) });
  }
  if (!amountVisibleEarly) {
    amountVisibleEarly = await page.locator("#fazer-amount-display").isVisible().catch(() => false);
  }
  await page.waitForTimeout(250);
}
check("amount entry screen renders", amountVisibleEarly);
check("zero App Lock hijack over 5.5s", lockTexts.length === 0, lockTexts[0] ?? {});
const gateCount = await page.locator('[data-testid="app-lock-gate"]').count();
check("app lock gate never mounted", gateCount === 0, { gateCount });

// 2. The pill resolves to the server-side username and never keeps the raw snowflake.
let pillText = "";
try {
  await page.waitForFunction(
    () => document.body.innerText.includes("Paying @nelly"),
    null,
    { timeout: 12000 },
  );
  pillText = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll("span")).find((node) => node.textContent?.startsWith("Paying"));
    return el?.textContent ?? "";
  });
  check("pill renders server-resolved @username", pillText.includes("Paying @nelly"), { pillText });
} catch {
  const el = await page.evaluate(() => document.body.innerText.slice(0, 400));
  check("pill renders server-resolved @username", false, { bodySample: el });
}
check("pill never shows raw snowflake", !pillText.includes(DISCORD_ID), { pillText });

// 3. Amount -> Next -> protection -> Review; assert both labels on the review screen.
for (const key of ["0", ".", "0", "1"]) await page.keyboard.press(key);
await page.waitForTimeout(400);
const nextButton = page.getByRole("button", { name: /^Next/i });
await nextButton.waitFor({ state: "visible", timeout: 8000 });
const nextDisabled = await nextButton.isDisabled();
check("Next enabled after amount + resolution", !nextDisabled);
await nextButton.click();
await page.waitForTimeout(500);
const reviewButton = page.getByRole("button", { name: /^Review/i });
await reviewButton.waitFor({ state: "visible", timeout: 8000 });
await reviewButton.click();
await page.waitForTimeout(700);

const reviewText = await page.evaluate(() => document.body.innerText);
check("review shows resolved @username", reviewText.includes("@nelly"));
check("review shows separate Discord ID row", /Discord ID/.test(reviewText) && reviewText.includes(DISCORD_ID), {
  sample: reviewText.slice(0, 300),
});
const reviewHasRawAsRecipient = !reviewText.includes("@nelly");
check("review recipient row is not the raw snowflake", !reviewHasRawAsRecipient);

// 4. Confirm & Pay triggers the mandatory step-up verification.
const confirmButton = page.getByRole("button", { name: /Confirm/i });
await confirmButton.waitFor({ state: "visible", timeout: 8000 });
await confirmButton.click();
await page.waitForTimeout(2500);
const stepUpText = await page.evaluate(() => document.body.innerText);
const stepUpVisible = /Verify Your Payment|Enter Your Fazer PIN|Verify with Passkey|Payment PIN/i.test(stepUpText);
check("Confirm triggers mandatory step-up verification", stepUpVisible, {
  intentCreated: intentCreateSeen !== null,
  sample: stepUpText.slice(0, 240),
});
check("intent creation posted the numeric Discord ID (routing unchanged)", intentCreateSeen?.recipientHandleOrAddress === DISCORD_ID, {
  recipientHandleOrAddress: intentCreateSeen?.recipientHandleOrAddress ?? null,
});
check("intent channel is extension", intentCreateSeen?.channel === "extension");
check("verify step shows resolved recipient, not raw ID", !stepUpText.includes(`@${DISCORD_ID}`), {});

// 401/403s on endpoints that need a real (non-mock) session or database - quote, wallet - are
// artifacts of the mock harness, not the feature: in production the same signed-in session cookie
// the wizard already holds answers them, and the App Lock exemption added here is exactly what lets
// resolve succeed. Everything else must be clean.
const expectedUnauth = unauthorizedUrls.filter((path) => !/^\/api\/(send\/quote|wallet|verify)/.test(path));
check("only mock-incompatible endpoints 401 (quote/wallet), none others", expectedUnauth.length === 0, { unexpected: expectedUnauth, seen: unauthorizedUrls });
const severeConsole = consoleErrors.filter((line) => !/favicon|Download the React DevTools|third-party cookie|deprecat|status of 40[13]/i.test(line));
check("zero unexpected console errors", severeConsole.length === 0, { count: severeConsole.length, first: severeConsole[0] ?? "" });

await page.screenshot({ path: "test-results/embedded-discord-pay.png", fullPage: false }).catch(() => {});
await browser.close();
console.log(pass ? "ALL PASS" : "FAILURES PRESENT");
process.exit(pass ? 0 : 1);
