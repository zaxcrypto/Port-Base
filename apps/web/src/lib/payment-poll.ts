import { APP_LOCK_EXTERNAL_EVENT } from "@/lib/app-lock-state";

export const PAYMENT_POLL_INITIAL_DELAY_MS = 800;
export const PAYMENT_POLL_BASE_DELAY_MS = 1_200;
export const PAYMENT_POLL_MAX_DELAY_MS = 8_000;
export const PAYMENT_POLL_MAX_ATTEMPTS = 24;
export const PAYMENT_POLL_MAX_DURATION_MS = 90_000;

export type PaymentPollResponseKind = "ok" | "locked" | "unauthorized" | "not_found" | "retry";

/**
 * Classifies an HTTP status from `GET /api/payments/[id]` so polling loops stop immediately
 * on App Lock (`423`) or auth failures (`401`/`403`) instead of hammering the server for minutes.
 */
export function classifyPaymentPollResponse(status: number): PaymentPollResponseKind {
  if (status >= 200 && status < 300) return "ok";
  if (status === 423) return "locked";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  return "retry";
}

/**
 * Bounded exponential backoff for confirmation polling (`1.2s -> 1.8s -> 2.7s -> ... -> 8s` cap).
 * Keeps early Arc confirmations snappy while preventing steady 2.5s request storms.
 */
export function nextPaymentPollDelayMs(attempt: number): number {
  const step = Math.max(0, attempt - 1);
  return Math.min(PAYMENT_POLL_MAX_DELAY_MS, Math.round(PAYMENT_POLL_BASE_DELAY_MS * Math.pow(1.5, step)));
}

/** True when polling has exhausted either its attempt cap or its wall-clock budget. */
export function isPaymentPollBudgetExhausted(attempts: number, elapsedMs: number): boolean {
  return attempts >= PAYMENT_POLL_MAX_ATTEMPTS || elapsedMs >= PAYMENT_POLL_MAX_DURATION_MS;
}

/**
 * Alerts the mounted `AppLockGate` that a sensitive API returned `423 APP_LOCK_REQUIRED`,
 * engaging the in-place unlock screen instead of silently spinning behind a locked session.
 */
export function notifyAppLockRequired(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(
      new CustomEvent(APP_LOCK_EXTERNAL_EVENT, {
        detail: { locked: true, lastActiveAt: 0, updatedAt: Date.now() },
      }),
    );
  } catch {
    // Best-effort notification.
  }
}
