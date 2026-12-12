import type { FullConfig } from "@playwright/test";

/**
 * `next dev` compiles each route on first request. A cold compile triggers a full reload that
 * interrupts the first test's navigation and, under load, can stall the server long enough to
 * cascade into timeouts. Compile every route the suites visit once, sequentially, before tests run.
 */
const ROUTES = ["/", "/sign-in", "/wallet", "/send", "/vaults", "/bridge", "/gateway", "/settings", "/terms", "/panel"];

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL ?? "http://localhost:3000";
  for (const route of ROUTES) {
    try {
      await fetch(new URL(route, baseURL), { signal: AbortSignal.timeout(120_000) });
    } catch {
      // Warm-up is best effort; the tests themselves report real failures.
    }
  }
}
