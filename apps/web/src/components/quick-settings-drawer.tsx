"use client";

import dynamic from "next/dynamic";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import type { SettingsSectionId } from "@/app/(app)/settings/settings-content";
import { useIsMounted } from "@/lib/use-is-mounted";
import { useLazyMount } from "@/lib/use-lazy-mount";
import { useLockBodyScroll } from "@/lib/use-lock-body-scroll";

const QuickSettingsSheet = dynamic(
  () => import("@/components/quick-settings-sheet").then((m) => m.QuickSettingsSheet),
  { ssr: false },
);

export interface QuickSettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  initialSection?: SettingsSectionId | null;
}

export function QuickSettingsDrawer({
  isOpen,
  onClose,
  initialSection = null,
}: QuickSettingsDrawerProps) {
  const mounted = useIsMounted();

  useLockBodyScroll(isOpen);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!mounted) return null;

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-[110]">
      <QuickSettingsSheet
        key={initialSection ?? "menu"}
        initialSection={initialSection}
        onClose={onClose}
      />
    </DrawerPortal>
  );
}

type QuickSettingsContextValue = {
  openQuickSettings: (section?: SettingsSectionId | null) => void;
  closeQuickSettings: () => void;
};

const QuickSettingsContext = createContext<QuickSettingsContextValue>({
  openQuickSettings: () => {},
  closeQuickSettings: () => {},
});

export function QuickSettingsProvider({ children }: { children: React.ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const [section, setSection] = useState<SettingsSectionId | null>(null);
  const renderDrawer = useLazyMount(isOpen);

  const openQuickSettings = useCallback((target: SettingsSectionId | null = null) => {
    setSection(target);
    setIsOpen(true);
  }, []);

  const closeQuickSettings = useCallback(() => {
    setIsOpen(false);
  }, []);

  return (
    <QuickSettingsContext.Provider value={{ openQuickSettings, closeQuickSettings }}>
      {children}
      {renderDrawer ? (
        <QuickSettingsDrawer isOpen={isOpen} onClose={closeQuickSettings} initialSection={section} />
      ) : null}
    </QuickSettingsContext.Provider>
  );
}

export function useQuickSettings() {
  return useContext(QuickSettingsContext);
}
