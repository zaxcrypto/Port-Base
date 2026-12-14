import { Suspense } from "react";
import { PlatformAvatar } from "@/components/platform-avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { isPlatformTemporarilyDisabled, PLATFORM_INFO, PLATFORMS } from "@/lib/platforms";
import { OAuthAccountRow } from "./oauth-account";
import { Row } from "./rows";

/**
 * A row in Settings for every platform, in the platform list's order. OAuth platforms link by a trip to
 * the platform and read the result it brings back from the address bar, so they render in the browser.
 * In the extension's side panel (`newTab`), OAuth trips open a new tab.
 */
export function PlatformAccountRows({ newTab = false }: { newTab?: boolean }) {
  return PLATFORMS.filter((p): p is Exclude<typeof p, "google"> => p !== "google" && PLATFORM_INFO[p].signIn === "oauth").map((platform) => {
    const disabled = isPlatformTemporarilyDisabled(platform);
    const row = (
      <Suspense
        key={platform}
        fallback={
          <Row
            plainIcon
            icon={<PlatformAvatar platform={platform} size={32} />}
            label={PLATFORM_INFO[platform].name}
            end={<Skeleton className="h-8 w-16 rounded-full bg-muted" />}
          />
        }
      >
        <OAuthAccountRow platform={platform} newTab={newTab} />
      </Suspense>
    );
    return disabled ? (
      <div key={platform} className="opacity-45 pointer-events-none select-none">
        {row}
      </div>
    ) : (
      row
    );
  });
}
