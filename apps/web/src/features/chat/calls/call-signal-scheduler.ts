export interface SignalReadOutcome {
  ok: boolean;
  /** Optional server Retry-After hint in milliseconds (for 429 / 503). */
  retryAfterMs?: number;
}

export interface SignalFallbackSchedulerOptions {
  /** Execute one signal read; may return void (treated as ok) or explicit outcome. */
  run: () => Promise<SignalReadOutcome | void>;
  /** Fallback interval when no event progress has been observed recently. */
  fallbackIntervalMs: number;
  /** Maximum backoff delay on consecutive failures. Defaults to 30_000ms. */
  maxBackoffMs?: number;
  /** Optional visibility check; defaults to true when document is unavailable or visible. */
  isVisible?: () => boolean;
  /** Clock function for deterministic testing. */
  now?: () => number;
  /** Random source [0, 1) for jitter; injectable for deterministic tests. */
  random?: () => number;
}

const DEFAULT_MAX_BACKOFF_MS = 30_000;
const MAX_RETRY_AFTER_MS = 60_000;

/** Parses a numeric Retry-After header (seconds) capped at MAX_RETRY_AFTER_MS. */
export function parseRetryAfterMs(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(Math.round(seconds * 1_000), MAX_RETRY_AFTER_MS);
}

/** Maps a real signal fetch Response (or null on network error) into an explicit scheduler outcome. */
export function classifySignalResponse(res: Pick<Response, "ok" | "headers"> | null): SignalReadOutcome {
  if (!res) return { ok: false };
  if (!res.ok) {
    return {
      ok: false,
      retryAfterMs: parseRetryAfterMs(res.headers.get("retry-after")),
    };
  }
  return { ok: true };
}

/**
 * Coordinates call signal reads with SSE/push progress:
 * - Immediate first wake (never waits for a slow fallback interval).
 * - Coalesces simultaneous focus/push/SSE wakes into one in-flight read plus at most one trailing read.
 * - Suppresses redundant fallback ticks while real-time events are making progress.
 * - Respects bounded Retry-After and applies jittered exponential backoff on failures.
 * - Cancels timers and ignores late completions after dispose() (end/switch/owner change/unmount).
 */
export class SignalFallbackScheduler {
  private readonly run: SignalFallbackSchedulerOptions["run"];
  private readonly fallbackIntervalMs: number;
  private readonly maxBackoffMs: number;
  private readonly isVisible: () => boolean;
  private readonly now: () => number;
  private readonly random: () => number;

  private disposed = false;
  private inFlight = false;
  private trailingQueued = false;
  private consecutiveFailures = 0;
  private nextAllowedAt = 0;
  private lastProgressAt = 0;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;

  constructor(options: SignalFallbackSchedulerOptions) {
    this.run = options.run;
    this.fallbackIntervalMs = options.fallbackIntervalMs;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.isVisible =
      options.isVisible ??
      (() => typeof document === "undefined" || document.visibilityState === "visible");
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
    this.scheduleFallback(this.fallbackIntervalMs);
  }

  /** Called when SSE or push delivers real progress; pushes back the next fallback tick without shortening Retry-After. */
  markEventProgress(): void {
    if (this.disposed) return;
    this.lastProgressAt = this.now();
    // Never clear an active server Retry-After / backoff deadline on progress events.
    if (this.nextAllowedAt <= this.now()) {
      this.consecutiveFailures = 0;
    }
    this.scheduleFallback(this.fallbackIntervalMs);
  }

  /** Requests an immediate read (or queues at most one trailing read if already in flight). */
  requestNow(): void {
    if (this.disposed) return;
    if (this.inFlight) {
      this.trailingQueued = true;
      return;
    }
    const waitMs = this.nextAllowedAt - this.now();
    if (waitMs > 0) {
      this.trailingQueued = true;
      this.scheduleFallback(waitMs);
      return;
    }
    void this.executeOnce();
  }

  /** Cancels pending fallback timers and prevents late completions from scheduling more work. */
  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.trailingQueued = false;
    this.clearTimer();
  }

  private async executeOnce(): Promise<void> {
    if (this.disposed || this.inFlight) return;
    const waitMs = this.nextAllowedAt - this.now();
    if (waitMs > 0) {
      this.trailingQueued = true;
      this.scheduleFallback(waitMs);
      return;
    }
    this.clearTimer();
    this.inFlight = true;
    this.trailingQueued = false;
    const myGen = this.generation;
    let outcome: SignalReadOutcome = { ok: true };
    try {
      const res = await this.run();
      if (res && typeof res.ok === "boolean") outcome = res;
    } catch {
      outcome = { ok: false };
    } finally {
      if (this.disposed || myGen !== this.generation) {
        this.inFlight = false;
        return;
      }
      this.inFlight = false;
      const nowMs = this.now();
      if (outcome.ok) {
        this.consecutiveFailures = 0;
        this.nextAllowedAt = 0;
        if (this.trailingQueued) {
          this.trailingQueued = false;
          void this.executeOnce();
        } else {
          this.scheduleFallback(this.fallbackIntervalMs);
        }
      } else {
        this.consecutiveFailures += 1;
        const hasRetryAfter = typeof outcome.retryAfterMs === "number" && outcome.retryAfterMs > 0;
        let delayMs: number;
        if (hasRetryAfter) {
          // Never jitter below the bounded server Retry-After deadline.
          const serverFloor = Math.min(outcome.retryAfterMs!, MAX_RETRY_AFTER_MS);
          delayMs = Math.max(serverFloor, Math.round(serverFloor * (1 + this.random() * 0.2)));
        } else {
          const baseDelay = Math.min(
            this.fallbackIntervalMs * 2 ** (this.consecutiveFailures - 1),
            this.maxBackoffMs,
          );
          const jitterFactor = 0.8 + this.random() * 0.4;
          delayMs = Math.max(250, Math.round(baseDelay * jitterFactor));
        }
        this.nextAllowedAt = nowMs + delayMs;
        this.scheduleFallback(delayMs);
      }
    }
  }

  private scheduleFallback(delayMs: number): void {
    this.clearTimer();
    if (this.disposed) return;
    const minWait = Math.max(0, this.nextAllowedAt - this.now());
    const effectiveDelay = Math.max(0, delayMs, minWait);
    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = null;
      if (this.disposed) return;
      const remaining = this.nextAllowedAt - this.now();
      if (remaining > 0) {
        this.scheduleFallback(remaining);
        return;
      }
      if (!this.isVisible()) {
        this.scheduleFallback(this.fallbackIntervalMs);
        return;
      }
      const sinceProgress = this.now() - this.lastProgressAt;
      if (this.lastProgressAt > 0 && sinceProgress < this.fallbackIntervalMs) {
        this.scheduleFallback(this.fallbackIntervalMs - sinceProgress);
        return;
      }
      if (this.inFlight) {
        this.trailingQueued = true;
        return;
      }
      void this.executeOnce();
    }, effectiveDelay);
  }

  private clearTimer(): void {
    if (this.fallbackTimer !== null) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }
}
