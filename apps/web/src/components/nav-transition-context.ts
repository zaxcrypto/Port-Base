"use client";

import { createContext, useContext } from "react";

export interface NavTransitionContextValue {
  pendingHref: string | null;
  showPendingSkeleton: boolean;
  startTransition: (href: string) => void;
  /** True while a mobile PageHeader (the top-left back button) is on screen. */
  hasMobileBackHeader: boolean;
  /** Registers one mounted mobile PageHeader; call the returned cleanup on unmount. */
  registerMobileBackHeader: () => () => void;
}

export const NavTransitionContext = createContext<NavTransitionContextValue>({
  pendingHref: null,
  showPendingSkeleton: false,
  startTransition: () => {},
  hasMobileBackHeader: false,
  registerMobileBackHeader: () => () => {},
});

export function useNavTransition(): NavTransitionContextValue {
  return useContext(NavTransitionContext);
}
