import { expect, test } from "@playwright/test";
import { json, signedIn } from "./fakes";

/**
 * The swap review screen refreshes its quote every 15s. After 10 refreshes without a single
 * user gesture the loop must pause behind the friendly continue sheet, all quote fetching must
 * stop while it is open, and Continue must resume the loop. The spec compresses any interval of
 * 15s or longer to 350ms so 150s of idle time passes in about 4s; the pause logic itself is
 * untouched and still counts 10 real rounds.
 */
const QUOTE = {
  sellToken: "USDC",
  buyToken: "NVDA",
  sellAmount: "10",
  buyAmount: "0.0545",
  minBuyAmount: "0.0542",
  rate: "0.00545",
  priceImpactPct: "0.15",
  fazerFeeBps: 5,
  fazerFeeUsd: "0.0050",
  networkFeeUsd: "0",
  sponsored: true,
  provider: "Jumper / LI.FI",
  route: { display: "USDC -> NVDA via Integrator Fee + Fly (Jumper)", sources: ["1inch"], path: ["USDC", "NVDA"] },
  quoteToken: "cXVvdGUtdG9rZW4",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};

const STOCKS = {
  stocks: [
    {
      symbol: "NVDA",
      apiSymbol: "NVDAX",
      name: "NVIDIA",
      contractAddress: "0x0000000000000000000000000000000000000001",
      icon: "/tokens/nvda.png",
      remoteIconUrl: null,
      decimals: 8,
      multiplier: 1,
      navPrice: null,
      price: 183.5,
      priceUpdatedAt: null,
      balance: 0.5,
      usdValue: 91.75,
      live: false,
    },
  ],
  totalUsdValue: 91.75,
  asOf: new Date().toISOString(),
};

async function pauseHarness(page: import("@playwright/test").Page) {
  await signedIn(page);
  await page.addInitScript(() => {
    const realSetInterval = window.setInterval.bind(window);
    // Only the review screen's own 15s refresh is compressed. Longer app intervals (the 75s
    // live-wallet fallback poll, chat SSE heartbeats) must keep their real cadence: firing them
    // every 350ms re-renders the page fast enough that dropdown rows never sit still to click.
    window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
      realSetInterval(handler, timeout === 15_000 ? 350 : timeout, ...args)) as typeof window.setInterval;
  });
  let quoteRequests = 0;
  await page.route("**/api/swap/quote*", async (route) => {
    quoteRequests += 1;
    await json(route, 200, { quote: { ...QUOTE, expiresAt: new Date(Date.now() + 60_000).toISOString() } });
  });
  await page.route("**/api/tokenized-stocks*", (route) => json(route, 200, STOCKS));
  // Mock mode has no /extend handler, so the app's on-activity lease renew gets a 401,
  // treats it as expired, and locks - opening the PIN gate mid-test. Fake a healthy lease.
  await page.route("**/api/security/app-lock/extend*", (route) =>
    json(route, 200, { timeoutMinutes: 30 }),
  );
  await page.route("**/api/gas/preflight*", (route) =>
    json(route, 200, { route: "PAYMASTER_TOKEN_DEDUCT", canExecute: true, displayFee: "Base network gas" }),
  );
  return {
    quoteRequests: () => quoteRequests,
  };
}

async function enterAmount(page: import("@playwright/test").Page) {
  await page.goto("/swap");
  // Both pills start empty; pick USDC as the sell asset, then NVDA as the buy asset.
  // The "To" name must be exact - a substring match also hits "Swap History" and "Dev Tools".
  await page.getByRole("button", { name: "From", exact: true }).click();
  await page.getByRole("button", { name: /USDC USD Coin/ }).first().click();
  await page.getByRole("button", { name: "To", exact: true }).click();
  await page.getByRole("button", { name: /NVDA NVIDIA/ }).first().click();
  await page.getByRole("button", { name: "1", exact: true }).click();
  await page.getByRole("button", { name: "0", exact: true }).click();
}

async function reachReview(page: import("@playwright/test").Page) {
  await enterAmount(page);
  await page.getByRole("button", { name: "Review Swap" }).click();
  await expect(page.getByRole("heading", { name: "Review Swap" })).toBeVisible();
}

test("an idle swap review pauses after 10 refreshes and resumes on Continue @phone", async ({ page }) => {
  const harness = await pauseHarness(page);
  await reachReview(page);
  const requestsAtReviewStart = harness.quoteRequests();

  // No gestures at all: about 4 compressed seconds later the pause sheet must be up.
  await expect(page.getByText(/Looks like you stepped away/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();

  // At least 10 silent rounds really happened, and once the sheet is open fetching stops dead.
  expect(harness.quoteRequests() - requestsAtReviewStart).toBeGreaterThanOrEqual(10);
  const frozen = harness.quoteRequests();
  await page.waitForTimeout(1_500);
  expect(harness.quoteRequests()).toBe(frozen);

  // Continue closes the sheet and the loop resumes with a fresh quote.
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText(/Looks like you stepped away/)).toBeHidden();
  await expect.poll(() => harness.quoteRequests(), { timeout: 10_000 }).toBeGreaterThan(frozen);
  await expect(page.getByRole("heading", { name: "Review Swap" })).toBeVisible();
});

test("any gesture during the review keeps the refresh loop alive @phone", async ({ page }) => {
  const harness = await pauseHarness(page);
  await reachReview(page);

  // Keep nudging the page: each gesture resets the idle counter, so 10 idle rounds never accrue.
  for (let i = 0; i < 14; i += 1) {
    await page.waitForTimeout(400);
    await page.keyboard.press("Shift");
  }
  await expect(page.getByText(/Looks like you stepped away/)).toBeHidden();
  expect(harness.quoteRequests()).toBeGreaterThan(3);
});

test("swap entry clears route errors and cancels stale quotes on edit @phone", async ({ page }) => {
  await pauseHarness(page);
  const message = "No route available";
  await page.route("**/api/swap/quote*", route => json(route, 422, { error: { code: "NO_ROUTE", message } }));
  await enterAmount(page);
  const review = page.getByRole("button", { name: "Review Swap" });
  await review.click();
  await expect(page.getByText(message, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "1", exact: true }).click();
  await expect(page.getByText(message, { exact: true })).toHaveCount(0);

  for (const status of [200, 422]) {
    const pending = page.waitForRequest("**/api/swap/quote*");
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/swap/quote*", async route => {
      await gate;
      await json(route, status, status === 200 ? { quote: QUOTE } : { error: { message } });
    }, { times: 1 });
    await review.click();
    await pending;
    try {
      await page.getByRole("button", { name: status === 200 ? "Backspace" : "1", exact: true }).click();
      await expect(review).toBeEnabled();
    } finally {
      release();
    }
    await expect(page.getByText(message, { exact: true })).toHaveCount(0);
    await expect(review).toBeVisible();
  }
});
