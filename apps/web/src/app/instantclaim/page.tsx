import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { ClaimSkeleton } from "@/app/claim/claim-flow";
import { InstantClaimClient } from "./[platform]/instant-claim-client";

export default function InstantClaimRootPage() {
  return (
    <>
      <PageHeader title="Claim" />

      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full max-w-lg mx-auto px-4 sm:px-6 md:px-0 pb-0 md:pb-6">
        <div className="space-y-4 pb-28 md:pb-0">
          <Suspense fallback={<ClaimSkeleton />}>
            <InstantClaimClient />
          </Suspense>
        </div>
      </div>
    </>
  );
}
