"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import {
  detectTelegramWebApp,
  telegramWindow,
} from "@/lib/telegram-web-app";

/** How far the damped pull must travel before release triggers a refresh. */
export const PULL_THRESHOLD_PX = 60;
/** Hard cap on the indicator's travel (rubber-band asymptote). */
export const MAX_PULL_PX = 84;
/** Pixels the indicator hides above the top edge when idle. */
export const PULL_HIDDEN_PX = 64;

export type PullPhase = "idle" | "pulling" | "ready" | "refreshing" | "done";
export type PullRefreshOutcome =
  | "refreshed"
  | "up-to-date"
  | "busy"
  | "error";

/**
 * Rubber-band damping: the indicator tracks the finger 1:1 at first, then eases off
 * and asymptotically approaches MAX_PULL_PX so long drags can't stretch it forever.
 */
export function dampenPullDistance(rawDeltaY: number): number {
  if (rawDeltaY <= 0) return 0;
  return MAX_PULL_PX * (1 - Math.exp(-rawDeltaY / 180));
}

/**
 * Whether a pull gesture may engage: strictly at the scroll top, dragging down,
 * vertical-dominant, and not while a sheet/modal is open.
 */
export function shouldEngagePull(args: {
  scrollTop: number;
  deltaY: number;
  deltaX?: number;
  disabled?: boolean;
}): boolean {
  if (args.disabled) return false;
  if (args.scrollTop > 0) return false;
  if (args.deltaY <= 8) return false;
  const dx = Math.abs(args.deltaX ?? 0);
  if (dx > 0 && args.deltaY < dx * 1.2) return false;
  return true;
}

function firePullHaptic(): void {
  try {
    const tma = detectTelegramWebApp(telegramWindow());
    if (tma?.HapticFeedback?.impactOccurred) {
      tma.HapticFeedback.impactOccurred("light");
      return;
    }
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(10);
    }
  } catch {
    // Haptics are best-effort.
  }
}

/**
 * Native-feeling pull-to-refresh for the wallet home scroll container.
 * All per-frame movement is written straight to the indicator's GPU transform via refs,
 * React state only changes on phase transitions (ready / refreshing / done), never on touchmove.
 */
