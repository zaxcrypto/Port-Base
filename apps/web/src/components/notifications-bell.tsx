"use client";

import { Bell } from "lucide-react";
import { useState } from "react";
import { NotificationsDrawer } from "@/components/notifications-drawer";
import { useLiveWallet } from "@/lib/use-live-wallet";

/** Desktop page-header bell: same unread count (shared live wallet) and drawer as the mobile wallet bell. */
export function NotificationsBell() {
  const [open, setOpen] = useState(false);
  const { unreadNotifications } = useLiveWallet({ includeMultiChain: false });

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open notifications"
        title="Notifications"
        className="relative size-10 rounded-full bg-white hover:bg-neutral-50 text-neutral-900 border border-black/10 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] active:scale-95 flex items-center justify-center transition-all cursor-pointer shadow-xs shrink-0 select-none"
      >
        <Bell className="size-4.5 stroke-[2]" />
        {unreadNotifications > 0 ? <span className="absolute top-2 right-2 size-2 rounded-full bg-destructive" /> : null}
      </button>
      <NotificationsDrawer isOpen={open} onClose={() => setOpen(false)} />
    </>
  );
}
