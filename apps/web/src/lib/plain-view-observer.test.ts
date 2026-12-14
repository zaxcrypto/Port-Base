import { afterEach, expect, it, vi } from "vitest";
import { observePlainView } from "./use-in-plain-view";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function stubObserver() {
  let notify: (entries: unknown[]) => void = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof notify) { notify = callback; }
    observe() {}
    disconnect = disconnect;
  });
  return { notify: (entries: unknown[]) => notify(entries), disconnect };
}

it("settles entry before enabling and immediately revokes visibility when genuinely covered", () => {
  vi.useFakeTimers();
  const io = stubObserver();
  const update = vi.fn();
  const stop = observePlainView({} as Element, update);
  expect(update).not.toHaveBeenCalled();
  io.notify([{ isVisible: true, intersectionRatio: 0.92 }]);
  vi.advanceTimersByTime(380);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: false, unsupported: false });
  io.notify([{ isVisible: true, intersectionRatio: 1 }]);
  vi.advanceTimersByTime(499);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: false, unsupported: false });
  vi.advanceTimersByTime(1);
  expect(update).toHaveBeenLastCalledWith({ plain: true, covered: false, unsupported: false });
  io.notify([{ isVisible: false, intersectionRatio: 1 }]);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: false, unsupported: false });
  vi.advanceTimersByTime(1200);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: true, unsupported: false });
  io.notify([{ isVisible: true, intersectionRatio: 1 }]);
  vi.advanceTimersByTime(500);
  expect(update).toHaveBeenLastCalledWith({ plain: true, covered: false, unsupported: false });
  stop();
  expect(io.disconnect).toHaveBeenCalledOnce();
});

it("reports a browser without IntersectionObserver as unsupported, immediately and never covered", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", undefined);
  const update = vi.fn();
  const stop = observePlainView({} as Element, update);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: false, unsupported: true });
  vi.advanceTimersByTime(5000);
  expect(update).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ covered: true }));
  stop();
});

it("reads entries without isVisible as an unsupported browser, never as occlusion", () => {
  vi.useFakeTimers();
  const io = stubObserver();
  const update = vi.fn();
  const stop = observePlainView({} as Element, update);
  // Firefox and Safari fire ordinary v1 entries: a ratio but never an isVisible flag.
  io.notify([{ intersectionRatio: 1 }]);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: false, unsupported: true });
  vi.advanceTimersByTime(5000);
  // However long it runs, unsupported never degrades into the false accusation of occlusion,
  // and the grant never opens.
  expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ covered: true }));
  expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ plain: true }));
  io.notify([{ intersectionRatio: 0.4 }]);
  expect(update).toHaveBeenCalledTimes(1);
  stop();
});

it("recovers to normal v2 operation if entries carrying isVisible ever arrive", () => {
  vi.useFakeTimers();
  const io = stubObserver();
  const update = vi.fn();
  const stop = observePlainView({} as Element, update);
  io.notify([{ intersectionRatio: 1 }]);
  expect(update).toHaveBeenLastCalledWith({ plain: false, covered: false, unsupported: true });
  io.notify([{ isVisible: true, intersectionRatio: 1 }]);
  vi.advanceTimersByTime(500);
  expect(update).toHaveBeenLastCalledWith({ plain: true, covered: false, unsupported: false });
  stop();
});

it("never grants from ratio alone and cancels an unsettled visible grant on cleanup", () => {
  vi.useFakeTimers();
  const io = stubObserver();
  const update = vi.fn();
  const stop = observePlainView({} as Element, update);
  io.notify([{ intersectionRatio: 1 }]);
  expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ plain: true }));
  io.notify([{ isVisible: true, intersectionRatio: 1 }]);
  vi.advanceTimersByTime(250);
  stop();
  vi.advanceTimersByTime(500);
  io.notify([{ isVisible: true, intersectionRatio: 1 }]);
  expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ plain: true }));
});
