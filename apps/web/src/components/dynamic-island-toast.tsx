"use client";

import { createContext, useContext, useState, useCallback, ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, Info, AlertTriangle, X, Loader2 } from "lucide-react";
import { usePersonalization } from "@/lib/personalization";
import {
  computeToastTickerTiming,
  TOAST_TICKER_CYCLES,
  TOAST_TICKER_GAP_PX,
  TOAST_TICKER_START_PAUSE_MS,
  type ToastTickerTiming,
} from "@/lib/toast-ticker";
import { useIsMounted } from "@/lib/use-is-mounted";
import { useReducedMotion } from "@/lib/use-reduced-motion";

export type ToastType = "success" | "error" | "info" | "warning" | "loading";

export interface ToastItem {
  id: string;
  type: ToastType;
  title: string;
  description?: string;
  duration?: number;
}

interface ToastContextValue {
  show: (item: Omit<ToastItem, "id">) => string;
  success: (title: string, description?: string) => string;
  error: (title: string, description?: string) => string;
  info: (title: string, description?: string) => string;
  warning: (title: string, description?: string) => string;
  dismiss: (id?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

// Global dispatcher to allow calling toast.success(...) anywhere (even outside react components)
type Listener = (action: { type: "add"; item: ToastItem } | { type: "dismiss"; id?: string }) => void;
const listeners = new Set<Listener>();

type ToastOptions = {
  id?: string;
  description?: string;
  duration?: number;
};

function triggerToast(
  type: ToastType,
  title: string,
  descOrOpts?: string | ToastOptions,
) {
  const desc = typeof descOrOpts === "string" ? descOrOpts : descOrOpts?.description;
  const id = (typeof descOrOpts === "object" && descOrOpts?.id) || Math.random().toString(36).slice(2, 9);
  const duration = (typeof descOrOpts === "object" && descOrOpts?.duration) || (type === "error" ? 4000 : 3400);

  listeners.forEach((l) =>
    l({
      type: "add",
      item: { id, type, title, description: desc, duration },
    })
  );
  return id;
}

// Callable function + static methods signature to perfectly match sonner API
function toastFn(title: string, descOrOpts?: string | ToastOptions) {
  return triggerToast("info", title, descOrOpts);
}

toastFn.success = (title: string, descOrOpts?: string | ToastOptions) =>
  triggerToast("success", title, descOrOpts);

toastFn.error = (title: string, descOrOpts?: string | ToastOptions) =>
  triggerToast("error", title, descOrOpts);

toastFn.info = (title: string, descOrOpts?: string | ToastOptions) =>
  triggerToast("info", title, descOrOpts);

toastFn.warning = (title: string, descOrOpts?: string | ToastOptions) =>
  triggerToast("warning", title, descOrOpts);

toastFn.loading = (title: string, descOrOpts?: string | ToastOptions) =>
  triggerToast("loading", title, descOrOpts);

toastFn.dismiss = (id?: string) => {
  listeners.forEach((l) => l({ type: "dismiss", id }));
};

export const toast = toastFn;

export function DynamicIslandToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const listener: Listener = (action) => {
      if (action.type === "add") {
        setToasts([action.item]); // Dynamic island showcases 1 primary active morph at a time
      } else if (action.type === "dismiss") {
        if (action.id) {
          setToasts((prev) => prev.filter((t) => t.id !== action.id));
        } else {
          setToasts([]);
        }
      }
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const dismiss = useCallback((id?: string) => {
    if (id) {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    } else {
      setToasts([]);
    }
  }, []);

  const show = useCallback(
    ({ type, title, description, duration = 3400 }: Omit<ToastItem, "id">) => {
      const id = Math.random().toString(36).slice(2, 9);
      setToasts([{ id, type, title, description, duration }]);
      return id;
    },
    []
  );

  return (
    <ToastContext.Provider
      value={{
        show,
        success: (title, desc) => show({ type: "success", title, description: desc }),
        error: (title, desc) => show({ type: "error", title, description: desc }),
        info: (title, desc) => show({ type: "info", title, description: desc }),
        warning: (title, desc) => show({ type: "warning", title, description: desc }),
        dismiss,
      }}
    >
      {children}
      <DynamicIslandContainer toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within DynamicIslandToastProvider");
  return ctx;
}

/** Extra top clearance so toasts slide under a visible call island instead of overlapping it. */
function useCallIslandClearance(): number {
  const [mode, setMode] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setMode(document.documentElement.dataset.callIsland ?? null);
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-call-island"] });
    return () => observer.disconnect();
  }, []);
  if (mode === "expanded") return 340;
  if (mode === "banner") return 96;
  if (mode === "compact") return 52;
  return 0;
}

/**
 * Conditional "living text" trading-ticker marquee for notification pill titles.
 * Keeps exact typography and pill geometry intact; only activates when `scrollWidth > clientWidth`,
 * running 2 smooth linear cycles before auto-dismiss.
 */
function ToastTickerTitle({
  toastId,
  text,
  baseDurationMs,
  onTimingChange,
}: {
  toastId: string;
  text: string;
  baseDurationMs: number;
  onTimingChange: (toastId: string, dismissMs: number) => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const reducedMotion = useReducedMotion();
  const [timing, setTiming] = useState<ToastTickerTiming>(() => ({
    overflows: false,
    shouldAnimate: false,
    travelPx: 0,
    cycleDurationMs: 0,
    totalAutoDismissMs: baseDurationMs,
  }));

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const measure = measureRef.current;
    if (!viewport || !measure) return;

    const recompute = () => {
      const next = computeToastTickerTiming({
        scrollWidth: measure.scrollWidth,
        clientWidth: viewport.clientWidth,
        baseDurationMs,
        reducedMotion,
      });
      setTiming(next);
      onTimingChange(toastId, next.totalAutoDismissMs);
    };

    recompute();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(recompute);
    observer.observe(viewport);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [toastId, text, baseDurationMs, reducedMotion, onTimingChange]);

  const textClass =
    "text-[13.5px] font-semibold text-neutral-900 dark:text-white tracking-[-0.015em] leading-snug whitespace-nowrap";

  return (
    <div
      ref={viewportRef}
      title={text}
      aria-label={text}
      data-toast-ticker={timing.shouldAnimate ? "active" : timing.overflows ? "overflow-static" : "fit"}
      className={
        timing.shouldAnimate
          ? "relative overflow-hidden min-w-0 [mask-image:linear-gradient(to_right,transparent_0,black_6px,black_calc(100%-10px),transparent_100%)]"
          : "relative overflow-hidden min-w-0"
      }
    >
      {timing.shouldAnimate ? (
        <motion.div
          key={`${toastId}:${timing.travelPx}`}
          className="inline-flex items-center will-change-transform"
          style={{ gap: `${TOAST_TICKER_GAP_PX}px` }}
          initial={{ x: 0 }}
          animate={{ x: -timing.travelPx }}
          transition={{
            x: {
              delay: TOAST_TICKER_START_PAUSE_MS / 1000,
              duration: timing.cycleDurationMs / 1000,
              ease: "linear",
              repeat: TOAST_TICKER_CYCLES - 1,
              repeatType: "loop",
            },
          }}
        >
          <span ref={measureRef} className={textClass}>
            {text}
          </span>
          <span aria-hidden="true" className={textClass}>
            {text}
          </span>
        </motion.div>
      ) : (
        <span ref={measureRef} className={`${textClass} block truncate`}>
          {text}
        </span>
      )}
    </div>
  );
}

/**
 * Dynamic Island Glass Toast Container:
 * - Starts as a tiny compact black/frosted dot (40px)
 * - Expands organically left and right with Apple fluid spring physics
 * - Shows vivid badge + crisp typography + subtle close
 * - On exit: Morphs back down to small pill before fading away
 */
function DynamicIslandContainer({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  const active = toasts[toasts.length - 1];
  const { toastPosition } = usePersonalization();
  const mounted = useIsMounted();
  const callIslandClearance = useCallIslandClearance();
  const [dismissOverride, setDismissOverride] = useState<{ id: string; ms: number } | null>(null);

  const handleTickerTiming = useCallback((toastId: string, dismissMs: number) => {
    setDismissOverride((prev) => (prev && prev.id === toastId && prev.ms === dismissMs ? prev : { id: toastId, ms: dismissMs }));
  }, []);

  const effectiveDuration =
    active && dismissOverride?.id === active.id
      ? dismissOverride.ms
      : (active?.duration ?? 3400);

  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      onDismiss(active.id);
    }, effectiveDuration);
    return () => clearTimeout(timer);
  }, [active, effectiveDuration, onDismiss]);

  if (!mounted) return null;

  // Position placement calculated relative to middle column & right aside
  const isTop = toastPosition === "top-middle" || toastPosition === "top-right";

  // Desktop layout alignment wrapper classes
  // Note: AppShell has `max-w-[1280px] mx-auto`.
  // Aside is `w-[340px] pt-16 pb-6 pr-4 pl-6`.
  // The Quick Actions card width is 300px (340px - 16px - 24px).
  // Relative to the right side of the screen:
  // Card right edge = `max(0px, (100vw - 1280px) / 2) + 16px`.
  // Card center = `max(0px, (100vw - 1280px) / 2) + 16px + 150px` = `max(0px, (100vw - 1280px) / 2) + 166px`.
  const containerAlignment = (() => {
    switch (toastPosition) {
      case "top-middle":
        // Centered over middle column header
        return "top-3 sm:top-4 inset-x-0 justify-center";
      case "bottom-right":
        // Exactly centered over the Quick Actions panel:
        // By positioning right at the center of the card and using -translate-x-1/2, it is 100% mathematically centered regardless of pill width!
        return "bottom-6 sm:bottom-8 inset-x-0 justify-center xl:inset-x-auto xl:right-[calc(max(0px,(100vw-1280px)/2)+166px)] xl:translate-x-1/2";
      case "top-right":
        // Centered directly above the Quick Actions box with clear vertical space:
        return "top-2.5 sm:top-3 inset-x-0 justify-center xl:inset-x-auto xl:right-[calc(max(0px,(100vw-1280px)/2)+166px)] xl:translate-x-1/2";
      case "bottom-middle":
      default:
        // Exactly centered over middle activity card (accounting for desktop left rail & right aside)
        return "bottom-6 sm:bottom-8 inset-x-0 justify-center md:pl-[88px] lg:pl-[252px] xl:pr-[340px]";
    }
  })();

  return (
    <div
      aria-live="polite"
      style={isTop && callIslandClearance > 0 ? { marginTop: callIslandClearance } : undefined}
      className={`fixed ${containerAlignment} z-[9999] pointer-events-none flex transition-all duration-300`}
    >
      <AnimatePresence mode="wait">
        {active && (
          <motion.div
            key={active.id}
            layout
            // Dynamic Island Physics: Enter from compact pill -> Expand fluidly left & right -> Collapse on exit
            initial={{
              opacity: 0,
              scaleX: 0.2,
              scaleY: 0.5,
              y: isTop ? -18 : 18,
              filter: "blur(8px)",
            }}
            animate={{
              opacity: 1,
              scaleX: 1,
              scaleY: 1,
              y: 0,
              filter: "blur(0px)",
              transition: {
                type: "spring",
                stiffness: 440,
                damping: 24,
                mass: 0.7,
              },
            }}
            exit={{
              opacity: 0,
              scaleX: 0.25,
              scaleY: 0.5,
              y: isTop ? -12 : 12,
              filter: "blur(6px)",
              transition: {
                type: "spring",
                stiffness: 480,
                damping: 28,
                duration: 0.2,
              },
            }}
            className="pointer-events-auto relative flex items-center gap-3 pl-3 pr-4 py-2.5 rounded-full select-none cursor-default max-w-[92vw] sm:max-w-[460px] backdrop-blur-2xl backdrop-saturate-[180%] bg-white/[0.86] dark:bg-[#121217]/75 border border-white/75 dark:border-white/[0.14] shadow-[0_10px_30px_-6px_rgba(15,23,42,0.16),0_0_0_1px_rgba(15,23,42,0.06),inset_0_1px_0_rgba(255,255,255,0.9)] dark:shadow-[0_24px_50px_-12px_rgba(0,0,0,0.7),0_8px_20px_-4px_rgba(0,0,0,0.5),inset_0_1px_1px_0_rgba(255,255,255,0.22),inset_0_-1px_1px_0_rgba(0,0,0,0.3)] transition-colors duration-200"
          >
            {/* Apple Vibrant Leading Badge */}
            <motion.div
              initial={{ scale: 0.4, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ delay: 0.08, type: "spring", stiffness: 450, damping: 20 }}
              className="shrink-0"
            >
              {active.type === "success" && (
                <div className="size-6 sm:size-[26px] rounded-full bg-success text-white grid place-items-center">
                  <Check className="size-3.5 stroke-[3]" />
                </div>
              )}
              {active.type === "error" && (
                <div className="size-6 sm:size-[26px] rounded-full bg-destructive text-white grid place-items-center">
                  <X className="size-3.5 stroke-[3]" />
                </div>
              )}
              {active.type === "info" && (
                <div className="size-6 sm:size-[26px] rounded-full bg-sky-500 text-white grid place-items-center">
                  <Info className="size-3.5 stroke-[2.5]" />
                </div>
              )}
              {active.type === "warning" && (
                <div className="size-6 sm:size-[26px] rounded-full bg-slate-800 dark:bg-slate-700 text-white grid place-items-center">
                  <AlertTriangle className="size-3.5 stroke-[2.5]" />
                </div>
              )}
              {active.type === "loading" && (
                <div className="size-6 sm:size-[26px] rounded-full bg-primary/10 text-primary grid place-items-center">
                  <Loader2 className="size-3.5 animate-spin" />
                </div>
              )}
            </motion.div>

            {/* Content with spring slide-in */}
            <motion.div
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: 0.12, duration: 0.2 }}
              className="flex flex-col min-w-0 pr-1 text-left"
            >
              <ToastTickerTitle
                toastId={active.id}
                text={active.title}
                baseDurationMs={active.duration ?? 3400}
                onTimingChange={handleTickerTiming}
              />
              {active.description && (
                <span className="text-[12px] text-neutral-500 dark:text-neutral-400 leading-snug line-clamp-2">
                  {active.description}
                </span>
              )}
            </motion.div>

            {/* Subtle Apple Circular Dismiss Button */}
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => onDismiss(active.id)}
              className="size-5 rounded-full bg-black/[0.07] hover:bg-black/[0.12] dark:bg-white/10 dark:hover:bg-white/20 text-slate-600 hover:text-slate-900 dark:text-neutral-400 dark:hover:text-white grid place-items-center shrink-0 ml-auto transition-colors cursor-pointer"
            >
              <X className="size-3 stroke-[2.5]" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}