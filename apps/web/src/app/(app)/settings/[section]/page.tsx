"use client";

import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import {
  SETTINGS_MENU,
  SETTINGS_SLUG_SECTION,
  SettingsContent,
  settingsSectionPath,
  type SettingsSectionId,
} from "../settings-content";

/**
 * Dedicated full-page /settings/<section> routes so browser Back/Forward, refresh,
 * and direct deep-linking work natively. The Home quick-settings drawer keeps its
 * own state-driven navigation and is untouched by this routing.
 */
export default function SettingsSectionPage() {
  const router = useRouter();
  const params = useParams<{ section: string }>();
  const slug = Array.isArray(params.section) ? params.section[0] : params.section;
  const section: SettingsSectionId | null = slug ? (SETTINGS_SLUG_SECTION[slug] ?? null) : null;
  const current = section ? (SETTINGS_MENU.find((s) => s.id === section) ?? null) : null;

  useEffect(() => {
    if (slug && !section) router.replace("/settings");
  }, [slug, section, router]);

  if (!section || !current) return null;

  return (
    <>
      <PageHeader title={current.label} />

      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="pb-28 xl:pb-0">
          <SettingsContent
            activeSection={section}
            onSelectSection={(next) => {
              router.push(next ? settingsSectionPath(next) : "/settings");
            }}
          />
        </div>
      </div>
    </>
  );
}
