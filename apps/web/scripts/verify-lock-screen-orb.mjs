import { chromium } from "@playwright/test";

/** Visual verification for the compact lock screen: orb, footer, sign-out routing. */
const baseURL = process.env.LOCK_E2E_BASE_URL ?? "http://localhost:3001";
const out = process.env.LOCK_SHOT ?? "test-results/lock-screen.png";

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});
await context.addCookies([{ name: "fazer_mock_session", value: "ready", url: baseURL }]);

// Force the app-lock lease endpoints to report locked so the gate renders the lock screen.
await context.route("**/api/security/app-lock/status", (route) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      required: true,
      enabled: true,
      unlocked: false,
      locked: true,
      hasPaymentPin: true,
      expiresAt: null,
      methods: { passkey: true, pin: true, totp: false },
    }),
  }),
);

const page = await context.newPage();
page.on("pageerror", (err) => console.log("PAGEERROR", String(err).slice(0, 200)));
await page.goto(`${baseURL}/wallet`, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(9000);

const probe = await page.evaluate(() => {
  const text = document.body.innerText;
  const orbHost = document.querySelector('[aria-hidden="true"].pointer-events-none.relative.select-none');
  const orbEyes = orbHost ? orbHost.querySelectorAll("span").length : 0;
  const signoutLinks = Array.from(document.querySelectorAll('a[href="/settings"][target="_blank"]')).length;
  const signoutButtons = Array.from(document.querySelectorAll("button")).filter((b) => (b.innerText || "").includes("Sign out")).length;
  return {
    hasWelcomeBack: text.includes("Welcome back"),
    hasForgotPin: text.includes("Forgot PIN"),
    hasPasskey: text.includes("Verify with Passkey"),
    hasUsePin: text.includes("Use 6-Digit PIN"),
    hasUnlockSubtitle: text.includes("Unlock your wallet"),
    orbPresent: Boolean(orbHost),
    orbEyes,
    signoutLinks,
    signoutButtons,
  };
});
console.log("PROBE", JSON.stringify(probe));

// Gaze tracking: move the pointer and confirm the eye container transform changes.
const gaze = await page.evaluate(async () => {
  const host = document.querySelector('[aria-hidden="true"].pointer-events-none.relative.select-none > div > div');
  if (!host) return { found: false };
  const before = getComputedStyle(host).transform;
  const cx = 60, cy = 120;
  for (let i = 0; i < 12; i += 1) {
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: cx + i * 20, clientY: cy + i * 10, bubbles: true }));
    await new Promise((r) => requestAnimationFrame(r));
  }
  await new Promise((r) => setTimeout(r, 150));
  return { found: true, before, after: getComputedStyle(host).transform };
});
console.log("GAZE", JSON.stringify(gaze));

await page.screenshot({ path: out });
console.log("SHOT", out);
await browser.close();
