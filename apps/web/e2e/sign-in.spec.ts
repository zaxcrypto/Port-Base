import { expect, test } from "@playwright/test";
import { apiError, json, signedIn, signedOut } from "./fakes";

test.describe("sign-in", () => {
  test("a signed-out visitor is sent to sign in, and back to the page they wanted @phone", async ({ page }) => {
    await signedOut(page);
    await page.goto("/send?to=jack");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fsend%3Fto%3Djack$/);
  });

  test("Google sign-in asks Better Auth and goes where it says", async ({ page }) => {
    await signedOut(page);
    let request: unknown = null;
    await page.route("**/api/auth/sign-in/social", (route) => {
      request = route.request().postDataJSON();
      return json(route, 200, { url: "/terms?from=google", redirect: true });
    });

    await page.goto("/sign-in?next=%2Fsettings");
    await page.getByRole("button", { name: "Google" }).click();
    await expect(page).toHaveURL(/\/terms\?from=google$/);
    expect(request).toEqual({
      provider: "google",
      callbackURL: "/setup?next=%2Fsettings",
      errorCallbackURL: "/sign-in",
    });
  });

  test("explains when Google sign-in isn't set up, or didn't finish", async ({ page }) => {
    await signedOut(page);
    await page.route("**/api/auth/sign-in/social", (route) => apiError(route, 404, "NOT_FOUND", "Not found"));

    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Google" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Sign-in isn't connected yet." })).toBeVisible();

    await page.goto("/sign-in?error=access_denied");
    await expect(page.getByRole("alert").filter({ hasText: "Sign-in didn't finish. Try again." })).toBeVisible();
  });

  test("a next link can't send people to another site", async ({ page }) => {
    await signedOut(page);
    let callbackURL: unknown = null;
    await page.route("**/api/auth/sign-in/social", (route) => {
      callbackURL = (route.request().postDataJSON() as { callbackURL: string }).callbackURL;
      return apiError(route, 404, "NOT_FOUND", "Not found");
    });
    await page.goto("/sign-in?next=%2F%2Fevil.example");
    await page.getByRole("button", { name: "Google" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Sign-in isn't connected yet." })).toBeVisible();
    expect(callbackURL).toBe("/setup?next=%2Fwallet");
  });

  test("someone already signed in skips the sign-in screen", async ({ page }) => {
    await signedIn(page);
    await page.goto("/sign-in?next=%2Fsettings");
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("heading", { name: "Settings" }).first()).toBeVisible();
  });
});
