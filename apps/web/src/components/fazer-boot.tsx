"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

const SHIMMER_PERIOD_MS = 1_800;
const SHIMMER_ANIMATION = "fazer-wordmark-sweep";
// Timeline time at which the first visible splash's shimmer started; every later splash instance
// pins its compositor animation startTime to the same anchor so swapping boot views never stalls,
// jumps, or restarts the sweep from zero.
let shimmerAnchorMs: number | null = null;

/**
 * Keeps the wordmark shimmer continuous across splash instances. The boot path legitimately swaps
 * one splash element for another (root loading, route fallback, session gate, App Lock check); each
 * mount would otherwise restart the CSS animation. The first instance records when its animation
 * began; later ones pin their live Web Animation startTime directly (zero restart/flicker) and
 * fall back to --shimmer-delay when no live animation handle exists yet.
 */
export function useBootShimmerSync(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof document === "undefined" || typeof el.getAnimations !== "function") return;
    const now = Number(document.timeline.currentTime ?? 0);
    const live = el
      .getAnimations({ subtree: true })
      .find((a) => (a as CSSAnimation).animationName === SHIMMER_ANIMATION);
    if (shimmerAnchorMs === null) {
      shimmerAnchorMs = live && live.startTime !== null ? Number(live.startTime) : now;
      return;
    }
    if (live) {
      try {
        live.startTime = shimmerAnchorMs;
        return;
      } catch {
        // Fall through to CSS delay fallback when startTime is read-only.
      }
    }
    const phase = (((now - shimmerAnchorMs) % SHIMMER_PERIOD_MS) + SHIMMER_PERIOD_MS) % SHIMMER_PERIOD_MS;
    el.style.setProperty("--shimmer-delay", `-${Math.round(phase)}ms`);
  }, [ref]);
}

