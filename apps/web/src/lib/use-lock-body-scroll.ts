"use client";

import { useEffect } from "react";

let lockCount = 0;

// Singleton listeners attached once on 0 -> 1 and detached on 1 -> 0 so stacked
// drawers never duplicate window wheel/touchmove/keydown handlers or scan the DOM.
const handleWheel = (e: WheelEvent) => {
  const target = e.target as HTMLElement | null;
  if (target?.closest('[role="dialog"]')) {
    return;
  }
  e.preventDefault();
};

const handleTouchMove = (e: TouchEvent) => {
  const target = e.target as HTMLElement | null;
  if (target?.closest('[role="dialog"]')) {
    return;
  }
  e.preventDefault();
};

const handleKeyDown = (e: KeyboardEvent) => {
  const target = e.target as HTMLElement | null;
  const isInput =
    target &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.isContentEditable);

  if (isInput) return;

  const keysToBlock = ["Space", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End"];
  if (keysToBlock.includes(e.code) || keysToBlock.includes(e.key)) {
    if (!target?.closest('[role="dialog"]')) {
      e.preventDefault();
    }
  }
};

/**
 * Locks background body scrolling when a drawer or modal is open.
 * - Prevents background page scrolling (wheel, touch, keys) while any drawer is open.
 * - Restores natural scrolling as soon as the drawer closes.
 * - Keeps layout completely stable (0px layout shift).
 */
export function useLockBodyScroll(locked: boolean) {
  useEffect(() => {
    if (!locked) return;

    if (lockCount === 0) {
      document.body.classList.add("drawer-open");
      window.addEventListener("wheel", handleWheel, { passive: false });
      window.addEventListener("touchmove", handleTouchMove, { passive: false });
      window.addEventListener("keydown", handleKeyDown);
    }

    lockCount++;

    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) {
        window.removeEventListener("wheel", handleWheel);
        window.removeEventListener("touchmove", handleTouchMove);
        window.removeEventListener("keydown", handleKeyDown);
        document.body.classList.remove("drawer-open");
      }
    };
  }, [locked]);
}
