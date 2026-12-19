"use client";

import { useEffect, useState } from "react";

/**
 * Keeps an overlay unmounted until opened, then holds it mounted for `closeDelayMs`
 * after closing so exit transitions can finish cleanly before tearing down the tree.
 */
export function useLazyMount(open: boolean, closeDelayMs = 260): boolean {
  const [mounted, setMounted] = useState(open);

  if (open && !mounted) {
    setMounted(true);
  }

  useEffect(() => {
    if (open || !mounted) return;
    const timer = window.setTimeout(() => setMounted(false), closeDelayMs);
    return () => window.clearTimeout(timer);
  }, [open, mounted, closeDelayMs]);

  return open || mounted;
}
