"use client";

import { useCallback, useEffect, useState } from "react";
import { computePortalZ, registerPortalZ } from "@/lib/portal-z";

/**
 * Radix-style portaled content (Select, Tooltip, …) renders under a static z-* class, so it lands
 * beneath any open DrawerPortal. Attach this ref to the portaled element: on mount it is lifted
 * above the highest live portal, and that z stays registered while open so later overlays stack on top.
 */
export function usePortalContentZ<E extends HTMLElement>(baseZ = "z-50") {
  const [z, setZ] = useState<number | null>(null);

  const ref = useCallback(
    (node: E | null) => {
      if (!node) {
        setZ(null);
        return;
      }
      const computed = computePortalZ(baseZ);
      node.style.zIndex = String(computed);
      setZ(computed);
    },
    [baseZ],
  );

  useEffect(() => (z == null ? undefined : registerPortalZ(z)), [z]);

  return ref;
}
