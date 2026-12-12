/**
 * One silent retry for transient client fetch failures, a dropped mobile/TMA connection or a
 * 502/503/504 blip keeps the loading state instead of flashing the red error banner. Only safe
 * around idempotent calls (the burn carries a stable idempotencyKey the server dedupes on).
 */

export function isTransientHttpStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

/** Network drops surface as `TypeError: Failed to fetch`; ApiError carries the HTTP status. */
export function isTransientFetchError(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  const status = (err as { status?: unknown } | null | undefined)?.status;
  return typeof status === "number" && (status === 0 || isTransientHttpStatus(status));
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function withSilentRetry<T>(
  fn: () => Promise<T>,
  opts: {
    delayMs?: number;
    isRetryableValue?: (value: T) => boolean;
    isRetryableError?: (err: unknown) => boolean;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<T> {
  const { delayMs = 1_200, isRetryableValue, isRetryableError = isTransientFetchError } = opts;
  const sleep = opts.sleep ?? defaultSleep;
  try {
    const value = await fn();
    if (!isRetryableValue?.(value)) return value;
  } catch (err) {
    if (!isRetryableError(err)) throw err;
  }
  await sleep(delayMs);
  return fn();
}
