"use client";

import { Suspense, useEffect } from "react";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { useSession } from "@/components/session";
import { ClaimInbox, ClaimSkeleton } from "./claim-flow";

export default function ClaimPage() {
  const router = useRouter();
  const { session } = useSession();

  // If user is not signed in to Fazer, redirect from /claim to /instantclaim
  useEffect(() => {
    if (session.status === "signed-out") {
      router.replace("/instantclaim");
    }
  }, [session.status, router]);

  if (session.status === "loading" || session.status === "signed-out") {
    return (
      <div className="flex-1 flex flex-col space-y-4 px-4 sm:px-6 max-w-lg mx-auto w-full pt-8">
        <ClaimSkeleton />
      </div>
    );
  }

  return (
    <>
      <PageHeader title="Claim" />

      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col w-full xl:max-w-lg mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
        <div className="space-y-4 pb-28 xl:pb-0">
          {/* Reads the ?x= result that X's callback brings back, so it renders in the browser. */}
          <Suspense fallback={<ClaimSkeleton />}>
            <ClaimInbox />
          </Suspense>
        </div>
      </div>
    </>
  );
}
