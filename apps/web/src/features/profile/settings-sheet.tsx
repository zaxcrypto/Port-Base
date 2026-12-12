"use client";

import Link from "next/link";
import { useState } from "react";
import { ProfileWizardSheet } from "./profile-wizard-sheet";
import { SettingRow } from "./setting-row";

const openPill =
  "shrink-0 rounded-full bg-white px-3.5 py-1.5 text-[12.5px] font-semibold text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] transition-colors whitespace-nowrap select-none";

/** Settings sheet behind the hero's circular Settings button, links out to the full settings pages. */
export function SettingsSheet({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const [openRow, setOpenRow] = useState<string | null>(null);
  const toggle = (id: string) => setOpenRow((cur) => (cur === id ? null : id));

  return (
    <ProfileWizardSheet isOpen={isOpen} onClose={onClose} title="Settings">
      <div className="space-y-2.5">
        <SettingRow
          title="Security & Passkeys"
          explanation="Approvals, spending limits and passkeys."
          open={openRow === "security"}
          onToggle={() => toggle("security")}
          control={
            <Link href="/settings" prefetch={false} className={openPill} onClick={onClose}>
              Open
            </Link>
          }
        />
        <SettingRow
          title="Social Accounts"
          explanation="Link or unlink X, GitHub, Discord and Telegram."
          open={openRow === "accounts"}
          onToggle={() => toggle("accounts")}
          control={
            <Link href="/settings/accounts" prefetch={false} className={openPill} onClick={onClose}>
              Open
            </Link>
          }
        />
      </div>
    </ProfileWizardSheet>
  );
}
