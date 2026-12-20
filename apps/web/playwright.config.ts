import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests against `next dev` with the API's fixture responses (FAZER_API_MOCKS=1), so they need
 * no database, Circle, X or Google. Routes without fixtures (Better Auth, claims) are faked per test
 * with page.route. Locally they reuse a dev server already running on :3000 in mock mode, and use the
 * installed Chrome; CI starts its own server and uses Playwright's Chromium.
 */
const port = 3000;

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  // Fail fast in CI: a broken build must never grind through every test at 90s each.
  globalTimeout: process.env.CI ? 12 * 60_000 : undefined,
  maxFailures: process.env.CI ? 10 : undefined,
  // `next dev` compiles each page on first visit, which can take a while on a cold start.
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${port}`,
    navigationTimeout: 60_000,
    trace: "retain-on-failure",
    reducedMotion: "reduce",
  },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], channel: process.env.CI ? undefined : "chrome" },
    },
    {
      name: "phone",
      use: { ...devices["Pixel 7"], channel: process.env.CI ? undefined : "chrome" },
      grep: /@phone/,
    },
  ],
  webServer: {
    command: "pnpm dev",
    url: `http://localhost:${port}/api/health`,
    env: { FAZER_API_MOCKS: "1" },
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
