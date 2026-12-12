import { isLandingDemoPath } from "@/features/landing-demo/paths";

/**
 * The push permission prompt belongs inside the real app once onboarding is done: a wallet that
 * is still being set up has nothing to notify about, and the banner would cover the wizard itself.
 * It never belongs on the landing page's framed demo documents, which carry no session at all.
 */
export function pushBannerAllowedOn(pathname: string): boolean {
  if (isLandingDemoPath(pathname)) return false;
  if (pathname === "/setup" || pathname.startsWith("/setup/")) return false;
  return true;
}
