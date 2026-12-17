"use client";

import { ArrowDownToLine, SendHorizonal } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * iPhone-style swipe actions for the wallet asset rows. Drag right-to-left to reveal the red
 * Send action, left-to-right for the blue Receive action; releasing past the trigger distance
 * fires it. Touch is the primary input, but horizontal mouse drags answer too so the gesture
 * can be tried in a narrow desktop browser - nothing renders any differently for it. Vertical
 * scrolling is never intercepted: `touch-action: pan-y` leaves vertical panning to the browser
 * natively, and a clear vertical first-move abandons the gesture.
 */

/** How far the row must travel before release fires the action. */
const TRIGGER_PX = 92;
/** Hard travel cap; beyond it the row rubber-bands. */
const MAX_DRAG_PX = 132;

function rubberBand(x: number): number {
  const sign = Math.sign(x);
  const abs = Math.abs(x);
  if (abs <= MAX_DRAG_PX) return x;
  return sign * (MAX_DRAG_PX + (abs - MAX_DRAG_PX) * 0.25);
}

export function SwipeableRow({
  onSend,
  onReceive,
  onTap,
  className,
  children,
}: {
  onSend?: () => void;
  onReceive?: () => void;
  /** A tap is a press that never captured the gesture horizontally: quick up-down or a small
   * ambiguous move. Vertical scrolls abandon the gesture before this can fire, so taps never
   * trigger while the page is scrolling. */
  onTap?: () => void;
  className?: string;
  children: ReactNode;
}) {
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const gesture = useRef({
    active: false,
    captured: false,
    startX: 0,
    startY: 0,
    x: 0,
    hapticFired: false,
  });

  const enabled = Boolean(onSend || onReceive || onTap);

  const resetGesture = () => {
    gesture.current.active = false;
    gesture.current.captured = false;
    gesture.current.x = 0;
    gesture.current.hapticFired = false;
  };

  const snapBack = () => {
    resetGesture();
    setDragging(false);
    setDragX(0);
  };

  const snapBackRef = useRef(snapBack);
  useEffect(() => {
    snapBackRef.current = snapBack;
  });

  // Termination guarantee: a swipe must never strand the row mid-travel. Pointer capture covers
  // the normal path, but emulation quirks, missed captures and window-level interruptions are
  // all caught here - any pointerup/pointercancel/blur anywhere ends the gesture exactly once
  // (the row-level handler runs first and deactivates the gesture, so these no-op then).
  useEffect(() => {
    if (!enabled) return;
    const terminate = () => {
      const state = gesture.current;
      if (!state.active) return;
      const x = state.x;
      const fire =
        x <= -TRIGGER_PX && onSend ? onSend : x >= TRIGGER_PX && onReceive ? onReceive : null;
      snapBackRef.current();
      fire?.();
    };
    const cancel = () => {
      if (!gesture.current.active) return;
      snapBackRef.current();
    };
    window.addEventListener("pointerup", terminate);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("pointerup", terminate);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
    };
  }, [enabled, onSend, onReceive]);

  // Scroll protection: once horizontal capture wins, vertical page scrolling is cancelled for
  // the rest of the gesture. `touch-action: pan-y` governs only the initial arbitration, so a
  // native non-passive touchmove listener is what can still preventDefault mid-gesture.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !enabled) return;
    const preventScroll = (event: TouchEvent) => {
      if (gesture.current.captured) event.preventDefault();
    };
    el.addEventListener("touchmove", preventScroll, { passive: false });
    return () => el.removeEventListener("touchmove", preventScroll);
  }, [enabled]);

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!enabled) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    gesture.current.active = true;
    gesture.current.captured = false;
    gesture.current.startX = event.clientX;
    gesture.current.startY = event.clientY;
    gesture.current.x = 0;
    gesture.current.hapticFired = false;
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = gesture.current;
    if (!state.active) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.captured) {
      // Direction arbitration: a clear horizontal intent captures the gesture; a clear vertical
      // intent abandons it so the page scroll stays buttery. Ambiguous small moves do nothing.
      if (Math.abs(dx) >= 10 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        state.captured = true;
        setDragging(true);
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // synthetic or already-released pointers cannot capture - the gesture still works
        }
      } else if (Math.abs(dy) >= 10 && Math.abs(dy) > Math.abs(dx)) {
        state.active = false;
        return;
      } else {
        return;
      }
    }
    let x = rubberBand(dx);
    if (!onReceive && x > 0) x = 0;
    if (!onSend && x < 0) x = 0;
    state.x = x;
    setDragX(x);
    if (!state.hapticFired && Math.abs(x) >= TRIGGER_PX) {
      state.hapticFired = true;
      try {
        navigator.vibrate?.(8);
      } catch {
        // haptics are a nicety, never a failure
      }
    }
  };

  const handlePointerEnd = () => {
    const state = gesture.current;
    if (!state.active) return;
    const wasTap = !state.captured;
    const x = state.x;
    const fire =
      x <= -TRIGGER_PX && onSend ? onSend : x >= TRIGGER_PX && onReceive ? onReceive : null;
    snapBack();
    if (fire) {
      fire();
    } else if (wasTap && onTap) {
      onTap();
    }
  };

  const revealSend = dragX < 0;
  const revealReceive = dragX > 0;
  const progress = Math.min(1, Math.abs(dragX) / TRIGGER_PX);

  return (
    <div
      ref={rootRef}
      className={cn("relative select-none", dragging && "z-30", onTap && "cursor-pointer", className)}
      style={{ touchAction: enabled ? "pan-y" : undefined }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
    >
      {/* Reveal layer: the blue Receive panel anchors left, the red Send panel anchors right;
          the sliding row uncovers exactly one of them at a time. */}
      {enabled ? (
        <div className="absolute inset-0 rounded-[24px] overflow-hidden" aria-hidden>
          <div
            className={cn(
              "absolute inset-0 flex items-center justify-start pl-5 gap-2 text-white transition-opacity duration-150",
              revealReceive ? "opacity-100" : "opacity-0",
            )}
            style={{
              background:
                "linear-gradient(135deg, #0052FF 0%, #003ab8 100%)",
            }}
          >
            <ArrowDownToLine
              className="size-5 shrink-0"
              style={{ opacity: 0.45 + progress * 0.55, transform: `scale(${0.8 + progress * 0.2})` }}
            />
            <span
              className="text-[14px] font-bold tracking-tight"
              style={{ opacity: 0.45 + progress * 0.55 }}
            >
              Receive
            </span>
          </div>
          <div
            className={cn(
              "absolute inset-0 flex items-center justify-end pr-5 gap-2 text-white transition-opacity duration-150",
              revealSend ? "opacity-100" : "opacity-0",
            )}
            style={{
              background:
                "linear-gradient(225deg, var(--destructive) 0%, var(--destructive-hover) 100%)",
            }}
          >
            <span
              className="text-[14px] font-bold tracking-tight"
              style={{ opacity: 0.45 + progress * 0.55 }}
            >
              Send
            </span>
            <SendHorizonal
              className="size-5 shrink-0"
              style={{ opacity: 0.45 + progress * 0.55, transform: `scale(${0.8 + progress * 0.2})` }}
            />
          </div>
        </div>
      ) : null}

      {/* Foreground row: slides horizontally over the reveal layer. */}
      <div
        className={cn("relative", !dragging && dragX === 0 && "transition-transform duration-200 ease-out")}
        style={{ transform: dragX === 0 ? undefined : `translateX(${dragX}px)` }}
      >
        {children}
      </div>
    </div>
  );
}
