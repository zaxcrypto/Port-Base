import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { mockMode } from "./api/mocks";
import { approvalStatus } from "./approval-password";
import { hasSessionCookie } from "./landing-entry";
import { getOwnProfile } from "./profiles";
import { isTwoStepLocked, requireAuthSessionAllowUnverifiedMfa } from "./session";

/**
 * Server-side guard for protected app pages. A signed-in user who hasn't finished setup
 * (Payment PIN/password + Fazer ID) must never see the app - not even for one paint -
 * so the server redirects to `/setup` before the page renders, instead of relying on the
 * client-side `RequireSession` redirect that fires after hydration.
 *
 * Signed-out visitors and MFA/2SV-pending sessions are left alone: the client gates
 * (RequireSession, MfaLockGate, TwoStepGate) own those flows, and `/setup` itself
 * bounces MFA-pending users back, so redirecting them here would loop.
 */
export async function redirectIfSetupIncomplete(nextPath: string): Promise<void> {
  if (mockMode()) return;
  const cookieStore = await cookies();
  if (!hasSessionCookie((name) => cookieStore.get(name)?.value)) return;
  const live = await requireAuthSessionAllowUnverifiedMfa();
  if (live instanceof Response) return;
  if ((live.session as { mfaVerified?: boolean }).mfaVerified === false) return;
  if (isTwoStepLocked(live)) return;

  const [approvals, profile] = await Promise.all([
    approvalStatus(db(), live.user.id),
    getOwnProfile(db(), live.user.id),
  ]);
  if (!approvals.password || profile === null) {
    redirect(`/setup?next=${encodeURIComponent(nextPath)}`);
  }
}
