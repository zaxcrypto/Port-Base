"use client";

import { useEffect, useState } from "react";

/**
 * Returns the `#desktop-aside-alert-slot` DOM element when on desktop (`lg+`, >= 1024px)
 * where the right aside column is visible, or `null` on smaller viewports.
 */
export function useDesktopAsideSlot(): HTMLElement | null {
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");

    function update() {
      if (mq.matches) {
        setSlot(document.getElementById("desktop-aside-alert-slot"));
      } else {
        setSlot(null);
      }
    }

    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  return slot;
}
