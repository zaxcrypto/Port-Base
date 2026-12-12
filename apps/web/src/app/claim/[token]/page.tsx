import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { ClaimLink, ClaimSkeleton } from "../claim-flow";

export const instant = false;

/** A shared claim link. The token is only known per request, so it is read inside the boundary. */
export default function ClaimLinkPage({ params }: PageProps<"/claim/[token]">) {
  return (
    <>
      <PageHeader title="Claim" />

      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="space-y-4 pb-28 xl:pb-0">
          <Suspense fallback={<ClaimSkeleton />}>{params.then(({ token }) => <ClaimLink token={token} />)}</Suspense>
        </div>
      </div>
    </>
  );
}
