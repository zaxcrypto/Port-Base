"use client";

import { X } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import {
  SETTINGS_MENU,
  SettingsContent,
  type SettingsSectionId,
} from "@/app/(app)/settings/settings-content";

export function QuickSettingsSheet({
  initialSection,
  onClose,
}: {
  initialSection: SettingsSectionId | null;
  onClose: () => void;
}) {
  const [activeSection, setActiveSection] = useState<SettingsSectionId | null>(initialSection);
  const currentSection = SETTINGS_MENU.find((s) => s.id === activeSection) ?? null;

  return (
    /* Slide-up Bottom Sheet Drawer: connected directly to the screen bottom */
    <motion.div
      layout
      role="dialog"
      aria-modal="true"
      aria-label={currentSection ? currentSection.label : "Settings"}
      initial={{ y: "100%" }}
      animate={{ y: 0 }}
      exit={{ y: "100%" }}
      transition={{
        y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
        layout: { duration: 0.3, ease: [0.16, 1, 0.3, 1] },
      }}
      className="relative z-10 w-full max-w-xl bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col h-[85dvh] max-h-[85dvh] transform-gpu"
    >
      {/* Top native drag pill */}
      <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

      {/* Header: Centered Title & Close Button */}
      <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3.5 border-b border-border/40 shrink-0">
        <div className="size-8 shrink-0 pointer-events-none" aria-hidden="true" />
        <h2 className="text-[18px] sm:text-[20px] font-bold tracking-tight text-foreground text-center">
          {currentSection ? currentSection.label : "Settings"}
        </h2>

        <button
          type="button"
          onClick={onClose}
          className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
          aria-label="Close"
        >
          <X className="size-4" />
        </button>
      </div>

      {/* Scrollable Body: Identical to /settings */}
      <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar px-4 sm:px-6 pt-5 pb-8">
        <SettingsContent activeSection={activeSection} onSelectSection={setActiveSection} />
      </div>
    </motion.div>
  );
}
