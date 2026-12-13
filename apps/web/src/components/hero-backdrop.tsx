"use client";

import { useEffect, useRef } from "react";
import { motion, useScroll, useTransform } from "motion/react";
import { useReducedMotion } from "@/lib/use-reduced-motion";

/**
 * Clean architectural Base Blue dot-matrix backdrop for the hero: crisp neutral canvas up top,
 * a subtle pointer-reactive Base Blue dot field, and a soft Base Blue horizon mist along the
 * bottom edge of the first viewport. Zero heavy corner blobs or concentric rings. The backdrop
 * is exactly one viewport tall on any screen and fades away within the first stretch of
 * scrolling, so the blue treatment never lingers half-scrolled behind the sections below.
 */
export function HeroBackdrop() {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();

  // Opacity-only scroll fade (no movement, so it stays on for reduced motion): fully dissolved
  // after roughly a quarter of a viewport of scrolling.
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end start"] });
  const opacity = useTransform(scrollYProgress, [0, 0.25], [1, 0]);

  useEffect(() => {
    const backdrop = ref.current;
    if (!backdrop || reduce) return;
    let frame = 0;
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = backdrop.getBoundingClientRect();
        const x = event.clientX - box.left;
        const y = event.clientY - box.top;
        if (y < 0 || y > box.height) {
          delete backdrop.dataset.lit;
          return;
        }
        backdrop.style.setProperty("--spot-x", `${x}px`);
        backdrop.style.setProperty("--spot-y", `${y}px`);
        backdrop.dataset.lit = "";
      });
    };
    const leave = () => {
      cancelAnimationFrame(frame);
      delete backdrop.dataset.lit;
    };
    window.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", leave);
    };
  }, [reduce]);

  return (
    <motion.div ref={ref} aria-hidden="true" style={{ opacity }} className="group/backdrop pointer-events-none absolute inset-x-0 top-0 -z-10 h-svh overflow-hidden">
      {/* Architectural dot matrix across the hero stage, softly masked around the center copy */}
      <div
        className="absolute inset-0 bg-[radial-gradient(circle,rgba(0,82,255,0.22)_1px,transparent_1.35px)] bg-[length:20px_20px] opacity-65 dark:bg-[radial-gradient(circle,rgba(96,165,250,0.22)_1px,transparent_1.35px)] dark:opacity-50"
        style={{
          WebkitMaskImage: "radial-gradient(ellipse 88% 72% at 50% 44%, rgba(0,0,0,0.18) 0%, rgba(0,0,0,0.85) 56%, transparent 94%)",
          maskImage: "radial-gradient(ellipse 88% 72% at 50% 44%, rgba(0,0,0,0.18) 0%, rgba(0,0,0,0.85) 56%, transparent 94%)",
        }}
      />

      {/* Pointer-lit Base Blue dot highlight */}
      <div
        className="absolute inset-0 bg-[radial-gradient(circle,#0052ff_1.2px,transparent_1.6px)] bg-[length:20px_20px] opacity-0 transition-opacity duration-500 group-data-[lit]/backdrop:opacity-55 dark:bg-[radial-gradient(circle,#60a5fa_1.2px,transparent_1.6px)]"
        style={{
          WebkitMaskImage: "radial-gradient(200px circle at var(--spot-x, 50%) var(--spot-y, 30%), #000, transparent 72%)",
          maskImage: "radial-gradient(200px circle at var(--spot-x, 50%) var(--spot-y, 30%), #000, transparent 72%)",
        }}
      />

      {/* Clean luminous Base Blue horizon glow along the bottom edge of the first viewport */}
      <div className="absolute inset-x-0 bottom-0 h-56 bg-[radial-gradient(75%_90%_at_50%_100%,rgba(0,82,255,0.16)_0%,rgba(0,82,255,0.06)_46%,transparent_78%)] dark:bg-[radial-gradient(75%_90%_at_50%_100%,rgba(0,82,255,0.28)_0%,rgba(0,82,255,0.1)_48%,transparent_78%)]" />
      <div className="absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-border to-transparent" />
    </motion.div>
  );
}
