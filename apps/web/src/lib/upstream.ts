/**
 * Upstream failures (Circle, chain RPC) get tagged so `guarded()` can tell the user WHICH
 * dependency is down instead of the blanket "Fazer is temporarily unavailable", while the
 * original error stays on `cause` for the server log.
 */
export class UpstreamError extends Error {
  readonly service: string;

  constructor(service: string, options?: { cause?: unknown }) {
    super(`Couldn't reach ${service} right now, try again in a moment.`, { cause: options?.cause });
    this.name = "UpstreamError";
    this.service = service;
  }
}

/**
 * The provider deterministically refuses the stored wallet (Circle 404 / provider code 156001: it
 * does not exist under, or is not accessible to, the configured entity). Retrying cannot help and
 * "couldn't reach" would be a false diagnosis, so money paths fail with this distinct error.
 */
export class WalletNotAccessibleError extends Error {
  readonly mode: string;

  constructor(mode: string, options?: { cause?: unknown }) {
    super("Your wallet isn't available on the wallet service for this network. Contact support.", { cause: options?.cause });
    this.name = "WalletNotAccessibleError";
    this.mode = mode;
  }
}

/** Whether an upstream wallet failure is the deterministic not-found/not-accessible class. */
export function isWalletNotAccessible(details: { httpStatus?: number; providerCode?: string }): boolean {
  // The HTTP status is authoritative when present (a 429/5xx carrying 156001 is still transient).
  return details.httpStatus === 404 || (details.httpStatus === undefined && details.providerCode === "156001");
}

const TRANSIENT_RE =
  /fetch failed|ECONN|ETIMEDOUT|timed?\s*out|socket|other side closed|ENET|rate.?limit|too many|unavailable|busy|overloaded|connection (terminated|refused|reset|closed)|too many clients|max clients reached|EMAXCONNSESSION|could not connect|5\d\d|\b429\b/i;

/** Postgres SQLSTATEs worth retrying: 08xxx = connection exception, 53300 = too many clients, 57P0x = crash/shutdown. */
const TRANSIENT_PG_CODE_RE = /^(08\d{3}|53300|57P0[123])$/;

/**
 * Whether a failure is worth retrying: network noise, 429, or a 5xx, never a 4xx.
 * Drizzle wraps pg errors as "Failed query: …" with the real error on `.cause`, so both are checked.
 */
export function isTransient(err: unknown): boolean {
  const e = err as { status?: unknown; response?: { status?: unknown }; code?: unknown; cause?: unknown } | null | undefined;
  const status = e?.status ?? e?.response?.status;
  if (typeof status === "number") return status === 429 || status >= 500;
  const code = typeof e?.code === "string" ? e.code : "";
  if (TRANSIENT_PG_CODE_RE.test(code) || /^(ECONN|ETIMEDOUT|ENET|EPIPE|EAI_AGAIN)/i.test(code)) return true;
  const cause = e?.cause as { message?: unknown } | null | undefined;
  const raw = `${err instanceof Error ? err.message : String(err ?? "")} ${typeof cause?.message === "string" ? cause.message : ""}`;
  return TRANSIENT_RE.test(raw);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Retries transient failures with a short backoff. Only call this around idempotent
 * operations (reads, or writes guarded by a deterministic idempotency key) so a retried
 * request can never double-apply.
 */
export async function retryTransient<T>(
  fn: () => Promise<T>,
  { attempts = 2, delayMs = 350 }: { attempts?: number; delayMs?: number } = {},
): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (attempt + 1 >= attempts || !isTransient(err)) throw err;
      await sleep(delayMs * (attempt + 1));
    }
  }
  throw last;
}

/**
 * Runs `fn` and rethrows any failure as a user-facing `UpstreamError` for `service`.
 * `passthrough` keeps app-meaningful errors (e.g. LegacyScaWalletError) unwrapped.
 */
export async function withUpstream<T>(
  service: string,
  fn: () => Promise<T>,
  passthrough?: (err: unknown) => boolean,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof UpstreamError || passthrough?.(err)) throw err;
    throw new UpstreamError(service, { cause: err });
  }
}

/** `withUpstream` + one retry on transient failures. Safe for idempotent calls only. */
export async function withUpstreamRetry<T>(
  service: string,
  fn: () => Promise<T>,
  passthrough?: (err: unknown) => boolean,
): Promise<T> {
  return withUpstream(service, () => retryTransient(fn), passthrough);
}
