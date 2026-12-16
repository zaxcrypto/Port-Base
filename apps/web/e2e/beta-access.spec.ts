import { expect, test, type Page } from "@playwright/test";
import { apiError, json, signedIn } from "./fakes";

/**
 * The private beta mainnet gate, end to end against the real Settings UI: testnet stays open for
 * everyone, while the mainnet toggle intercepts gated users with the invite-code wizard. The server
 * halves of this contract (PUT /api/settings/network-mode, POST /api/beta/verify) are faked here per
 * test like every other route without mock fixtures; the routes' own unit tests pin the real backend.
 */

const VALID_CODE = "fazer-test-beta-invite";

/**
 * A fake of the mainnet beta gate server contract. `granted` and the persisted mode live in the test
 * closure, so tests stay isolated with no server-side state. `hint: false` simulates a stale session
 * that never learned the user is gated, forcing the 403-and-revert path instead of the direct wizard.
 */
async function fakeBetaGate(page: Page, opts: { hint?: boolean; preGranted?: boolean } = {}) {
  let granted = opts.preGranted === true;
  let mode: "testnet" | "mainnet" = "testnet";
  const puts: string[] = [];
  const verifyAttempts: string[] = [];
  const hint = opts.hint !== false;

  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const gated = !granted && hint;
    await route.fulfill({ response, json: { ...body, ...(gated ? { betaRequired: true } : {}) } });
  });

  await page.route("**/api/settings/network-mode", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as { networkMode: "testnet" | "mainnet" };
      puts.push(body.networkMode);
      if (body.networkMode === "mainnet" && !granted) {
        return apiError(route, 403, "MAINNET_BETA_ACCESS_REQUIRED", "Mainnet is in private beta. Enter your invite code to unlock it.");
      }
      mode = body.networkMode;
      return json(route, 200, { networkMode: mode });
    }
    return json(route, 200, { networkMode: mode });
  });

  await page.route("**/api/beta/verify", async (route) => {
    const body = route.request().postDataJSON() as { code: string };
    verifyAttempts.push(body.code);
    if (granted) return json(route, 200, { ok: true });
    if (body.code.trim().toLowerCase() === VALID_CODE) {
      granted = true;
      return json(route, 200, { ok: true });
    }
    return apiError(route, 400, "BETA_CODE_INVALID", "That invite code is not valid");
  });

  return { puts, verifyAttempts };
}

test.describe("Private beta mainnet gate", () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  test("gated user redeems an invite code through the wizard and lands on mainnet @phone", async ({ page }) => {
    const gate = await fakeBetaGate(page);
    await page.goto("/settings");

    const toggle = page.getByRole("switch", { name: "Toggle Mainnet Mode" });
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();

    // The session hint opens the wizard directly: no doomed mainnet write is even attempted.
    await toggle.click();
    const wizard = page.getByTestId("beta-access-wizard");
    await expect(wizard).toBeVisible();
    await expect(wizard.getByText("Mainnet is in private beta. Enter your invite code to unlock it.")).toBeVisible();
    expect(gate.puts).toEqual([]);

    // An invalid code is rejected inline: the wizard stays open, no network-mode write happens.
    await wizard.getByLabel("Invite code").fill("wrong-code");
    await wizard.getByRole("button", { name: "Unlock Mainnet" }).click();
    await expect(wizard.getByText("That invite code is not valid. Check the code and try again.")).toBeVisible();
    await expect(wizard).toBeVisible();
    expect(gate.puts).toEqual([]);

    // A valid code redeems, the wizard closes, and the switch to mainnet completes.
    await wizard.getByLabel("Invite code").fill(VALID_CODE);
    await wizard.getByRole("button", { name: "Unlock Mainnet" }).click();
    await expect(wizard).toBeHidden();
    await expect(toggle).toBeChecked();
    expect(gate.puts).toEqual(["mainnet"]);
    expect(gate.verifyAttempts).toEqual(["wrong-code", VALID_CODE]);
  });

  test("cancelling the wizard leaves the toggle cleanly on testnet @phone", async ({ page }) => {
    const gate = await fakeBetaGate(page);
    await page.goto("/settings");

    const toggle = page.getByRole("switch", { name: "Toggle Mainnet Mode" });
    await expect(toggle).toBeVisible();
    await toggle.click();

    const wizard = page.getByTestId("beta-access-wizard");
    await expect(wizard).toBeVisible();
    await wizard.getByRole("button", { name: "Close" }).click();

    await expect(wizard).toBeHidden();
    await expect(toggle).not.toBeChecked();
    expect(gate.puts).toEqual([]);
    expect(gate.verifyAttempts).toEqual([]);
  });

  test("a stale session without the hint still intercepts the 403, reverts, and recovers", async ({ page }) => {
    const gate = await fakeBetaGate(page, { hint: false });
    await page.goto("/settings");

    const toggle = page.getByRole("switch", { name: "Toggle Mainnet Mode" });
    await expect(toggle).toBeVisible();

    // No hint: the switch attempts the write optimistically, the server's 403 is the hard truth,
    // the toggle reverts to testnet, and the wizard opens over it.
    await toggle.click();
    const wizard = page.getByTestId("beta-access-wizard");
    await expect(wizard).toBeVisible();
    await expect(toggle).not.toBeChecked();
    expect(gate.puts).toEqual(["mainnet"]);

    // Redeeming inside the wizard still completes the originally requested switch.
    await wizard.getByLabel("Invite code").fill(VALID_CODE);
    await wizard.getByRole("button", { name: "Unlock Mainnet" }).click();
    await expect(wizard).toBeHidden();
    await expect(toggle).toBeChecked();
    expect(gate.puts).toEqual(["mainnet", "mainnet"]);
  });

  test("an approved user switches straight to mainnet with no wizard @phone", async ({ page }) => {
    const gate = await fakeBetaGate(page, { preGranted: true });
    await page.goto("/settings");

    const toggle = page.getByRole("switch", { name: "Toggle Mainnet Mode" });
    await expect(toggle).toBeVisible();
    await toggle.click();

    await expect(toggle).toBeChecked();
    await expect(page.getByTestId("beta-access-wizard")).toBeHidden();
    expect(gate.puts).toEqual(["mainnet"]);
    expect(gate.verifyAttempts).toEqual([]);
  });

  test("switching back to testnet never involves the beta gate", async ({ page }) => {
    const gate = await fakeBetaGate(page, { preGranted: true });
    await page.goto("/settings");

    const toggle = page.getByRole("switch", { name: "Toggle Mainnet Mode" });
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(toggle).toBeChecked();

    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(page.getByTestId("beta-access-wizard")).toBeHidden();
    expect(gate.puts).toEqual(["mainnet", "testnet"]);
    expect(gate.verifyAttempts).toEqual([]);
  });
});
