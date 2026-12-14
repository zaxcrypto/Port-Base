import { afterEach, expect, it, vi } from "vitest";
import { setSharedUnreadNotifications } from "./use-live-wallet";

/**
 * The trailing-edge coalescer behind `fazer:notification-event`: unread bumps, SSE live rows and
 * balance increases clustering into one 500ms window must emit exactly one DOM event, or every
 * downstream listener (the extension's forced notification poll above all) re-fires per signal.
 */

/** Minimal window stand-in: just enough EventTarget surface for the module's dispatch + the test's listeners. */
function installWindowStub() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const win = {
    addEventListener(type: string, listener: (event: never) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener as (event: unknown) => void);
    },
    removeEventListener(type: string, listener: (event: never) => void) {
      listeners.get(type)?.delete(listener as (event: unknown) => void);
    },
    dispatchEvent(event: { type: string }) {
      for (const listener of listeners.get(event.type) ?? []) listener(event);
      return true;
    },
  };
  vi.stubGlobal("window", win);
  if (typeof globalThis.CustomEvent !== "function") {
    vi.stubGlobal(
      "CustomEvent",
      class CustomEvent<T> {
        type: string;
        detail: T | undefined;
        constructor(type: string, init?: { detail?: T }) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    );
  }
  return win;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("coalesces clustered unread bumps into one notification event per window", () => {
  vi.useFakeTimers();
  const window = installWindowStub();
  const events: number[] = [];
  const listener = (event: Event) => {
    events.push((event as CustomEvent<{ unreadCount: number }>).detail.unreadCount);
  };
  window.addEventListener("fazer:notification-event", listener);
  try {
    // Three signals in the same second: one payment landing produces exactly this cluster.
    setSharedUnreadNotifications(1);
    vi.advanceTimersByTime(120);
    setSharedUnreadNotifications(2);
    vi.advanceTimersByTime(120);
    setSharedUnreadNotifications(3);
    vi.advanceTimersByTime(600);
    expect(events).toEqual([3]);

    // After the window closes a fresh bump emits again, so real news is never swallowed.
    setSharedUnreadNotifications(4);
    vi.advanceTimersByTime(600);
    expect(events).toEqual([3, 4]);
  } finally {
    window.removeEventListener("fazer:notification-event", listener);
  }
});

it("a repeated same-count snapshot never dispatches at all", () => {
  vi.useFakeTimers();
  const window = installWindowStub();
  const events: number[] = [];
  const listener = () => events.push(1);
  window.addEventListener("fazer:notification-event", listener);
  try {
    setSharedUnreadNotifications(0);
    setSharedUnreadNotifications(0);
    vi.advanceTimersByTime(1_000);
    expect(events).toEqual([]);
  } finally {
    window.removeEventListener("fazer:notification-event", listener);
  }
});