/** The bare logo + wordmark, for splash surfaces that own their own wrapper (Telegram frame-0 splash). */
export function FazerBootMark() {
  const ref = useRef<HTMLDivElement | null>(null);
  useBootShimmerSync(ref);
  return (
    <div ref={ref} className="flex flex-col items-center gap-4 select-none">
      {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
      <img
        src="/brand/fazer-icon-3d.svg?v=2"
        alt="Fazer"
        className="size-16 rounded-[18px] ring-1 ring-black/[0.05] dark:ring-white/10"
      />
      <span className="fazer-wordmark-shimmer text-[26px] font-semibold tracking-[-0.03em] leading-none">Fazer</span>
    </div>
  );
}

export type FazerBootNextStage = {
  iconSrc: string;
  iconAlt: string;
  label: string;
  delayMs?: number;
};

/**
 * Canonical Fazer boot / splash screen: the original rounded-edge brand logo with a
 * subtle live shimmer sweeping the "Fazer" wordmark. Can optionally transition to a
 * context-specific second stage (e.g. platform logo + "Verifying user profile")
 * if initialization is still running.
 */
export function FazerBootScreen({
  embedded = false,
  label,
  nextStage,
  statusSteps,
  stepIntervalMs = 1200,
}: {
  embedded?: boolean;
  label?: string;
  nextStage?: FazerBootNextStage;
  statusSteps?: readonly string[];
  stepIntervalMs?: number;
}) {
  const [stage, setStage] = useState<"fazer" | "next">("fazer");
  const [switching, setSwitching] = useState(false);
  const [statusIndex, setStatusIndex] = useState(0);
  const [statusSwitching, setStatusSwitching] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  useBootShimmerSync(rootRef);
  // Opt-in diagnostics (localStorage "fazer:debug-boot" = "1"): says WHY a full-screen splash mounted, so a
  // splash on a client navigation can be traced to a remounted gate vs a route boundary vs a document load.
  useEffect(() => {
    if (embedded || typeof window === "undefined") return;
    try {
      if (window.localStorage.getItem("fazer:debug-boot") !== "1") return;
    } catch {
      return;
    }
    const chain: string[] = [];
    for (let el: HTMLElement | null = rootRef.current?.parentElement ?? null; el && chain.length < 8; el = el.parentElement) {
      chain.push(`${el.tagName.toLowerCase()}${el.dataset.testid ? `[${el.dataset.testid}]` : ""}${el.id ? `#${el.id}` : ""}`);
    }
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    console.warn("[fazer-boot] full-screen splash mounted", {
      path: window.location.pathname,
      msSincePageLoad: Math.round(performance.now()),
      navigationType: nav?.type ?? null,
      shellMounted: Boolean(document.querySelector("[data-app-shell]")),
      appLockGateInDom: Boolean(document.querySelector("[data-testid=\"app-lock-gate\"]")),
      parents: chain,
    });
  }, [embedded]);

  const nextIconSrc = nextStage?.iconSrc;
  const nextLabel = nextStage?.label;
  const nextDelayMs = nextStage?.delayMs ?? 850;
  const statusKey = statusSteps?.join("\n") ?? "";

  useEffect(() => {
    if (!nextIconSrc || !nextLabel) return;
    let swapTimer: ReturnType<typeof setTimeout> | undefined;
    const stageTimer = setTimeout(() => {
      if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        setStage("next");
        return;
      }
      setSwitching(true);
      swapTimer = setTimeout(() => {
        setStage("next");
        setSwitching(false);
      }, 180);
    }, nextDelayMs);
    return () => {
      clearTimeout(stageTimer);
      if (swapTimer) clearTimeout(swapTimer);
    };
  }, [nextIconSrc, nextLabel, nextDelayMs]);

  useEffect(() => {
    if (!statusKey) return;
    const total = statusKey.split("\n").length;
    if (total <= 1) return;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    for (let index = 1; index < total; index += 1) {
      const stepTimer = setTimeout(() => {
        if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          setStatusIndex(index);
          return;
        }
        setStatusSwitching(true);
        const swapTimer = setTimeout(() => {
          setStatusIndex(index);
          setStatusSwitching(false);
        }, 160);
        timers.push(swapTimer);
      }, index * stepIntervalMs);
      timers.push(stepTimer);
    }
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [statusKey, stepIntervalMs]);

  const showNextStage = stage === "next" && Boolean(nextStage);
  const activeStatus =
    statusSteps && statusSteps.length > 0
      ? statusSteps[Math.min(statusIndex, statusSteps.length - 1)]
      : null;

  return (
    <div
      ref={rootRef}
      data-testid="fazer-boot"
      style={embedded ? { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" } : undefined}
      className="fixed inset-0 z-[220] grid place-items-center bg-white dark:bg-[#080a0f] [--shimmer-veil:#ffffff] dark:[--shimmer-veil:#080a0f]"
    >
      <div
        className={`flex flex-col items-center gap-4 select-none transition-all duration-200 ease-out ${
          switching ? "opacity-0 scale-95" : "opacity-100 scale-100"
        }`}
      >
        {showNextStage && nextStage ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
            <img
              src={nextStage.iconSrc}
              alt={nextStage.iconAlt}
              className="size-16"
            />
            <span className="fazer-wordmark-shimmer px-6 text-center text-[20px] font-semibold tracking-[-0.025em] leading-snug">
              {nextStage.label}
            </span>
          </>
        ) : (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
            <img
              src="/brand/fazer-icon-3d.svg?v=2"
              alt="Fazer"
              className="size-16 rounded-[18px] ring-1 ring-black/[0.05] dark:ring-white/10"
            />
            {label ? (
              <span className="fazer-wordmark-shimmer px-6 text-center text-[20px] font-semibold tracking-[-0.025em] leading-snug">
                {label}
              </span>
            ) : (
              <span className="fazer-wordmark-shimmer text-[26px] font-semibold tracking-[-0.03em] leading-none">
                Fazer
              </span>
            )}
          </>
        )}
        {activeStatus ? (
          <p
            role="status"
            aria-live="polite"
            className={`px-6 text-center text-[13.5px] font-medium tracking-[-0.01em] text-muted-foreground transition-all duration-200 ease-out motion-reduce:transition-none ${
              statusSwitching ? "opacity-0 translate-y-1" : "opacity-100 translate-y-0"
            }`}
          >
            {activeStatus}
          </p>
        ) : null}
      </div>
    </div>
  );
}
