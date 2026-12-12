"use client";

import { useEffect } from "react";

let lockCount = 0;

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
    }

    lockCount++;

    // Prevent background wheel scrolling while allowing natural scrolling inside open drawers
    const handleWheel = (e: WheelEvent) => {
      if (!document.querySelector('[role="dialog"]')) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[role="dialog"]')) {
        return; // Allow scrolling inside the drawer dialog
      }
      e.preventDefault();
    };

    // Prevent background touch scrolling while allowing touch scroll inside open drawers
    const handleTouchMove = (e: TouchEvent) => {
      if (!document.querySelector('[role="dialog"]')) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[role="dialog"]')) {
        return; // Allow touch scrolling inside the drawer dialog
      }
      e.preventDefault();
    };

    // Prevent Space / PageUp / PageDown / ArrowUp / ArrowDown keys from scrolling background page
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

    window.addEventListener("wheel", handleWheel, { passive: false });
    window.addEventListener("touchmove", handleTouchMove, { passive: false });
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("wheel", handleWheel);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("keydown", handleKeyDown);

      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) {
        document.body.classList.remove("drawer-open");
      }
    };
  }, [locked]);
}
