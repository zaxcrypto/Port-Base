/** Exponential backoff for UI auto-retries (bridge quote etc.): 3s, 6s, 12s, … capped at 30s. */
export function retryBackoffMs(attempt: number): number {
  return Math.min(3_000 * 2 ** Math.max(0, attempt), 30_000);
}
