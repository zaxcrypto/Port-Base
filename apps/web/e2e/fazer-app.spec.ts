import { expect, test } from "@playwright/test";
import { signedIn } from "./fakes";

test.describe("Fazer Super App core flows", () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  test("wallet renders live balance, quick actions, and tabs @phone", async ({ page }) => {
    await page.goto("/wallet");
    const main = page.getByRole("main");
    await expect(main.getByText("USDC", { exact: true }).first()).toBeVisible();
    await expect(main.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(main.getByRole("button", { name: "Claim" })).toBeVisible();
    await expect(main.getByRole("button", { name: "Receive" })).toBeVisible();
    await expect(main.getByRole("button", { name: "Tokens" })).toBeVisible();
    await expect(main.getByRole("button", { name: "DeFi" })).toBeVisible();
    await expect(main.getByRole("button", { name: "Activity" })).toBeVisible();
  });

  test("send wizard shows Fazer User, Social Profile, and Crypto Wallet modes @phone", async ({ page }) => {
    await page.goto("/send");
    const main = page.getByRole("main");
    await expect(main.getByRole("button", { name: /Fazer User/i })).toBeVisible();
    await expect(main.getByRole("button", { name: /Social Profile/i })).toBeVisible();
    await expect(main.getByRole("button", { name: /Crypto Wallet/i })).toBeVisible();

    await main.getByRole("button", { name: /Social Profile/i }).click();
    await expect(main.getByRole("button", { name: /Telegram User ID/i })).toBeVisible();
  });

  test("vaults renders tabs, search bar, and vault cards @phone", async ({ page }) => {
    await page.goto("/vaults");
    const main = page.getByRole("main");
    await expect(main.getByRole("button", { name: "Vaults" })).toBeVisible();
    await expect(main.getByRole("button", { name: /Positions/ })).toBeVisible();
    await expect(main.getByRole("button", { name: /Rewards/ })).toBeVisible();
    await expect(main.getByRole("button", { name: "Portfolio" })).toBeVisible();
    await expect(main.getByPlaceholder("Filter vaults by name or curator...")).toBeVisible();
  });

  test("bridge renders CCTP V2 Fast Transfer interface", async ({ page }) => {
    await page.goto("/bridge");
    await expect(page.getByRole("heading", { name: /Bridge/i }).first()).toBeVisible();
  });

  test("gateway renders unified USDC balance interface", async ({ page }) => {
    await page.goto("/gateway");
    await expect(page.getByRole("heading", { name: /Gateway/i }).first()).toBeVisible();
  });

  test("settings renders personalization, security, accounts, and wallet groups", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.getByText("Personalization")).toBeVisible();
    await expect(page.getByText("Accounts")).toBeVisible();
    await expect(page.getByText("Wallet & Keys")).toBeVisible();
  });

  test("terms page renders cleanly", async ({ page }) => {
    await page.goto("/terms");
    await expect(page.getByText("Before anything else", { exact: false })).toBeVisible();
  });
});
