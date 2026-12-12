import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { db } from "@/db/client";
import { mockMode } from "@/lib/api/mocks";
import { approvalStatus } from "@/lib/approval-password";
import { hasSessionCookie } from "@/lib/landing-entry";
import { getOwnProfile } from "@/lib/profiles";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import { safeNext } from "@/lib/session-state";
import { BrandPanel } from "../sign-in/brand-panel";
import { SetupFlow, SetupSkeleton } from "./setup-flow";

export const metadata: Metadata = { title: "Set up Fazer" };

/** The session check runs before the page, so the route blocks on the request instead of prerendering. */
export const instant = false;

export default async function SetupPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  await connection();
  const rawNext = (await searchParams).next;
  const next = safeNext(Array.isArray(rawNext) ? rawNext[0] : rawNext);

  if (!mockMode()) {
    const cookieStore = await cookies();
    if (!hasSessionCookie((name) => cookieStore.get(name)?.value)) {
      redirect(`/sign-in?next=${encodeURIComponent(next)}`);
    }
    const live = await requireAuthSessionAllowUnverifiedMfa();
    if (live instanceof Response) redirect(`/sign-in?next=${encodeURIComponent(next)}`);

    // 2FA-locked: MfaLockGate mounts at the root shell on every route, so send them straight to
    // their destination, this page must never paint behind the gate.
    if ((live.session as { mfaVerified?: boolean }).mfaVerified === false) redirect(next);

    // Already set up: bounce to `next` server-side so the setup UI never flashes mid-login.
    const [approvals, profile] = await Promise.all([
      approvalStatus(db(), live.user.id),
      getOwnProfile(db(), live.user.id),
    ]);
    if (approvals.password && profile !== null) redirect(next);
  }

  return (
    <main
      data-palette="purple"
      className="grid min-h-dvh p-3 max-sm:p-0 sm:p-5 lg:p-6 bg-[#e8ebf2] dark:bg-[radial-gradient(ellipse_at_50%_0%,#2a124a_0%,#150a26_55%,#0c0617_100%)]"
    >
      <div className="mx-auto grid w-full max-w-[1360px] overflow-hidden rounded-[32px] border border-border/80 bg-white shadow-[0_28px_80px_-20px_rgba(15,10,30,0.14)] max-sm:min-h-dvh max-sm:grid-rows-[auto_1fr] max-sm:rounded-none max-sm:border-0 max-sm:shadow-none md:grid-cols-[1.02fr_1fr] lg:grid-cols-[1.05fr_1fr] lg:rounded-[40px] dark:border-white/[0.14] dark:bg-[#050308] dark:shadow-[0_32px_90px_-16px_rgba(0,0,0,0.88),0_0_0_1px_rgba(168,127,216,0.12)] max-sm:dark:shadow-none">
        <BrandPanel mobileBare />
        <section className="relative z-10 flex flex-col rounded-[32px] bg-white px-6 py-6 shadow-[-16px_0_40px_-12px_rgba(0,0,0,0.06)] max-sm:rounded-none max-sm:shadow-none max-sm:border-l-0 max-sm:pt-2 max-sm:pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:px-10 sm:py-8 lg:rounded-[40px] dark:border-l dark:border-white/[0.12] dark:bg-[linear-gradient(165deg,#19102c_0%,#120b20_55%,#0d0818_100%)] dark:shadow-[-24px_0_56px_-12px_rgba(0,0,0,0.85),inset_1px_1px_0_rgba(255,255,255,0.08)] max-sm:dark:shadow-none">
          <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-4 max-sm:justify-start max-sm:pt-5 max-sm:pb-2 sm:py-6">
            <Suspense fallback={<SetupSkeleton />}>
              <SetupFlow />
            </Suspense>
          </div>
        </section>
      </div>
    </main>
  );
}
