"use client";

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PLATFORM_NAMES, PLATFORMS, PLATFORMS_OR } from "@/lib/platforms";
import { useReducedMotion } from "@/lib/use-reduced-motion";

const NAMES = PLATFORMS.map((p) => PLATFORM_NAMES[p]);
const STEP_MS = 900;
const EASE = [0.16, 1, 0.3, 1] as const;

/**
 * The platform in the hero's "Pay anyone on X.": once the headline has landed, it plays through every
 * platform and settles back on the first. One pass, under five seconds, so nothing keeps moving (WCAG
 * 2.2.2); the chips under the headline list every platform for good, and screen readers get them as
 * text. The width eases between names, measured from hidden copies at the headline's size.
 */
export function PlatformCycle({ startAfter = 1400 }: { startAfter?: number }) {
  const reduce = useReducedMotion();
  const [index, setIndex] = useState(0);
  const measure = useRef<HTMLSpanElement>(null);
  const [widths, setWidths] = useState<number[] | null>(null);

  useLayoutEffect(() => {
    const el = measure.current;
    if (!el) return;
    const read = () => setWidths(Array.from(el.children, (child) => child.getBoundingClientRect().width));
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (reduce) return;
    const timers = NAMES.map((_, i) => window.setTimeout(() => setIndex((i + 1) % NAMES.length), startAfter + i * STEP_MS));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [reduce, startAfter]);

  const name = NAMES[index];
  return (
    <>
      <span className="sr-only">{PLATFORMS_OR}</span>
      <span ref={measure} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 whitespace-nowrap">
        {NAMES.map((each) => (
          <span key={each} className="inline-block">
            {each}
          </span>
        ))}
      </span>
      <motion.span
        aria-hidden="true"
        className="relative inline-block text-left whitespace-nowrap"
        animate={widths ? { width: widths[index] } : undefined}
        transition={{ duration: 0.45, ease: EASE }}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={name}
            className="inline-block"
            initial={{ opacity: 0, y: "0.3em", filter: "blur(8px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            exit={{ opacity: 0, y: "-0.3em", filter: "blur(8px)" }}
            transition={{ duration: 0.4, ease: EASE }}
          >
            {name}
          </motion.span>
        </AnimatePresence>
      </motion.span>
    </>
  );
}
