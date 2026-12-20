/**
 * The one decision point for local API fixtures. Mocks are a development tool only: a production
 * runtime always answers false, even when FAZER_API_MOCKS=1 or DOTS_API_MOCKS=1 is accidentally
 * present. Returning false rather than throwing keeps the failure closed without turning a
 * misconfigured deployment into a fleet-wide 500.
 */
export function productionRuntime(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV === "production" || env.VERCEL_ENV === "production";
}

export function mockMode(env: Record<string, string | undefined> = process.env): boolean {
  if (productionRuntime(env)) return false;
  return env.FAZER_API_MOCKS === "1" || env.DOTS_API_MOCKS === "1";
}
