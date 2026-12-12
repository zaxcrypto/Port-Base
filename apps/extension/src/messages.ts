import { asExtensionPalette, asExtensionTheme, EXTENSION_PALETTES, type ExtensionPalette, type ExtensionTheme } from "./brand.ts";
import { isDiscordUserId, isFarcasterUsername, isGitHubUsername, isGoogleEmail, isHandle } from "./handle.ts";

/** Where someone has the account a Pay button pays, as the website names it (apps/web/src/lib/platforms.ts). */
export const PLATFORMS = ["x", "farcaster", "github", "discord", "google"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** A username's rule on each platform: what a page hands over is checked against its own platform's. */
const USERNAMES: Record<Platform, (value: unknown) => value is string> = { x: isHandle, farcaster: isFarcasterUsername, github: isGitHubUsername, discord: isDiscordUserId, google: isGoogleEmail };

/** Someone to pay: a handle on X, or a username on Farcaster. */
export interface Profile {
  platform: Platform;
  handle: string;
}

/** A handle that's valid on its platform. Anything else from a page is ignored. */
export function isProfile(value: unknown): value is Profile {
  if (typeof value !== "object" || value === null) return false;
  const { platform, handle } = value as Record<string, unknown>;
  return (PLATFORMS as readonly unknown[]).includes(platform) && USERNAMES[platform as Platform](handle);
}

/** From the Pay button on an X or Farcaster profile: open the side panel to pay this person. */
export interface PayMessage extends Profile {
  type: "fazer/pay";
}

/**
 * Where the wallet opens follows the extension display mode (extension-mode.ts), and exactly one
 * surface is ever open at a time: in `floating` mode the orb and the toolbar icon both toggle the
 * in-page floating wallet card (a draggable sheet framed through the extension, on every web page),
 * in `popup` mode both open the toolbar popup instead. The Pay button on a profile always uses the
 * side panel, beside that profile, in either mode.
 */

/** From the website inside an extension frame: the page is ready to reveal. */
export const FAZER_READY = "fazer/ready";

/** From the website inside an extension frame: close the frame or modal that holds it. */
export const FAZER_CLOSE = "fazer/close";

/** The close message is accepted only as this exact shape. */
export function isClose(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  return Object.keys(message).length === 1 && (message as Record<string, unknown>).type === FAZER_CLOSE;
}

export const SYNC_KEY = "sync";
export const APP_LOCK_SYNC_KEY = "appLockSync";

export interface SyncHint {
  signedIn: boolean;
  networkMode: "mainnet" | "testnet";
  theme: ExtensionTheme;
  palette: ExtensionPalette;
  updatedAt: number;
}

export interface AppLockSyncHint {
  locked: boolean;
  lastActiveAt: number;
  updatedAt: number;
}

export function asAppLockSyncHint(value: unknown): AppLockSyncHint | null {
  if (typeof value !== "object" || value === null) return null;
  const { locked, lastActiveAt, updatedAt } = value as Record<string, unknown>;
  if (
    typeof locked === "boolean" &&
    typeof lastActiveAt === "number" &&
    Number.isFinite(lastActiveAt) &&
    lastActiveAt >= 0 &&
    typeof updatedAt === "number" &&
    Number.isFinite(updatedAt) &&
    updatedAt >= 0
  ) {
    return { locked, lastActiveAt, updatedAt };
  }
  return null;
}

export const DEFAULT_SYNC_HINT: SyncHint = { signedIn: false, networkMode: "mainnet", theme: "light", palette: "base-blue", updatedAt: 0 };

/** Stored sync is a hint only: unknown keys are stripped, and bad values fall back to safe defaults. */
export function asSyncHint(value: unknown): SyncHint {
  if (typeof value !== "object" || value === null) return DEFAULT_SYNC_HINT;
  const input = value as Record<string, unknown>;
  const networkMode = input.networkMode === "testnet" ? "testnet" : "mainnet";
  return {
    signedIn: input.signedIn === true,
    networkMode,
    theme: asExtensionTheme(input.theme),
    palette: asExtensionPalette(input.palette, networkMode === "testnet" ? "cyan" : "base-blue"),
    updatedAt: typeof input.updatedAt === "number" && Number.isFinite(input.updatedAt) && input.updatedAt >= 0 ? input.updatedAt : 0,
  };
}

export const FAZER_SYNC = "fazer/sync";
export const FAZER_THEME = "fazer/theme";

export interface SyncMessage {
  type: "fazer/sync";
  signedIn?: boolean;
  networkMode: "mainnet" | "testnet";
  theme: ExtensionTheme;
  palette: ExtensionPalette;
}

export interface ThemePushMessage {
  type: "fazer/theme";
  theme: ExtensionTheme;
  palette: ExtensionPalette;
}

export function isSyncMessage(message: unknown): message is SyncMessage {
  if (typeof message !== "object" || message === null) return false;
  const input = message as Record<string, unknown>;
  if (input.type !== FAZER_SYNC) return false;
  if (input.theme !== "light" && input.theme !== "dark") return false;
  if (!(EXTENSION_PALETTES as readonly unknown[]).includes(input.palette)) return false;
  if (input.networkMode !== "mainnet" && input.networkMode !== "testnet") return false;
  if ("signedIn" in input && typeof input.signedIn !== "boolean") return false;
  return Object.keys(message).every((key) => key === "type" || key === "theme" || key === "palette" || key === "signedIn" || key === "networkMode");
}

export const FAZER_VERIFY_RESULT = "fazer/verify-result";

export interface VerifyResultMessage {
  type: typeof FAZER_VERIFY_RESULT;
  intentId: string;
  status: "executed" | "cancelled" | "failed" | "expired";
  txHash: string | null;
  explorerUrl: string | null;
  paymentId?: string | null;
  claimUrl?: string | null;
  claimCode?: string | null;
  route?: "direct" | "escrow" | null;
}

/** Terminal payment verification messages are accepted only with exact known statuses and field types. */
export function isVerifyResult(message: unknown): message is VerifyResultMessage {
  if (typeof message !== "object" || message === null) return false;
  const input = message as Record<string, unknown>;
  if (input.type !== FAZER_VERIFY_RESULT) return false;
  if (typeof input.intentId !== "string" || input.intentId.length === 0) return false;
  if (!["executed", "cancelled", "failed", "expired"].includes(input.status as string)) return false;
  if (!(input.txHash === null || typeof input.txHash === "string")) return false;
  if (!(input.explorerUrl === null || typeof input.explorerUrl === "string")) return false;
  for (const key of ["paymentId", "claimUrl", "claimCode"]) {
    if (input[key] !== undefined && input[key] !== null && typeof input[key] !== "string") return false;
  }
  return input.route === undefined || input.route === null || input.route === "direct" || input.route === "escrow";
}

/** The ready message is accepted only as this exact shape, with the legacy name still tolerated. */
export function isReady(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  const type = (message as Record<string, unknown>).type;
  return Object.keys(message).length === 1 && (type === FAZER_READY || type === "dots/ready");
}

export const ALLOWED_EMBED_ORIGINS: ReadonlySet<string> = new Set(["https://x.com", "https://farcaster.xyz", "https://github.com", "https://discord.com", "https://mail.google.com"]);

/** Messages from the page side are untrusted: accept only these exact shapes. */
export function isPay(message: unknown): message is PayMessage {
  if (typeof message !== "object" || message === null) return false;
  return Object.keys(message).length === 3 && (message as Record<string, unknown>).type === "fazer/pay" && isProfile(message);
}

/** What the side panel shows: paying someone, or the wallet. */
export type PanelView = { view: "pay"; platform: Platform; handle: string } | { view: "wallet" };

/** Where the background leaves the latest press for the side panel, in session storage. */
export const OPEN_KEY = "open";

/**
 * Where the panel records the timestamp of the newest press it already showed, in session storage.
 * Consumption is a watermark rather than a delete: a delete racing a fresh press could erase the
 * new press before the panel ever sees it, while a watermark only ever invalidates older ones.
 */
export const OPEN_CONSUMED_KEY = "openConsumed";

/** A press of Pay or of the wallet button, and when it happened, in milliseconds since the epoch. */
export type OpenRequest = PanelView & { at: number };

// A request this old is a press from before, not why the panel is opening now.
const FRESH_MS = 10_000;

export function isFreshOpenRequest(value: unknown, now: number): value is OpenRequest {
  if (typeof value !== "object" || value === null) return false;
  const { view, at } = value as Record<string, unknown>;
  if (typeof at !== "number" || now - at < 0 || now - at >= FRESH_MS) return false;
  return view === "wallet" || (view === "pay" && isProfile(value));
}

/** A fresh press the panel has not shown yet: anything at or before the consumed watermark is spent. */
export function isUnconsumedOpenRequest(value: unknown, now: number, consumedAt: number): value is OpenRequest {
  return isFreshOpenRequest(value, now) && (value as OpenRequest).at > consumedAt;
}

/** The stored watermark, read back defensively: anything unexpected means nothing consumed yet. */
export function asConsumedAt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** Where the floating wallet button sits once someone has moved it: against one side, `y` down the window (0 to 1). */
export interface FloatingSpot {
  side: "left" | "right";
  y: number;
}

/** The floating wallet button on X: off (`hidden`), and where it was moved to. Without a spot it sits above Grok. */
export interface FloatingPrefs {
  hidden?: boolean;
  spot?: FloatingSpot;
}

/** Where the floating button's settings live, in local storage: they last until changed, in every X tab. */
export const FLOATING_KEY = "floating";

/** Stored values are read back defensively: anything unexpected means the defaults. */
export function asFloatingPrefs(value: unknown): FloatingPrefs {
  if (typeof value !== "object" || value === null) return {};
  const { hidden, spot } = value as Record<string, unknown>;
  const prefs: FloatingPrefs = {};
  if (hidden === true) prefs.hidden = true;
  if (typeof spot === "object" && spot !== null) {
    const { side, y } = spot as Record<string, unknown>;
    if ((side === "left" || side === "right") && typeof y === "number" && y >= 0 && y <= 1) prefs.spot = { side, y };
  }
  return prefs;
}

/** From the website in the side panel: is the floating button on? The panel answers with a FloatingState. */
export const FLOATING_GET = "fazer/floating/get";

/** From the website in the side panel: turn the floating button on or off. */
export interface FloatingSetMessage {
  type: "fazer/floating/set";
  visible: boolean;
}

/** From the panel to the website in it: whether the floating button shows. */
export interface FloatingState {
  type: "fazer/floating";
  visible: boolean;
}

export function isFloatingGet(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  return Object.keys(message).length === 1 && (message as Record<string, unknown>).type === FLOATING_GET;
}

export function isFloatingSet(message: unknown): message is FloatingSetMessage {
  if (typeof message !== "object" || message === null) return false;
  const { type, visible } = message as Record<string, unknown>;
  return Object.keys(message).length === 2 && type === "fazer/floating/set" && typeof visible === "boolean";
}

/** The website's side-panel page for that view, in the browser's light or dark. */
export function panelUrl(webOrigin: string, view: PanelView, theme: "light" | "dark" | undefined, options?: { modal?: boolean; surface?: "sidepanel" | "popup" | "float"; palette?: ExtensionPalette; signedInHint?: boolean }): string {
  const url = new URL("/panel", webOrigin);
  if (view.view === "wallet") url.searchParams.set("view", "wallet");
  else {
    url.searchParams.set("to", view.handle);
    if (view.platform !== "x") url.searchParams.set("platform", view.platform);
  }
  if (theme === "light" || theme === "dark") url.searchParams.set("theme", theme);
  if (options?.modal) url.searchParams.set("modal", "1");
  if (options?.surface) url.searchParams.set("surface", options.surface);
  if (options?.palette) url.searchParams.set("palette", options.palette);
  if (options?.signedInHint === true) url.searchParams.set("hint", "signed-in");
  return url.toString();
}

/**
 * Where the wallet on X sits once it has been dragged: how far across and down the free space of the
 * window it is, each 0 to 1, so it stays in the same place when the window changes size. Without one it
 * opens beside the floating button.
 */
export interface SheetSpot {
  x: number;
  y: number;
}

/** Where that spot lives, in local storage: it lasts until it's dragged again, in every X tab. */
export const SHEET_KEY = "sheet";

const unit = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 1;

export function asSheetSpot(value: unknown): SheetSpot | null {
  if (typeof value !== "object" || value === null) return null;
  const { x, y } = value as Record<string, unknown>;
  return unit(x) && unit(y) ? { x, y } : null;
}
