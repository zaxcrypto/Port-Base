import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { APP_LOCK_EXTERNAL_EVENT } from "@/lib/app-lock-state";
import {
  classifyPaymentPollResponse,
  isPaymentPollBudgetExhausted,
  nextPaymentPollDelayMs,
  notifyAppLockRequired,
  PAYMENT_POLL_BASE_DELAY_MS,
  PAYMENT_POLL_MAX_ATTEMPTS,
  PAYMENT_POLL_MAX_DELAY_MS,
  PAYMENT_POLL_MAX_DURATION_MS,
} from "@/lib/payment-poll";

const WEB_ROOT = resolve(__dirname, "..", "..");
const readWeb = (rel: string) => readFileSync(resolve(WEB_ROOT, rel), "utf8");

describe("payment confirmation polling policy & 423 handling", () => {
  it("classifies HTTP statuses so 423 and auth failures halt polling immediately", () => {
    expect(classifyPaymentPollResponse(200)).toBe("ok");
    expect(classifyPaymentPollResponse(202)).toBe("ok");
    expect(classifyPaymentPollResponse(423)).toBe("locked");
    expect(classifyPaymentPollResponse(401)).toBe("unauthorized");
    expect(classifyPaymentPollResponse(403)).toBe("unauthorized");
    expect(classifyPaymentPollResponse(404)).toBe("not_found");
    expect(classifyPaymentPollResponse(429)).toBe("retry");
    expect(classifyPaymentPollResponse(500)).toBe("retry");
    expect(classifyPaymentPollResponse(503)).toBe("retry");
  });

  it("backs off exponentially and caps delay at PAYMENT_POLL_MAX_DELAY_MS", () => {
    expect(nextPaymentPollDelayMs(1)).toBe(PAYMENT_POLL_BASE_DELAY_MS);
    expect(nextPaymentPollDelayMs(2)).toBeGreaterThan(nextPaymentPollDelayMs(1));
    expect(nextPaymentPollDelayMs(3)).toBeGreaterThan(nextPaymentPollDelayMs(2));
    expect(nextPaymentPollDelayMs(10)).toBe(PAYMENT_POLL_MAX_DELAY_MS);
    expect(nextPaymentPollDelayMs(50)).toBe(PAYMENT_POLL_MAX_DELAY_MS);
  });

  it("bounds polling by both attempt count and wall-clock duration", () => {
    expect(isPaymentPollBudgetExhausted(1, 5_000)).toBe(false);
    expect(isPaymentPollBudgetExhausted(PAYMENT_POLL_MAX_ATTEMPTS - 1, PAYMENT_POLL_MAX_DURATION_MS - 1)).toBe(false);
    expect(isPaymentPollBudgetExhausted(PAYMENT_POLL_MAX_ATTEMPTS, 10_000)).toBe(true);
    expect(isPaymentPollBudgetExhausted(3, PAYMENT_POLL_MAX_DURATION_MS)).toBe(true);
  });

  it("dispatches APP_LOCK_EXTERNAL_EVENT when notifyAppLockRequired is called", () => {
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const origWindow = globalThis.window;
    const origCustomEvent = globalThis.CustomEvent;
    try {
      globalThis.CustomEvent = class MockCustomEvent<T> {
        type: string;
        detail: T;
        constructor(type: string, init?: { detail: T }) {
          this.type = type;
          this.detail = init?.detail as T;
        }
      } as unknown as typeof CustomEvent;
      globalThis.window = {
        dispatchEvent: vi.fn((ev: { type: string; detail: unknown }) => {
          dispatched.push({ type: ev.type, detail: ev.detail });
          return true;
        }),
      } as unknown as Window & typeof globalThis;

      notifyAppLockRequired();
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.type).toBe(APP_LOCK_EXTERNAL_EVENT);
      expect(dispatched[0]?.detail).toMatchObject({ locked: true, lastActiveAt: 0 });
    } finally {
      globalThis.window = origWindow;
      globalThis.CustomEvent = origCustomEvent;
    }
  });

  it("retries extensionFetch via background proxy on 423 as well as 401", () => {
    const bridge = readWeb("src/lib/extension-bridge.ts");
    expect(bridge).toContain("(res.status === 401 || res.status === 423) && isProxyableApiPath(path, method) && isExtensionFrameContext()");
  });

  it("logs non-sensitive reason on 423 in requireAppLockReadAccess and refreshes activity on POST /api/send", () => {
    const appLock = readWeb("src/lib/app-lock.ts");
    // Expected refusals (no_cookie / force_locked / idle_expired) log at info; only a presented
    // cookie that fails verification warns.
    expect(appLock).toContain('log.info("app_lock.read_blocked", { reason: verdict.reason, path })');
    expect(appLock).toContain('log.warn("app_lock.read_blocked", { reason: "invalid_cookie", path })');

    const sendRoute = readWeb("src/app/api/send/route.ts");
    expect(sendRoute).toContain("recordAppLockActivity(db(), user.id)");
  });

  it("wires bounded backoff, 423 lock handoff, auto-resume on unlock, and Check Status recovery in SendWizard and PaymentStatus", () => {
    const wizard = readWeb("src/app/(app)/send/send-wizard.tsx");
    expect(wizard).toContain("classifyPaymentPollResponse(res.status)");
    expect(wizard).toContain("notifyAppLockRequired()");
    expect(wizard).toContain("isPaymentPollBudgetExhausted(attempts, Date.now() - startedAt)");
    expect(wizard).toContain("nextPaymentPollDelayMs(attempts)");
    expect(wizard).toContain("window.addEventListener(APP_LOCK_EVENT, onAppLockEvent)");
    expect(wizard).toContain("Unlock Fazer to check confirmation status.");
    expect(wizard).toContain("Check Status");

    const status = readWeb("src/app/(app)/send/payment-status.tsx");
    expect(status).toContain("err instanceof ApiError && err.status === 423");
    expect(status).toContain("notifyAppLockRequired()");
    expect(status).toContain("nextPaymentPollDelayMs(attempts)");
    expect(status).toContain("Check status");
  });
});
