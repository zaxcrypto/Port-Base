"use client";

import { usePathname, useRouter } from "next/navigation";
import { useSession } from "@/components/session";

export type AuthGate = {
  /** Runs the action only when signed in. Signed-out visitors go straight to sign-in with a
   *  return path; while the session is still loading the click is swallowed rather than
   *  risking a wrong redirect either way. */
  gate: (run: () => void) => void;
  signedIn: boolean;
  sessionStatus: string;
};

/**
 * One guard for every authenticated quick-action entry point (aside panel, mobile More drawer,
 * feature shortcuts, promo CTAs). Signed-out clicks never open a drawer or fire a fetch: they go
 * to /sign-in and come back to where the user was.
 */
export function useAuthGate(): AuthGate {
  const { session } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const signedIn = session.status === "signed-in";

  const gate = (run: () => void) => {
    if (signedIn) {
      run();
      return;
    }
    if (session.status === "loading") return;
    const search = typeof window !== "undefined" ? window.location.search : "";
    const here = encodeURIComponent(pathname + search);
    router.push(`/sign-in?next=${here}`);
  };

  return { gate, signedIn, sessionStatus: session.status };
}
