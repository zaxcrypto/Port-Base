"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import {
  SETTINGS_SLUG_SECTION,
  SettingsContent,
  settingsSectionPath,
  type SettingsSectionId,
} from "./settings-content";

/** Old deep-links keep working: the hash routes to the matching /settings/<section> page. */
function sectionFromHash(): SettingsSectionId | null {
  if (typeof window === "undefined") return null;
  const slug = window.location.hash.replace(/^#/, "").toLowerCase();
  return SETTINGS_SLUG_SECTION[slug] ?? null;
}

export default function SettingsPage() {
  const router = useRouter();

  // Legacy hash deep-links (/settings#security) land on the dedicated sub-route.
  useEffect(() => {
    const section = sectionFromHash();
    if (section) router.replace(settingsSectionPath(section));
  }, [router]);

  return (
    <>
      <PageHeader title="Settings" />

      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="pb-28 xl:pb-0">
          <SettingsContent
            activeSection={null}
            onSelectSection={(section) => {
              router.push(section ? settingsSectionPath(section) : "/settings");
            }}
          />
        </div>
      </div>
    </>
  );
}
