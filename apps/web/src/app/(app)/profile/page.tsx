"use client";

import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { useSession } from "@/components/session";
import { Skeleton } from "@/components/ui/skeleton";
import { ProfileView } from "@/features/profile/profile-view";
import { useSelfProfileData } from "@/features/profile/use-self-profile";

export default function ProfilePage() {
  const { session } = useSession();
  const self = useSelfProfileData();
  const unclaimed = session.status === "signed-in" && session.profile === null;

  return (
    <>
      <PageHeader title="Profile" />
      <div className="flex-1 min-h-0 flex flex-col h-full w-full xl:max-w-lg mx-auto">
        {self ? (
          <ProfileView user={self} mode="page" />
        ) : unclaimed ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <h2 className="text-lg font-semibold text-foreground">Claim your Fazer ID</h2>
            <p className="mt-1.5 max-w-xs text-sm text-muted-foreground">
              Finish setting up your permanent Fazer ID before using your profile.
            </p>
            <Link
              prefetch={false}
              href="/setup?next=%2Fprofile"
              className="mt-5 inline-flex h-11 items-center justify-center rounded-full bg-theme-btn px-6 text-sm font-semibold text-white hover:opacity-95"
            >
              Complete setup
            </Link>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 sm:px-6 xl:px-0">
            <div className="space-y-3.5 pb-28 xl:pb-0">
              <Skeleton className="h-64 w-full rounded-[24px] bg-muted/60" />
              <div className="grid grid-cols-2 gap-3">
                <Skeleton className="h-12 w-full rounded-[22px] bg-muted/40" />
                <Skeleton className="h-12 w-full rounded-[22px] bg-muted/40" />
                <Skeleton className="h-12 w-full rounded-[22px] bg-muted/40" />
                <Skeleton className="h-12 w-full rounded-[22px] bg-muted/40" />
              </div>
              <Skeleton className="h-56 w-full rounded-[24px] bg-muted/40" />
            </div>
          </div>
        )}
      </div>
    </>
  );
}
