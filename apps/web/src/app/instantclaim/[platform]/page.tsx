import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { ClaimSkeleton } from "@/app/claim/claim-flow";
import { InstantClaimClient } from "./instant-claim-client";

export const instant = false;

export default async function InstantClaimPlatformPage({
  params,
}: {
  params: Promise<{ platform?: string }>;
}) {
  const resolved = await params;
  return (
    <>
      <PageHeader title="Claim" />

      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full max-w-lg mx-auto px-4 sm:px-6 md:px-0 pb-0 md:pb-6">
        <div className="space-y-4 pb-28 md:pb-0">
          <Suspense fallback={<ClaimSkeleton />}>
            <InstantClaimClient platformParam={resolved?.platform} />
          </Suspense>
        </div>
      </div>
    </>
  );
}
