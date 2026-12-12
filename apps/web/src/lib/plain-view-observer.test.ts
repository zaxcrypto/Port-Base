import { afterEach, expect, it, vi } from "vitest";
import { observePlainView } from "./use-in-plain-view";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("settles entry before enabling and immediately revokes visibility when genuinely covered", () => {
  vi.useFakeTimers();
  let notify: (entries: unknown[]) => void = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof notify) { notify = callback; }
    observe() {}
    disconnect = disconnect;
  });
  const update = vi.fn();
  const stop = observePlainView({} as Element, update);
  expect(update).not.toHaveBeenCalled();
  notify([{ isVisible: true, intersectionRatio: 0.92 }]);
  vi.advanceTimersByTime(380);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: false });
  notify([{ isVisible: true, intersectionRatio: 1 }]);
  vi.advanceTimersByTime(499);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: false });
  vi.advanceTimersByTime(1);
  expect(update).toHaveBeenLastCalledWith({ plain: true, covered: false });
  notify([{ isVisible: false, intersectionRatio: 1 }]);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: false });
  vi.advanceTimersByTime(1200);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: true });
  notify([{ isVisible: true, intersectionRatio: 1 }]);
  vi.advanceTimersByTime(500);
  expect(update).toHaveBeenLastCalledWith({ plain: true, covered: false });
  stop();
  expect(disconnect).toHaveBeenCalledOnce();
});

it("fails closed without IntersectionObserver", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", undefined);
  const update = vi.fn();
  const stop = observePlainView({} as Element, update);
  vi.advanceTimersByTime(1200);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: true });
  stop();
});

it("never grants from ratio alone and cancels an unsettled visible grant on cleanup", () => {
  vi.useFakeTimers();
  let notify: (entries: unknown[]) => void = () => {};
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof notify) { notify = callback; }
    observe() {}
    disconnect() {}
  });
  const update = vi.fn();
  const stop = observePlainView({} as Element, update);
  notify([{ intersectionRatio: 1 }]);
  vi.advanceTimersByTime(1200);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: true });
  notify([{ isVisible: true, intersectionRatio: 1 }]);
  vi.advanceTimersByTime(250);
  stop();
  vi.advanceTimersByTime(500);
  notify([{ isVisible: true, intersectionRatio: 1 }]);
  expect(update).not.toHaveBeenCalledWith({ plain: true, covered: false });
});
