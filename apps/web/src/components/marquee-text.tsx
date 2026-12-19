"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * iOS-style marquee for a single-line label that can overflow its container: when the text fits
 * it renders completely still; when it clips on narrow viewports, it glides out and back like a
 * long music-player title so nothing wraps onto 2-3 lines or truncates with "...".
 */
export function MarqueeText({ text, className }: { text: string; className?: string }) {
  const outerRef = useRef<HTMLSpanElement>(null);
  const innerRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const update = () => {
      const shift = inner.scrollWidth - outer.clientWidth;
      if (shift > 1) {
        inner.style.setProperty("--marquee-shift", `${-shift}px`);
        inner.classList.add("fazer-marquee");
      } else {
        inner.classList.remove("fazer-marquee");
        inner.style.removeProperty("--marquee-shift");
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(outer);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [text]);

  return (
    <span ref={outerRef} className={cn("block min-w-0 overflow-hidden whitespace-nowrap", className)}>
      <span ref={innerRef} className="inline-block whitespace-nowrap">{text}</span>
    </span>
  );
}
