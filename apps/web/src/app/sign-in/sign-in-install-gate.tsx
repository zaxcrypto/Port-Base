"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { FazerBootScreen } from "@/components/fazer-boot";
import { useSession } from "@/components/session";
import { safeNext } from "@/lib/session-state";

const INSTALL_ONBOARDING_NEXT = "/panel/auth-complete?source=install";

export function isInstallOnboardingNext(next: string | null | undefined): boolean {
  return next === INSTALL_ONBOARDING_NEXT;
}

/**
 * Prevents the Sign-In screen from flashing when the already-published Chrome extension
 * redirects fresh installs through `/sign-in?next=/panel/auth-complete?source=install`.
 *
 * Shows the canonical FazerBootScreen while the session resolves and while redirecting
 * signed-in users straight to the onboarding welcome dashboard; reveals the Sign-In UI
 * only when the user is genuinely signed out (or needs to complete sign-in).
 */
export function SignInInstallGate({ children }: { children: ReactNode }) {
  const params = useSearchParams();
  const router = useRouter();
  const { session } = useSession();
  const next = safeNext(params.get("next"));
  const fromInstall = isInstallOnboardingNext(next);

  useEffect(() => {
    if (!fromInstall || session.status !== "signed-in") return;
    const fullySetUp = session.security.password && session.profile !== null;
    router.replace(fullySetUp ? next : `/setup?next=${encodeURIComponent(next)}`);
  }, [fromInstall, next, router, session]);

  if (fromInstall && (session.status === "loading" || session.status === "signed-in")) {
    return <FazerBootScreen />;
  }

  return <>{children}</>;
}
