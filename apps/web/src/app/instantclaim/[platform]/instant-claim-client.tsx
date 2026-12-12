"use client";

import { usePathname, useRouter } from "next/navigation";
import { AccountClaims, useOAuthReturn } from "@/app/claim/claim-flow";
import { isPlatformTemporarilyDisabled, PLATFORMS, type Platform } from "@/lib/platforms";

export function InstantClaimClient({ platformParam }: { platformParam?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const oauthReturn = useOAuthReturn();

  // If a valid, active platform parameter was in the URL (e.g. /instantclaim/x, /instantclaim/google, etc.)
  const normalizedParam = platformParam?.toLowerCase() as Platform | undefined;
  const hasSpecificPlatform = Boolean(
    normalizedParam &&
      PLATFORMS.includes(normalizedParam) &&
      !isPlatformTemporarilyDisabled(normalizedParam),
  );

  const initialPlatform = (
    hasSpecificPlatform ? normalizedParam! : (oauthReturn.platform ?? "x")
  ) as Platform;

  return (
    <AccountClaims
      key={platformParam || (oauthReturn.returned ? "returned" : "root")}
      inPanel={false}
      oauthReturn={oauthReturn}
      returnPath={pathname}
      initialPlatform={initialPlatform}
      startAtEnterId={hasSpecificPlatform}
      onSelectPlatformRoute={(platform) => {
        router.push(`/instantclaim/${platform}`);
      }}
      onBack={hasSpecificPlatform ? () => {
        router.push("/instantclaim");
      } : undefined}
    />
  );
}

