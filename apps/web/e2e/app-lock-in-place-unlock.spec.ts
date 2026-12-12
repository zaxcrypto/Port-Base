import { expect, test } from "@playwright/test";

/**
 * Verifies that unlocking App Lock on Web (desktop) transitions smoothly in-place on /wallet
 * without redirecting through /unlock, without calling window.location.reload() or unloading
 * the document, and without flashing a blank screen.
 */
test("Web PIN unlock transitions in-place on /wallet with zero full-page reload", async ({ page }) => {
  await page.context().addCookies([
    { name: "fazer_mock_session", value: "ready", domain: "localhost", path: "/" },
    { name: "fazer_mock_app_lock", value: "locked", domain: "localhost", path: "/" },
  ]);

  const statusDone = page.waitForResponse((res) => res.url().includes("/api/security/app-lock/status") && res.status() === 200);
  await page.goto("/wallet");
  await statusDone;

  // Stays on /wallet (no redirect to /unlock) while locked, and mounts the lock gate with zero shell exposed.
  expect(new URL(page.url()).pathname).toBe("/wallet");
  const gate = page.getByTestId("app-lock-gate");
  await expect(gate).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Enter your 6-digit Payment PIN" })).toBeVisible();
  await expect(page.locator("[data-app-shell='true']")).toHaveCount(0);

  // Plant a JS sentinel + beforeunload detector + navigation entry count to prove no full reload occurs.
  const navCountBefore = await page.evaluate(() => {
    const w = window as unknown as { __fazerNoReloadSentinel?: string; __fazerUnloaded?: boolean };
    w.__fazerNoReloadSentinel = "alive-across-unlock";
    w.__fazerUnloaded = false;
    window.addEventListener("beforeunload", () => {
      w.__fazerUnloaded = true;
    });
    return performance.getEntriesByType("navigation").length;
  });

  // Unlock with 6-digit PIN via the desktop PinPad.
  for (const digit of "482915") {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }

  // Gate dismisses in-place and the protected AppShell renders on the exact same document.
  await expect(gate).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator("[data-app-shell='true']")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/wallet");

  const after = await page.evaluate(() => {
    const w = window as unknown as { __fazerNoReloadSentinel?: string; __fazerUnloaded?: boolean };
    return {
      sentinel: w.__fazerNoReloadSentinel ?? null,
      unloaded: w.__fazerUnloaded ?? false,
      navCount: performance.getEntriesByType("navigation").length,
    };
  });

  expect(after.sentinel).toBe("alive-across-unlock");
  expect(after.unloaded).toBe(false);
  expect(after.navCount).toBe(navCountBefore);
});
