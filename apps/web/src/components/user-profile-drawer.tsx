"use client";

import { motion } from "motion/react";
import { X } from "lucide-react";
import { DrawerPortal } from "@/components/drawer-shell";
import { ProfileView, type FazerUserProfileData } from "@/features/profile/profile-view";

export type { FazerUserProfileData };

/** The profile bottom sheet (desktop drawer / wallet avatar / chat / claim). Body lives in
 *  `features/profile/profile-view.tsx`, shared with the /profile page. */
export function UserProfileDrawer({
  isOpen,
  onClose,
  user,
}: {
  isOpen: boolean;
  onClose: () => void;
  user: FazerUserProfileData | null;
}) {
  if (!user) return null;

  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-[110]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={`${user.name}'s Fazer Profile`}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[32px] overflow-hidden flex flex-col max-h-[88dvh] transform-gpu"
      >
        {/* Top native drag handle */}
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

        {/* Header with Title & Close */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-border/50 shrink-0">
          <span className="text-[17px] font-bold text-foreground tracking-tight">
            Profile
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="size-8 rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        <ProfileView user={user} mode="sheet" active={isOpen} onClose={onClose} />
      </motion.div>
    </DrawerPortal>
  );
}
