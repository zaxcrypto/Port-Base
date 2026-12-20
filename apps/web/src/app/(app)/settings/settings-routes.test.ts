import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SETTINGS_SECTION_SLUG, SETTINGS_SLUG_SECTION, settingsSectionPath } from "./settings-content";

const contentSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/settings/settings-content.tsx"), "utf8");
const indexSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/settings/page.tsx"), "utf8");
const sectionSrc = readFileSync(resolve(process.cwd(), "src/app/(app)/settings/[section]/page.tsx"), "utf8");
const drawerSrc =
  readFileSync(resolve(process.cwd(), "src/components/quick-settings-drawer.tsx"), "utf8") +
  readFileSync(resolve(process.cwd(), "src/components/quick-settings-sheet.tsx"), "utf8");

describe("dedicated /settings/<section> routes", () => {
  it("maps every full-page settings section to a stable slug and back", () => {
    expect(SETTINGS_SECTION_SLUG.accounts).toBe("accounts");
    expect(SETTINGS_SECTION_SLUG.security).toBe("security");
    expect(SETTINGS_SECTION_SLUG.limits).toBe("approvals");
    expect(SETTINGS_SECTION_SLUG.extension).toBe("extension");
    expect(settingsSectionPath("accounts")).toBe("/settings/accounts");
    expect(settingsSectionPath("security")).toBe("/settings/security");
    expect(settingsSectionPath("limits")).toBe("/settings/approvals");
    // Legacy slugs land on their canonical section.
    expect(SETTINGS_SLUG_SECTION.approvals).toBe("limits");
    expect(SETTINGS_SLUG_SECTION.limits).toBe("limits");
    expect(SETTINGS_SLUG_SECTION.spending).toBe("limits");
  });

  it("renders section content inside the shared SettingsContent for every slug", () => {
    expect(sectionSrc).toContain("useParams");
    expect(sectionSrc).toContain("SETTINGS_SLUG_SECTION[slug]");
    expect(sectionSrc).toContain("<SettingsContent");
    expect(sectionSrc).toContain("settingsSectionPath(next)");
    // Unknown slugs bounce back to the settings index.
    expect(sectionSrc).toContain('router.replace("/settings")');
    // Every section renders through the shared groups - no duplicated business logic.
    expect(contentSrc).toContain("PersonalizationSettings");
    expect(contentSrc).toContain("SecuritySettings");
    expect(contentSrc).toContain("PrivacySettings");
    expect(contentSrc).toContain("PlatformAccountRows");
    expect(contentSrc).toContain("useInExtensionFrame");
    expect(contentSrc).toContain("useFloatingButton");
    expect(contentSrc).toContain("openExtensionOrbWebsites");
  });

  it("keeps /settings index on the menu with hash deep-link redirects", () => {
    expect(indexSrc).toContain("activeSection={null}");
    expect(indexSrc).toContain("settingsSectionPath(section)");
    expect(indexSrc).toContain("sectionFromHash");
  });

  it("leaves the Home quick-settings drawer on state-driven navigation, not routes", () => {
    expect(drawerSrc).toContain("onSelectSection={setActiveSection}");
    expect(drawerSrc).not.toContain("settingsSectionPath");
    expect(drawerSrc).not.toContain("useRouter");
  });
});
