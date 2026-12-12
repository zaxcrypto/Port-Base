"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useIsMounted } from "@/lib/use-is-mounted";
import { computePortalZ, registerPortalZ } from "@/lib/portal-z";
import { cn } from "@/lib/utils";

/**
 * Portals floating alerts/approval prompts to `document.body` above wizard backdrops:
 * - `placement="aside"` (default): on `xl+` inside `AppShell`, aligns at the bottom of the right `<aside>` (`w-[340px]`).
 * - `placement="main-center"`: on `xl+` inside `AppShell`, aligns dead-center at the bottom of `<main>` (mirroring `DrawerPortal`).
 * - On mobile/tablet (`< xl`) or standalone views (`/panel`): floats centered at the bottom.
 */
export function FloatingAsidePortal({
  zIndex = "z-[105]",
  isOpen = true,
  placement = "aside",
  children,
}: {
  zIndex?: string;
  /** When it has one (e.g. an approval prompt), gate registration on it so opening later stacks on top. */
  isOpen?: boolean;
  placement?: "aside" | "main-center";
  children: React.ReactNode;
}) {
  const mounted = useIsMounted();
  // Always lands above whatever overlays are open when its content appears (portal-z.ts).
  const [portal, setPortal] = useState({ isOpen, z: computePortalZ(zIndex) });
  if (isOpen !== portal.isOpen) {
    setPortal({ isOpen, z: isOpen ? computePortalZ(zIndex) : portal.z });
  }
  const effectiveZ = portal.z;
  useEffect(() => {
    if (!isOpen) return;
    return registerPortalZ(portal.z);
  }, [isOpen, portal.z]);
  const [useDesktopAside, setUseDesktopAside] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1280px)");

    function update() {
      const hasAppShell = Boolean(document.querySelector('[data-app-shell="true"]'));
      setUseDesktopAside(mq.matches && hasAppShell);
    }

    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  if (!mounted || typeof document === "undefined") return null;

  if (useDesktopAside) {
    if (placement === "main-center") {
      return createPortal(
        <div
          className="pointer-events-none fixed inset-x-0 bottom-5 flex justify-center px-8"
          style={{ zIndex: effectiveZ }}
        >
          <div className="mx-auto flex w-full max-w-[1380px] justify-center gap-12">
            <div className="w-[252px] shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1 flex justify-center pointer-events-none [&>*]:pointer-events-auto">
              {children}
            </div>
            <div className="w-[340px] shrink-0" aria-hidden="true" />
          </div>
        </div>,
        document.body,
      );
    }

    return createPortal(
      <div
        className="pointer-events-none fixed inset-0 flex justify-center px-8"
        style={{ zIndex: effectiveZ }}
      >
        <div className="mx-auto flex w-full max-w-[1380px] justify-center gap-12">
          <div className="w-[252px] shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1 max-w-lg" aria-hidden="true" />
          <div className="w-[340px] shrink-0 flex flex-col justify-end pb-6">
            <div className="pointer-events-auto w-full">{children}</div>
          </div>
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      className={cn(
        "fixed bottom-5 inset-x-4 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 w-auto sm:w-[420px] max-w-lg mb-[env(safe-area-inset-bottom)]",
      )}
      style={{ zIndex: effectiveZ }}
    >
      {children}
    </div>,
    document.body,
  );
}
