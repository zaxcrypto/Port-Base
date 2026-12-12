import { expect, test, type Page } from "@playwright/test";
import { json, signedOut } from "./fakes";

/** React's hydration complaints, from thrown errors and console errors alike. */
function hydrationErrors(page: Page) {
  const errors: string[] = [];
  const keep = (text: string) => {
    if (/hydrat/i.test(text)) errors.push(text.split("\n")[0]);
  };
  page.on("pageerror", (error) => keep(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") keep(message.text());
  });
  return errors;
}

for (const motion of ["reduce", "no-preference"] as const) {
  test.describe(`hydration with ${motion === "reduce" ? "reduced" : "full"} motion`, () => {
    test.use({ reducedMotion: motion });

    test("the landing page hydrates without a mismatch", async ({ page }) => {
      const errors = hydrationErrors(page);
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Money that moves like a message." })).toBeVisible();
      await expect(page.getByRole("link", { name: "Launch Fazer" }).first()).toBeVisible();
      expect(errors).toEqual([]);
    });

    test("the extension's side panel hydrates without a mismatch, in the browser's theme", async ({ page }) => {
      const errors = hydrationErrors(page);
      await page.route("**/api/me", (route) =>
        json(route, 200, {
          user: { id: "usr_mock", email: "tester@example.com", name: "Test User", avatarUrl: null },
          security: { password: true, resetAfter: null },
        }),
      );
      await page.goto("/panel?to=jack&theme=dark");
      await expect(page.getByRole("main").getByText("Paying @jack")).toBeVisible();
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      expect(errors).toEqual([]);
    });

    test("sign-in hydrates without a mismatch", async ({ page }) => {
      await signedOut(page);
      const errors = hydrationErrors(page);
      await page.goto("/sign-in");
      await expect(page.getByRole("heading", { name: "Sign in to Fazer" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Google" })).toBeVisible();
      expect(errors).toEqual([]);
    });
  });
}
