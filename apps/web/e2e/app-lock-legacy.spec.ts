import { expect, test } from "@playwright/test";

/**
 * Telegram Mini App + App Lock fail-closed for an account whose only knowledge credential is a
 * legacy Security Password (no 6-digit PIN yet). Before the arming fix the server reported
 * `required: false` for such accounts, so TMA flashed "Create your PIN" and fell straight into Home.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test.beforeEach(async ({ page }) => {
  await page.context().addCookies([
    { name: "fazer_mock_session", value: "ready", domain: "localhost", path: "/" },
    { name: "fazer_mock_app_lock", value: "legacy", domain: "localhost", path: "/" },
  ]);
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.TelegramWebviewProxy = { postEvent() {} };
    w.Telegram = { WebApp: { initData: "", initDataUnsafe: {}, ready() {}, expand() {}, onEvent() {}, offEvent() {} } };
  });
});

test("TMA legacy-password account stays locked, never offers bare PIN creation, unlocks via upgrade @phone", async ({ page }) => {
  await page.goto("/wallet");
  const gate = page.getByTestId("app-lock-gate");
  await expect(gate).toHaveCount(1);
  await expect(page.getByLabel("Security Password")).toBeVisible();
  await expect(page.getByText("Create your PIN")).toHaveCount(0);
  await expect(page.getByText("Upgrade to a PIN")).toBeVisible();

  // Telegram WebView focus / visibility / SDK events must never dismiss the gate.
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(1_500);
  await expect(gate).toHaveCount(1);
  await expect(page.getByText("Create your PIN")).toHaveCount(0);

  // Wrong password: the server refuses, the gate returns to the password step and stays locked.
  await page.getByLabel("Security Password").fill("wrong-pass");
  await page.getByRole("button", { name: "Continue" }).click();
  const pinInput = page.getByLabel("6-digit PIN");
  await pinInput.fill("482915");
  await pinInput.fill("482915");
  await expect(page.getByText("Incorrect Security Password.")).toBeVisible();
  await expect(gate).toHaveCount(1);

  // Correct password + new PIN twice upgrades the account and unlocks.
  await page.getByLabel("Security Password").fill("legacy-pass");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("6-digit PIN").fill("482915");
  await page.getByLabel("6-digit PIN").fill("482915");
  await expect(gate).toHaveCount(0, { timeout: 20_000 });
});
