"use client";

import { useEffect, useRef } from "react";
import { useReducedMotion } from "@/lib/use-reduced-motion";

/**
 * Behind the top of the landing page: two pools of cobalt light, drifting the way glaze sits on
 * porcelain, and a field of dots that the pointer lights up in ultramarine. Decorative; with reduced
 * motion it holds still and the pointer leaves it alone.
 */
export function HeroBackdrop() {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();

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
    <div ref={ref} aria-hidden="true" className="group/backdrop pointer-events-none absolute inset-x-0 top-0 -z-10 h-[68rem] overflow-hidden">
      {/* Soft, non-neon porcelain atmospheric washes */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_55%_42%_at_74%_24%,rgba(14,165,233,0.085),transparent_72%),radial-gradient(ellipse_48%_38%_at_18%_28%,rgba(37,99,235,0.045),transparent_72%)] dark:bg-[radial-gradient(ellipse_55%_42%_at_74%_24%,rgba(56,189,248,0.08),transparent_72%),radial-gradient(ellipse_48%_38%_at_18%_28%,rgba(59,130,246,0.05),transparent_72%)]" />

      {/* Subtle architectural concentric rings behind the hero card */}
      <div className="absolute inset-0 [mask-image:radial-gradient(ellipse_68%_50%_at_65%_26%,#000_15%,transparent_75%)]">
        <div className="absolute left-1/2 top-[15rem] -translate-x-1/2 md:left-[68%] md:top-[17rem] size-[34rem] rounded-full border border-slate-900/[0.04] dark:border-white/[0.045]" />
        <div className="absolute left-1/2 top-[15rem] -translate-x-1/2 md:left-[68%] md:top-[17rem] -mt-16 size-[42rem] rounded-full border border-slate-900/[0.03] dark:border-white/[0.035]" />
        <div className="absolute left-1/2 top-[15rem] -translate-x-1/2 md:left-[68%] md:top-[17rem] -mt-32 size-[50rem] rounded-full border border-slate-900/[0.025] dark:border-white/[0.025]" />
      </div>

      {/* Interactive dot matrix */}
      <div className="absolute inset-0 bg-[radial-gradient(circle,var(--dot-field)_1px,transparent_1.5px)] bg-[length:22px_22px] opacity-25 [mask-image:radial-gradient(ellipse_70%_52%_at_50%_30%,#000_10%,transparent_70%)]" />
      <div className="absolute inset-0 bg-[radial-gradient(circle,var(--dot)_1.1px,transparent_1.6px)] bg-[length:22px_22px] opacity-0 transition-opacity duration-500 group-data-[lit]/backdrop:opacity-40 [mask-image:radial-gradient(180px_circle_at_var(--spot-x,50%)_var(--spot-y,30%),#000,transparent_70%)]" />
    </div>
  );
}