export function usePullToRefresh({
  scrollRef,
  indicatorRef,
  labelRef,
  spinnerRef,
  disabled,
  refresh,
}: {
  scrollRef: RefObject<HTMLElement | null>;
  indicatorRef: RefObject<HTMLElement | null>;
  labelRef?: RefObject<HTMLElement | null>;
  spinnerRef?: RefObject<HTMLElement | null>;
  disabled?: boolean;
  refresh: () => Promise<PullRefreshOutcome>;
}) {
  const [phase, setPhase] = useState<PullPhase>("idle");
  const [outcome, setOutcome] = useState<PullRefreshOutcome | null>(null);
  const phaseRef = useRef<PullPhase>("idle");
  const disabledRef = useRef(disabled);
  const refreshRef = useRef(refresh);

  useEffect(() => {
    disabledRef.current = disabled;
    refreshRef.current = refresh;
  });

  const setPhaseBoth = (next: PullPhase) => {
    phaseRef.current = next;
    setPhase(next);
  };

  // Telegram Mini App: take over the downward-swipe gesture so pulling refreshes
  // balances instead of collapsing the Mini App (SDK 7.7+ only).
  useEffect(() => {
    const tma = detectTelegramWebApp(telegramWindow());
    tma?.disableVerticalSwipes?.();
    return () => tma?.enableVerticalSwipes?.();
  }, []);

  useEffect(() => {
    const scrollEl = scrollRef.current;
    const indicator = indicatorRef.current;
    if (!scrollEl || !indicator) return;

    let startY = 0;
    let startX = 0;
    let tracking = false;
    let interceptorActive = false;
    let engaged = false;
    let crossed = false;
    let pull = 0;

    const HIDE = `translate3d(-50%, -${PULL_HIDDEN_PX}px, 0)`;
    const REST = "translate3d(-50%, 10px, 0)";
    const SNAP_BACK =
      "transform 0.28s cubic-bezier(0.16,1,0.3,1), opacity 0.28s ease";

    const writePull = (px: number) => {
      indicator.style.transform = `translate3d(-50%, ${px - PULL_HIDDEN_PX}px, 0)`;
      indicator.style.opacity = String(Math.min(1, px / (PULL_THRESHOLD_PX * 0.75)));
    };

    const setLabel = (text: string) => {
      const el = labelRef?.current;
      if (el && el.textContent !== text) el.textContent = text;
    };
    const setSpinning = (on: boolean) => {
      const el = spinnerRef?.current;
      if (el) el.style.display = on ? "block" : "none";
    };

    const hideIndicator = () => {
      indicator.style.transition = SNAP_BACK;
      indicator.style.transform = HIDE;
      indicator.style.opacity = "0";
      window.setTimeout(() => {
        indicator.style.transition = "";
      }, 320);
      setPhaseBoth("idle");
      setOutcome(null);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (disabledRef.current || phaseRef.current === "refreshing") {
        tracking = false;
        engaged = false;
        return;
      }
      tracking = true;
      engaged = false;
      crossed = false;
      pull = 0;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
    };

    const probeMove = (e: TouchEvent) => {
      if (!tracking || interceptorActive) return;
      if (disabledRef.current || phaseRef.current === "refreshing") return;
      const dy = e.touches[0].clientY - startY;
      if (dy > 2 && scrollEl.scrollTop <= 0) {
        interceptorActive = true;
        scrollEl.addEventListener("touchmove", onTouchMove, { passive: false });
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!tracking) return;
      const dy = e.touches[0].clientY - startY;
      const dx = e.touches[0].clientX - startX;

      if (dy <= 0) {
        if (engaged) {
          engaged = false;
          indicator.style.transition = SNAP_BACK;
          indicator.style.transform = HIDE;
          indicator.style.opacity = "0";
          indicator.style.transition = "";
          setPhaseBoth("idle");
        }
        return;
      }

      if (!engaged) {
        if (
          !shouldEngagePull({
            scrollTop: scrollEl.scrollTop,
            deltaY: dy,
            deltaX: dx,
            disabled: disabledRef.current,
          })
        ) {
          return;
        }
        engaged = true;
        indicator.style.transition = "";
      }

      // Scrolled away from top mid-gesture: let the browser take over.
      if (scrollEl.scrollTop > 0) return;

      e.preventDefault();
      pull = dampenPullDistance(dy);
      writePull(pull);

      const nowReady = pull >= PULL_THRESHOLD_PX;
      if (nowReady && !crossed) {
        crossed = true;
        firePullHaptic();
        setLabel("Release to refresh");
        setPhaseBoth("ready");
      } else if (!nowReady && crossed) {
        crossed = false;
        setLabel("Pull to refresh");
        setPhaseBoth("pulling");
      } else if (!crossed) {
        setLabel("Pull to refresh");
        if (phaseRef.current === "idle") setPhaseBoth("pulling");
      }
    };

    const finishGesture = () => {
      if (!tracking) return;
      tracking = false;
      if (interceptorActive) {
        interceptorActive = false;
        scrollEl.removeEventListener("touchmove", probeMove);
      scrollEl.removeEventListener("touchmove", onTouchMove);
      }
      if (!engaged) return;
      engaged = false;

      if (pull >= PULL_THRESHOLD_PX && phaseRef.current !== "idle") {
        setPhaseBoth("refreshing");
        setLabel("Refreshing…");
        setSpinning(true);
        indicator.style.transition = SNAP_BACK;
        indicator.style.transform = REST;
        indicator.style.opacity = "1";
        window.setTimeout(() => {
          indicator.style.transition = "";
        }, 320);

        void (async () => {
          let result: PullRefreshOutcome = "error";
          try {
            result = await refreshRef.current();
          } catch {
            result = "error";
          }
          setOutcome(result);
          setSpinning(false);
          if (result === "refreshed") {
            hideIndicator();
            return;
          }
          setPhaseBoth("done");
          setLabel(
            result === "error" ? "Couldn't refresh" : "Up to date",
          );
          window.setTimeout(hideIndicator, result === "error" ? 1400 : 950);
        })();
      } else {
        indicator.style.transition = SNAP_BACK;
        indicator.style.transform = HIDE;
        indicator.style.opacity = "0";
        window.setTimeout(() => {
          indicator.style.transition = "";
        }, 320);
        setPhaseBoth("idle");
      }
      pull = 0;
    };

    scrollEl.addEventListener("touchstart", onTouchStart, { passive: true });
    scrollEl.addEventListener("touchmove", probeMove, { passive: true });
    scrollEl.addEventListener("touchend", finishGesture, { passive: true });
    scrollEl.addEventListener("touchcancel", finishGesture, { passive: true });

    return () => {
      scrollEl.removeEventListener("touchstart", onTouchStart);
      scrollEl.removeEventListener("touchmove", onTouchMove);
      scrollEl.removeEventListener("touchend", finishGesture);
      scrollEl.removeEventListener("touchcancel", finishGesture);
    };
  }, [scrollRef, indicatorRef, labelRef, spinnerRef]);

  return { phase, outcome };
}
