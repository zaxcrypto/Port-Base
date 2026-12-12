"use client";

import { useEffect, useRef, useState } from "react";
import type { ColorPalette } from "@/lib/personalization";
import { LOCK_MASCOT_CYCLE_MS, LOCK_MASCOT_THEMES, mascotSphereBackground, mascotThemeIndexForPalette, nextMascotThemeIndex } from "@/lib/lock-mascot-themes";

export type FazerLockMascotReaction = "idle" | "typing" | "success" | "error";

export function FazerLockMascot({ activePalette, reaction = "idle", shakeKey = 0, compact = false }: {
  activePalette: ColorPalette;
  reaction?: FazerLockMascotReaction;
  shakeKey?: number;
  compact?: boolean;
}) {
  const [themeIndex, setThemeIndex] = useState(() => mascotThemeIndexForPalette(activePalette));
  const [blinking, setBlinking] = useState(false);
  const [paused, setPaused] = useState(false);

  const [seenPalette, setSeenPalette] = useState(activePalette);
  if (seenPalette !== activePalette) {
    setSeenPalette(activePalette);
    setThemeIndex(mascotThemeIndexForPalette(activePalette));
  }

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setPaused(media.matches || document.hidden);
    sync();
    media.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      media.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => setThemeIndex((index) => nextMascotThemeIndex(index)), LOCK_MASCOT_CYCLE_MS);
    return () => clearInterval(timer);
  }, [paused]);

  useEffect(() => {
    if (paused) return;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;
    const timer = setInterval(() => {
      setBlinking(true);
      closeTimer = setTimeout(() => setBlinking(false), 140);
    }, 3500);
    return () => {
      clearInterval(timer);
      if (closeTimer) clearTimeout(closeTimer);
    };
  }, [paused]);

  const theme = LOCK_MASCOT_THEMES[themeIndex];
  const orbClass = reaction === "success" ? "fazer-mascot-bounce" : reaction === "error" ? "fazer-mascot-shake" : paused ? "" : "fazer-mascot-breathe";

  return (
    <div className="pointer-events-none select-none absolute inset-x-0 bottom-0 z-0 flex justify-center overflow-hidden" aria-hidden="true">
      <div
        key={reaction === "error" ? `shake-${shakeKey}` : "calm"}
        className={`${compact ? "size-[84px] translate-y-[52px]" : "size-[96px] translate-y-[58px]"} relative rounded-full ${orbClass}`}
      >
        <div
          className="absolute inset-0 rounded-full transition-[background,background-color] duration-600 ease-in-out"
          style={{ backgroundColor: theme.base, transition: "background-color 600ms ease", boxShadow: "inset 0 -8px 14px rgba(0,0,0,0.28), inset 0 2px 4px rgba(255,255,255,0.14)" }}
        />
        <div
          className="absolute inset-0 rounded-full"
          style={{ background: "radial-gradient(circle at 30% 22%, rgba(255,255,255,0.14), transparent 32%), radial-gradient(circle at 72% 78%, rgba(0,0,0,0.28), transparent 42%)" }}
        />
        <div className={`absolute left-1/2 top-[16%] flex -translate-x-1/2 gap-[13px] transition-transform duration-150 ${reaction === "typing" ? "-translate-y-[2.5px]" : ""}`}>
          {[0, 1].map((eye) => (
            <span
              key={eye}
              className="block h-[16px] w-[7px] rounded-full bg-white shadow-[inset_0_-1px_2px_rgba(0,0,0,0.12)] transition-transform duration-120 ease-in"
              style={{ transform: blinking ? "scaleY(0.1)" : "scaleY(1)", transitionDuration: "120ms" }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * The centered lock-screen orb floating above the unlock prompt: same mascot language as the
 * bottom-peek mascot, but a clean free-floating sphere. Eyes follow the cursor with lightweight
 * rAF-throttled pointer tracking (a few pixels at most, one state write per frame) and blink
 * every few seconds; all motion pauses for reduced-motion users and hidden tabs. Elevation is
 * soft and light - no heavy black drop-shadows.
 */
export function FazerLockOrb({ activePalette, reaction = "idle", shakeKey = 0, size = 88 }: {
  activePalette: ColorPalette;
  reaction?: FazerLockMascotReaction;
  shakeKey?: number;
  size?: number;
}) {
  const theme = LOCK_MASCOT_THEMES[mascotThemeIndexForPalette(activePalette)];
  const ref = useRef<HTMLDivElement>(null);
  const [blinking, setBlinking] = useState(false);
  const [paused, setPaused] = useState(false);
  const [gaze, setGaze] = useState({ x: 0, y: 0 });

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setPaused(media.matches || document.hidden);
    sync();
    media.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      media.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  useEffect(() => {
    if (paused) return;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;
    const timer = setInterval(() => {
      setBlinking(true);
      closeTimer = setTimeout(() => setBlinking(false), 140);
    }, 3500);
    return () => {
      clearInterval(timer);
      if (closeTimer) clearTimeout(closeTimer);
    };
  }, [paused]);

  useEffect(() => {
    if (paused) return;
    let raf = 0;
    const onMove = (event: PointerEvent) => {
      if (raf !== 0) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        const rect = ref.current?.getBoundingClientRect();
        if (!rect) return;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dx = event.clientX - cx;
        const dy = event.clientY - cy;
        const dist = Math.hypot(dx, dy) || 1;
        // Eyes settle when the cursor is on the orb itself, otherwise lean a few px toward it.
        if (dist < 28) {
          setGaze({ x: 0, y: 0 });
          return;
        }
        const reach = Math.min(3, dist / 60);
        setGaze({ x: (dx / dist) * reach, y: (dy / dist) * reach });
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (raf !== 0) window.cancelAnimationFrame(raf);
    };
  }, [paused]);

  const orbClass = reaction === "success" ? "fazer-mascot-bounce" : reaction === "error" ? "fazer-mascot-shake" : paused ? "" : "fazer-mascot-breathe";
  const typingDip = reaction === "typing" ? 2.5 : 0;

  return (
    <div ref={ref} aria-hidden="true" className="pointer-events-none relative select-none" style={{ width: size, height: size }}>
      <div
        key={reaction === "error" ? `shake-${shakeKey}` : "calm"}
        className={`absolute inset-0 rounded-full ${orbClass}`}
        style={{
          background: mascotSphereBackground(theme),
          boxShadow: "inset 0 -6px 12px rgba(0,0,0,0.14), inset 0 2px 5px rgba(255,255,255,0.22), 0 10px 24px rgba(15,23,42,0.10)",
        }}
      >
        <div
          className="absolute left-1/2 top-[20%] flex gap-[12px]"
          style={{ transform: `translateX(-50%) translate(${gaze.x}px, ${gaze.y + typingDip}px)`, transition: "transform 90ms linear" }}
        >
          {[0, 1].map((eye) => (
            <span
              key={eye}
              className="block h-[15px] w-[7px] rounded-full bg-white"
              style={{ transform: blinking ? "scaleY(0.1)" : "scaleY(1)", transition: "transform 120ms ease-in" }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
