"use client";

import { ArrowDownToLine, SendHorizonal } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * iPhone-style swipe actions for the wallet asset rows. Drag right-to-left to reveal the red
 * Send action, left-to-right for the blue Receive action; releasing past the trigger distance
 * fires it. Touch is the primary input, but horizontal mouse drags answer too so the gesture
 * can be tried in a narrow desktop browser - nothing renders any differently for it.
 *
 * Smoothness contract: the foreground row and both reveal panels are mutated through direct DOM
 * refs (`translate3d`, opacity, scale) so a drag never re-renders React per pixel. The only state
 * is `dragging`, flipped once on capture and once on release for z-index/transition toggling.
 * Vertical scrolling is never intercepted: `touch-action: pan-y` leaves vertical panning to the
 * browser natively, and a clear vertical first-move locks the gesture out entirely.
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
  /** A tap is a press that never locked an axis: quick up-down or a small ambiguous move.
   * Vertical scrolls lock the gesture out before this can fire, so taps never trigger while
   * the page is scrolling. */
  onTap?: () => void;
  className?: string;
  children: ReactNode;
}) {
  // The only React state: flipped on gesture capture and release so the row gains z-index and
  // the snap-back transition. Every per-pixel update goes through the refs below instead.
  const [dragging, setDragging] = useState(false);
  const suppressClickUntilRef = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<HTMLDivElement>(null);
  const receivePanelRef = useRef<HTMLDivElement>(null);
  const receiveIconRef = useRef<SVGSVGElement>(null);
  const receiveLabelRef = useRef<HTMLSpanElement>(null);
  const sendPanelRef = useRef<HTMLDivElement>(null);
  const sendIconRef = useRef<SVGSVGElement>(null);
  const sendLabelRef = useRef<HTMLSpanElement>(null);
  const gesture = useRef({
    active: false,
    captured: false,
    axis: null as "x" | "y" | null,
    startX: 0,
    startY: 0,
    anchorX: 0,
    x: 0,
    hapticFired: false,
  });

  const enabled = Boolean(onSend || onReceive || onTap);

  const resetGesture = () => {
    gesture.current.active = false;
    gesture.current.captured = false;
    gesture.current.axis = null;
    gesture.current.anchorX = 0;
    gesture.current.x = 0;
    gesture.current.hapticFired = false;
  };

  /** GPU-composited per-pixel updates: transform + reveal opacity/scale, zero React renders. */
  const applyDragX = (x: number) => {
    const fg = fgRef.current;
    if (fg) fg.style.transform = x === 0 ? "" : `translate3d(${x}px, 0, 0)`;
    const progress = Math.min(1, Math.abs(x) / TRIGGER_PX);
    const detailOpacity = String(0.45 + progress * 0.55);
    const iconScale = `scale(${0.8 + progress * 0.2})`;
    const receivePanel = receivePanelRef.current;
    if (receivePanel) receivePanel.style.opacity = x > 0 ? "1" : "0";
    const sendPanel = sendPanelRef.current;
    if (sendPanel) sendPanel.style.opacity = x < 0 ? "1" : "0";
    const receiveIcon = receiveIconRef.current;
    if (receiveIcon) {
      receiveIcon.style.opacity = detailOpacity;
      receiveIcon.style.transform = iconScale;
    }
    const receiveLabel = receiveLabelRef.current;
    if (receiveLabel) receiveLabel.style.opacity = detailOpacity;
    const sendIcon = sendIconRef.current;
    if (sendIcon) {
      sendIcon.style.opacity = detailOpacity;
      sendIcon.style.transform = iconScale;
    }
    const sendLabel = sendLabelRef.current;
    if (sendLabel) sendLabel.style.opacity = detailOpacity;
  };

  /** Clears every inline style the drag wrote, so the transition class animates back to rest. */
  const resetVisuals = () => {
    const fg = fgRef.current;
    if (fg) {
      fg.style.transition = "";
      fg.style.willChange = "";
      fg.style.transform = "";
    }
    if (rootRef.current) {
      rootRef.current.style.touchAction = enabled ? "pan-y" : "";
    }
    for (const ref of [receivePanelRef, sendPanelRef]) {
      if (ref.current) ref.current.style.opacity = "";
    }
    for (const ref of [receiveIconRef, sendIconRef]) {
      if (ref.current) {
        ref.current.style.opacity = "";
        ref.current.style.transform = "";
      }
    }
    for (const ref of [receiveLabelRef, sendLabelRef]) {
      if (ref.current) ref.current.style.opacity = "";
    }
  };

  const cancelGesture = () => {
    resetGesture();
    setDragging(false);
    resetVisuals();
  };

  const cancelRef = useRef(cancelGesture);
  useEffect(() => {
    cancelRef.current = cancelGesture;
  });

  // Termination guarantee: a swipe must never strand the row mid-travel. Pointer capture covers
  // the normal path, but emulation quirks, missed captures and window-level interruptions are
  // all caught here - pointerup anywhere commits (or taps), pointercancel/blur anywhere snaps
  // back without ever firing an action (the row-level handlers run first and deactivate the
  // gesture, so these no-op then).
  useEffect(() => {
    if (!enabled) return;
    const terminate = (event: globalThis.PointerEvent) => {
      const state = gesture.current;
      if (!state.active) return;
      const x = state.x;
      const dx = event.clientX - state.startX;
      const dy = event.clientY - state.startY;
      const fire =
        x <= -TRIGGER_PX && onSend ? onSend : x >= TRIGGER_PX && onReceive ? onReceive : null;
      const wasTap = !state.captured && state.axis === null && Math.hypot(dx, dy) < 10;
      if (event.pointerType === "touch" && (fire || wasTap)) {
        suppressClickUntilRef.current = Date.now() + 400;
      }
      cancelRef.current();
      if (fire) fire();
      else if (wasTap) onTap?.();
    };
    const cancel = () => {
      if (!gesture.current.active) return;
      cancelRef.current();
    };
    window.addEventListener("pointerup", terminate);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("pointerup", terminate);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
    };
  }, [enabled, onSend, onReceive, onTap]);

  // Scroll protection: once horizontal capture wins, vertical page scrolling is cancelled for
  // the rest of the gesture. `touch-action: pan-y` governs only the initial arbitration, so a
  // native non-passive touchmove listener is what can still preventDefault mid-gesture.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !enabled || !dragging) return;
    const preventScroll = (event: TouchEvent) => {
      if (gesture.current.captured) event.preventDefault();
    };
    el.addEventListener("touchmove", preventScroll, { passive: false });
    return () => el.removeEventListener("touchmove", preventScroll);
  }, [enabled, dragging]);

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!enabled) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    gesture.current.active = true;
    gesture.current.captured = false;
    gesture.current.axis = null;
    gesture.current.startX = event.clientX;
    gesture.current.startY = event.clientY;
    gesture.current.anchorX = event.clientX;
    gesture.current.x = 0;
    gesture.current.hapticFired = false;
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = gesture.current;
    if (!state.active) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (state.axis === "y") return;
    if (!state.captured) {
      // Axis arbitration: a clear horizontal intent captures the gesture; a clear vertical
      // intent locks to "y" so the page scroll stays 100% native and uninterrupted.
      if (state.axis === null) {
        if (Math.abs(dx) >= 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          state.axis = "x";
          state.captured = true;
          state.anchorX = event.clientX;
          if (fgRef.current) {
            fgRef.current.style.transition = "none";
            fgRef.current.style.willChange = "transform";
          }
          if (rootRef.current) {
            rootRef.current.style.touchAction = "none";
          }
          setDragging(true);
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // synthetic or already-released pointers cannot capture - the gesture still works
          }
        } else if (Math.abs(dy) >= 10 && Math.abs(dy) >= Math.abs(dx)) {
          state.axis = "y";
          state.active = false;
          return;
        } else {
          return;
        }
      }
    }
    const dragDx = event.clientX - state.anchorX;
    let x = rubberBand(dragDx);
    if (!onReceive && x > 0) x = 0;
    if (!onSend && x < 0) x = 0;
    state.x = x;
    applyDragX(x);
    if (!state.hapticFired && Math.abs(x) >= TRIGGER_PX) {
      state.hapticFired = true;
      try {
        navigator.vibrate?.(8);
      } catch {
        // haptics are a nicety, never a failure
      }
    }
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const state = gesture.current;
    if (!state.active) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    const x = state.x;
    const fire = x <= -TRIGGER_PX && onSend ? onSend : x >= TRIGGER_PX && onReceive ? onReceive : null;
    const wasTap = !state.captured && state.axis === null && Math.hypot(dx, dy) < 10;
    if (event.pointerType === "touch" && (fire || wasTap)) {
      suppressClickUntilRef.current = Date.now() + 400;
    }
    cancelGesture();
    if (fire) fire();
    else if (wasTap) onTap?.();
  };

  // A cancelled gesture only ever snaps back - it must never fire a tap or an action.
  const handlePointerCancel = () => {
    if (!gesture.current.active) return;
    cancelGesture();
  };

  return (
    <div
      ref={rootRef}
      className={cn("relative select-none", dragging && "z-30", onTap && "cursor-pointer", className)}
      style={{ touchAction: enabled ? "pan-y" : undefined }}
      onClickCapture={(event) => {
        if (Date.now() < suppressClickUntilRef.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
    >
      {/* Reveal layer: the blue Receive panel anchors left, the red Send panel anchors right;
          the sliding row uncovers exactly one of them at a time. */}
      {enabled ? (
        <div className="absolute inset-0 rounded-[24px] overflow-hidden" aria-hidden>
          <div
            ref={receivePanelRef}
            className="absolute inset-0 flex items-center justify-start pl-5 gap-2 text-white opacity-0"
            style={{
              background:
                "linear-gradient(135deg, #0052FF 0%, #003ab8 100%)",
            }}
          >
            <ArrowDownToLine ref={receiveIconRef} className="size-5 shrink-0" />
            <span ref={receiveLabelRef} className="text-[14px] font-bold tracking-tight">
              Receive
            </span>
          </div>
          <div
            ref={sendPanelRef}
            className="absolute inset-0 flex items-center justify-end pr-5 gap-2 text-white opacity-0"
            style={{
              background:
                "linear-gradient(225deg, var(--destructive) 0%, var(--destructive-hover) 100%)",
            }}
          >
            <span ref={sendLabelRef} className="text-[14px] font-bold tracking-tight">
              Send
            </span>
            <SendHorizonal ref={sendIconRef} className="size-5 shrink-0" />
          </div>
        </div>
      ) : null}

      {/* Foreground row: slides horizontally over the reveal layer via translate3d. */}
      <div
        ref={fgRef}
        className={cn("relative", dragging ? "transform-gpu" : "transition-transform duration-200 ease-out")}
      >
        {children}
      </div>
    </div>
  );
}
