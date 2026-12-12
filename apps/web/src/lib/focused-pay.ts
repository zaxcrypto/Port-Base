import { HANDLE_PATTERNS, isPlatform, isPlatformTemporarilyDisabled, type Platform } from "./platforms";

type Query = Pick<URLSearchParams, "get" | "getAll">;
export type FocusedPayPlatform = Platform;

/**
 * Matches only the focused in-page Pay sheet (`/panel?modal=1&to=<handle>`).
 * Extension `panelUrl()` omits `platform` when it is `"x"`, so omitted `platform` defaults to `"x"`.
 *
 * Every valid platform bypasses the App Lock here, never a hardcoded subset: the embedded wizard
 * exposes only the recipient/amount flow, execution is already guarded by the mandatory intent-bound
 * passkey/PIN step-up, and Chrome partitions third-party iframe storage so even an unlocked fazer.pro
 * tab would look locked inside the extension frame. A platform added to PLATFORMS tomorrow gets the
 * same lock-free UX automatically, while an unknown platform string still names nobody.
 */
export function focusedPayRecipient(
  pathname: string,
  params: Query,
): { platform: FocusedPayPlatform; handle: string } | null {
  if (pathname !== "/panel" || params.get("modal") !== "1") return null;
  if (["modal", "platform", "to", "view", "surface"].some((key) => params.getAll(key).length > 1)) return null;
  if (params.get("surface") !== null || params.get("fazer") !== null || params.get("handle") !== null) return null;
  if (params.get("view") && params.get("view") !== "pay") return null;

  const rawPlatform = params.get("platform");
  const platform: FocusedPayPlatform | null = rawPlatform === null ? "x" : isPlatform(rawPlatform) ? rawPlatform : null;
  if (!platform || isPlatformTemporarilyDisabled(platform)) return null;

  const handle = params.get("to") ?? "";
  return HANDLE_PATTERNS[platform].test(handle) ? { platform, handle } : null;
}

/**
 * True for isolated extension surfaces (`/panel?modal=1`, `?surface=popup`, `?surface=float`, and `/verify/*`)
 * where full-app background providers (Gateway, Chat, Calls, Push) should stay idle.
 */
export function isMinimalExtensionSurface(pathname: string, search: string): boolean {
  if (pathname === "/call/mic-permission") return true;
  if (pathname === "/verify" || pathname.startsWith("/verify/")) return true;
  if (pathname !== "/panel") return false;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const surface = params.get("surface");
  return params.get("modal") === "1" || surface === "popup" || surface === "float";
}

export function isMinimalExtensionWindow(): boolean {
  if (typeof window === "undefined") return false;
  return isMinimalExtensionSurface(window.location.pathname, window.location.search);
}
