"use client";

import { motion, AnimatePresence } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useIsMounted } from "@/lib/use-is-mounted";
import { computePortalZ, registerPortalZ } from "@/lib/portal-z";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";

/**
 * Standard Fazer Drawer Shell:
 * - Backdrop: Pure glassmorphic blur with NO grey color tint on all themes.
 * - Desktop Positioning: Aligns 1-to-1 directly over the website's middle section (<main>),
 *   compensating for the asymmetric widths of RailNav and Aside on wide screens.
 * - Mobile Positioning: 100% full-width bottom sheet, untouched and flush.
 * - Background Lock: Automatically freezes background body scrolling whenever isOpen is true,
 *   and restores scrolling cleanly when closed (with 0 layout shifts/jump).
 */
export function DrawerPortal({
  isOpen,
  onClose,
  children,
  zIndex = "z-[100]",
}: {
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
  zIndex?: string;
}) {
  const mounted = useIsMounted();
  // Later portals always stack above ones already open, whatever their static z class (portal-z.ts).
  const [portal, setPortal] = useState({ isOpen, z: computePortalZ(zIndex) });
  if (isOpen !== portal.isOpen) {
    setPortal({ isOpen, z: isOpen ? computePortalZ(zIndex) : portal.z });
  }
  const effectiveZ = portal.z;
  const openedAtRef = useRef(0);
  const backdropPointerDownRef = useRef(false);
  useEffect(() => {
    backdropPointerDownRef.current = false;
    if (!isOpen) return;
    openedAtRef.current = Date.now();
    return registerPortalZ(portal.z);
  }, [isOpen, portal.z]);

  // Automatically manage background scroll freeze across all drawers
  useLockBodyScroll(isOpen);

  if (!mounted || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <AnimatePresence>
      {isOpen ? (
        <div
          data-drawer-portal="true"
          className="fixed inset-0 flex flex-col justify-end items-center pointer-events-none"
          style={{ zIndex: effectiveZ }}
        >
          {/* Backdrop: soft scrim only, a full-viewport backdrop blur forces the whole page
              through an expensive composite and stutters badly inside mobile webviews. */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={{ duration: 0.14 }}
            onPointerDown={() => {
              backdropPointerDownRef.current = true;
            }}
            onClick={() => {
              const hadPointerDown = backdropPointerDownRef.current;
              backdropPointerDownRef.current = false;
              // Ignore Android synthetic ghost-clicks that land on a freshly mounted backdrop
              // right after a touch pointerup opened the drawer.
              if (!hadPointerDown && Date.now() - openedAtRef.current < 450) return;
              onClose();
            }}
            onWheel={(e) => e.stopPropagation()}
            onTouchMove={(e) => e.stopPropagation()}
            data-drawer-backdrop
            className="fixed inset-0 bg-black/25 dark:bg-black/45 pointer-events-auto"
            aria-hidden="true"
          />

          {/* Desktop & Mobile drawer wrapper: mirrors AppShell's asymmetric columns across md/lg/xl so every wizard aligns 1-to-1 over <main> */}
          <div className="relative z-10 mx-auto flex w-full max-w-[1380px] justify-center px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12 pointer-events-none">
            <div className="hidden w-[76px] xl:w-[252px] shrink-0 md:block" aria-hidden="true" />
            <div className="min-w-0 flex-1 flex justify-center pointer-events-none [&>*]:pointer-events-auto">
              {children}
            </div>
            <div className="hidden w-[310px] xl:w-[340px] shrink-0 lg:block" aria-hidden="true" />
          </div>
        </div>
      ) : null}
    </AnimatePresence>,
    document.body
  );
}


