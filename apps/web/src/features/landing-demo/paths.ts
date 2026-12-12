/**
 * The landing page's live product demos are separate documents at `/demo/*`, framed by `/`. They
 * render only local demo state: no account data, no session, no API calls. Session and App Lock
 * logic skip these paths so a framed demo never reads or changes this browser's real session.
 */
export const LANDING_DEMO_PREFIX = "/demo/";

export const LANDING_DEMO_SCENES = ["wallet", "send", "bridge", "claim", "panel"] as const;
export type LandingDemoScene = (typeof LANDING_DEMO_SCENES)[number];

export function isLandingDemoPath(pathname: string): boolean {
  return pathname.startsWith(LANDING_DEMO_PREFIX);
}

export function landingDemoSrc(scene: LandingDemoScene): string {
  return `${LANDING_DEMO_PREFIX}${scene}`;
}
