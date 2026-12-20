/**
 * First-install onboarding helpers for the Fazer Chrome extension.
 *
 * Security invariants:
 * - Only fresh installs (`reason === "install"`) open the onboarding tab; updates and restarts never do.
 * - The URL is built strictly against the compile-time pinned `WEB_ORIGIN` with a relative `next` path
 *   validated server-side by `safeNext()`.
 * - No session tokens, cookies, or user identifiers are ever placed in the URL or extension storage.
 */

export const INSTALL_ONBOARDING_NEXT = "/panel/auth-complete?source=install";

export const OPEN_SIDE_PANEL_PAGE_EVENT = "fazer:open-side-panel";

export function shouldOpenInstallOnboarding(details?: { reason?: string } | null): boolean {
  return details?.reason === "install";
}

export function buildInstallOnboardingUrl(webOrigin: string): string {
  const url = new URL("/sign-in", webOrigin);
  url.searchParams.set("next", INSTALL_ONBOARDING_NEXT);
  return url.toString();
}
