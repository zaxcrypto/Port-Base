/**
 * The parts of Telegram's Mini Apps SDK (`window.Telegram.WebApp`, from
 * https://telegram.org/js/telegram-web-app.js) Fazer uses, typed structurally so the app works
 * whether or not the script loaded. `initData` is proof of who opened the app, checked on the
 * server (verifyTelegramInitData in telegram.ts); everything else is hint and theme only.
 */

export interface TelegramWebAppUser {
  id?: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
}

export interface TelegramWebAppBackButton {
  isVisible?: boolean;
  show(): void;
  hide(): void;
  onClick(callback: () => void): void;
  offClick(callback: () => void): void;
}

export interface TelegramWebApp {
  initData: string;
  initDataUnsafe: {
    start_param?: string;
    user?: TelegramWebAppUser;
    [key: string]: unknown;
  };
  themeParams: Record<string, string | undefined>;
  colorScheme?: "light" | "dark";
  ready(): void;
  expand(): void;
  setHeaderColor(color: string): void;
  setBackgroundColor(color: string): void;
  /** Opens `url` in the device browser, outside the mini app's WebView. */
  openLink(url: string, options?: { try_instant_view?: boolean }): void;
  /** Closes the mini app. */
  close?(): void;
  /** SDK 7.7+: stops the app collapsing on a downward swipe so pull-to-refresh works. */
  disableVerticalSwipes?: () => void;
  /** Re-enables the downward-swipe-to-collapse gesture (SDK 7.7+). */
  enableVerticalSwipes?: () => void;
  showScanQrPopup?: (
    params: { text?: string },
    callback?: (text: string) => boolean | void,
  ) => void;
  closeScanQrPopup?: () => void;
  HapticFeedback?: {
    notificationOccurred?: (type: "error" | "success" | "warning") => void;
    impactOccurred?: (style: "light" | "medium" | "heavy" | "rigid" | "soft") => void;
  };
  BackButton: TelegramWebAppBackButton;
}

interface TelegramWindow {
  Telegram?: { WebApp?: unknown };
  TelegramWebviewProxy?: unknown;
}

/** sessionStorage marker persisting Telegram WebView detection across in-WebView navigations. */
export const TMA_ENV_MARKER_KEY = "fazer:tma-env";

/**
 * Synchronous Telegram Mini App WebView detector that works at frame 0 before the async
 * `telegram-web-app.js` script finishes loading. Checks the WebView proxy, Telegram launch
 * params, boot attributes, and loaded SDK, and caches the result in sessionStorage so
 * subsequent same-origin navigations (e.g. `/` -> `/wallet`) remain synchronously identified.
 */
export function isTelegramWebViewEnvironment(
  win?: TelegramWindow,
  loc?: { search?: string; hash?: string },
  doc?: { documentElement?: { hasAttribute?: (name: string) => boolean } },
  storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } | null,
): boolean {
  const hasExplicitArgs =
    win !== undefined || loc !== undefined || doc !== undefined || storage !== undefined;
  if (!hasExplicitArgs && typeof window === "undefined") return false;
  const targetWin = win ?? (typeof window !== "undefined" ? (window as TelegramWindow) : undefined);
  const targetLoc = loc ?? (typeof window !== "undefined" ? window.location : undefined);
  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);
  let targetStorage = storage;
  if (targetStorage === undefined) {
    try {
      targetStorage = typeof window !== "undefined" ? window.sessionStorage : null;
    } catch {
      targetStorage = null;
    }
  }
  const hasLiveSignal = Boolean(
    detectTelegramWebApp(targetWin) !== null ||
      targetWin?.TelegramWebviewProxy ||
      /[?&#](?:tgWebAppData|tgWebAppPlatform)=/.test(`${targetLoc?.search ?? ""}${targetLoc?.hash ?? ""}`) ||
      targetDoc?.documentElement?.hasAttribute?.("data-tma") ||
      targetDoc?.documentElement?.hasAttribute?.("data-tma-boot"),
  );
  if (hasLiveSignal) {
    try {
      targetStorage?.setItem(TMA_ENV_MARKER_KEY, "1");
    } catch {
      // Sandboxed storage is fine; the live signal itself already answered true.
    }
    return true;
  }
  try {
    return targetStorage?.getItem(TMA_ENV_MARKER_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The Mini App SDK object where `initData` proves this page runs inside Telegram, or null: a plain
 * browser has no `window.Telegram`, and an SDK stub without init data signed nothing. `auth_<code>`
 * start params come back from the external-browser Google sign-in (see /api/auth/tma).
 */
export function detectTelegramWebApp(win: TelegramWindow | undefined): TelegramWebApp | null {
  const candidate = win?.Telegram?.WebApp;
  if (!candidate || typeof candidate !== "object") return null;
  const webApp = candidate as TelegramWebApp;
  if (typeof webApp.initData !== "string" || webApp.initData.length === 0) return null;
  return webApp;
}

/** The browser's `window`, or undefined during SSR. */
export function telegramWindow(): TelegramWindow | undefined {
  return typeof window === "undefined" ? undefined : (window as TelegramWindow);
}

/**
 * The one-time exchange code an `auth_<code>` `start_param` carries back from the external-browser
 * Google sign-in (/api/auth/tma/complete), or null. A 43-char base64url string; never the handoff token.
 */
export function tmaExchangeCodeStartParam(startParam: string | undefined): string | null {
  const match = /^auth_([A-Za-z0-9_-]{43})$/.exec(startParam ?? "");
  return match ? match[1] : null;
}

export type TmaSendDeepLink =
  | { kind: "telegram"; recipient: string; amount?: string }
  | { kind: "crypto"; address: string; chain?: string; amount?: string };

const TMA_TG_ID_PATTERN = /^[1-9][0-9]{0,15}$/;
const TMA_TG_USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
const TMA_EVM_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const TMA_DECIMAL_AMOUNT_PATTERN = /^(0|[1-9]\d*)(\.\d{1,6})?$/;
const TMA_START_AMOUNT_PATTERN = /^(0|[1-9]\d*)(p\d{1,6})?$/;

function nonZeroAmount(amount: string): boolean {
  return /[1-9]/.test(amount);
}

function encodeTmaAmount(amount: string | undefined): string | null {
  if (!amount) return null;
  if (!TMA_DECIMAL_AMOUNT_PATTERN.test(amount) || !nonZeroAmount(amount)) return null;
  return amount.replace(".", "p");
}

function decodeTmaAmount(encoded: string | undefined): string | null | undefined {
  if (encoded === undefined) return undefined;
  if (!TMA_START_AMOUNT_PATTERN.test(encoded)) return null;
  const amount = encoded.replace("p", ".");
  return nonZeroAmount(amount) ? amount : null;
}

/**
 * Encodes the `startapp` payload a group /send button carries into the mini app. The alphabet is
 * Telegram-safe (`[A-Za-z0-9_-]`); amounts use `p` for the decimal point. Invalid optional amounts
 * are omitted rather than producing a malformed deep link.
 */
export function encodeTmaSendStartParam(prefill: TmaSendDeepLink | null): string {
  if (!prefill) return "send";
  const amount = encodeTmaAmount(prefill.amount);
  const suffix = amount ? `-${amount}` : "";
  if (prefill.kind === "telegram") {
    const recipient = prefill.recipient.replace(/^@/, "").toLowerCase();
    if (!TMA_TG_ID_PATTERN.test(recipient) && !TMA_TG_USERNAME_PATTERN.test(recipient)) return "send";
    return `send-tg-${recipient}${suffix}`;
  }
  if (!TMA_EVM_ADDRESS_PATTERN.test(prefill.address)) return "send";
  return `send-evm-${prefill.address}${suffix}`;
}

/**
 * Strictly decodes a send `startapp` payload. Returns `"empty"` for plain `send`, a prefill for a
 * valid telegram/evm payload, and null for everything else, including `auth_<code>` sign-in handoffs.
 */
export function parseTmaSendStartParam(startParam: string | undefined): TmaSendDeepLink | "empty" | null {
  if (!startParam) return null;
  if (startParam === "send") return "empty";

  const parseParts = (prefix: "send-tg-" | "send-evm-"): [string, string?] | null => {
    if (!startParam.startsWith(prefix)) return null;
    const parts = startParam.slice(prefix.length).split("-");
    if (parts.length < 1 || parts.length > 2 || !parts[0]) return null;
    return [parts[0], parts[1]];
  };

  const tg = parseParts("send-tg-");
  if (tg) {
    const [recipient, encodedAmount] = tg;
    if (!TMA_TG_ID_PATTERN.test(recipient) && !TMA_TG_USERNAME_PATTERN.test(recipient)) return null;
    const amount = decodeTmaAmount(encodedAmount);
    if (amount === null) return null;
    return { kind: "telegram", recipient, ...(amount ? { amount } : {}) };
  }

  const evm = parseParts("send-evm-");
  if (evm) {
    const [address, encodedAmount] = evm;
    if (!TMA_EVM_ADDRESS_PATTERN.test(address)) return null;
    const amount = decodeTmaAmount(encodedAmount);
    if (amount === null) return null;
    return { kind: "crypto", address, ...(amount ? { amount } : {}) };
  }

  return null;
}

/** The in-TMA send URL for a validated `startapp` payload, or null when it is not one. */
export function tmaSendPathFromStartParam(startParam: string | undefined): string | null {
  const parsed = parseTmaSendStartParam(startParam);
  if (!parsed) return null;
  const params = new URLSearchParams({ source: "tg_startapp" });
  if (parsed !== "empty") {
    if (parsed.kind === "telegram") {
      params.set("platform", "telegram");
      params.set("to", parsed.recipient);
    } else {
      params.set("chain", parsed.chain ?? "arc");
      params.set("address", parsed.address);
    }
    if (parsed.amount) params.set("amount", parsed.amount);
  }
  return `/tma/send?${params.toString()}`;
}

const TMA_SEND_PREFILL_QUERY_KEYS = ["platform", "to", "chain", "address", "amount"] as const;

/** True when the `/tma/send` query now on screen is exactly the prefill this `startapp` payload encodes. */
export function tmaSendStartParamMatchesQuery(startParam: string | undefined, query: URLSearchParams): boolean {
  const target = tmaSendPathFromStartParam(startParam);
  if (!target) return false;
  const expected = new URLSearchParams(target.slice(target.indexOf("?") + 1));
  return TMA_SEND_PREFILL_QUERY_KEYS.every((key) => expected.get(key) === query.get(key));
}

/** The small sessionStorage surface the consumed-start-param marker needs, easy to fake in tests. */
export interface TmaSendStartParamStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const TMA_SEND_START_PARAM_CONSUMED_PREFIX = "fazer.tma.sendStartParamConsumed.";

function defaultTmaSendStartParamStorage(): TmaSendStartParamStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function validTmaSendStartParam(startParam: string | undefined): startParam is string {
  return typeof startParam === "string" && parseTmaSendStartParam(startParam) !== null;
}

/** The sessionStorage key marking one exact send `startapp` payload as consumed by the wizard. */
export function tmaSendStartParamConsumedKey(startParam: string): string {
  return `${TMA_SEND_START_PARAM_CONSUMED_PREFIX}${startParam}`;
}

/**
 * Telegram keeps `initDataUnsafe.start_param` across a WebView refresh. sessionStorage is the right
 * boundary for the consumed marker: it survives that refresh, while Telegram wipes it for a cold launch.
 */
export function isTmaSendStartParamConsumed(
  startParam: string | undefined,
  storage: TmaSendStartParamStorage | null = defaultTmaSendStartParamStorage(),
): boolean {
  if (!validTmaSendStartParam(startParam) || !storage) return false;
  try {
    return storage.getItem(tmaSendStartParamConsumedKey(startParam)) === "1";
  } catch {
    return false;
  }
}

/** Marks one exact send `startapp` payload consumed after the wizard has applied its prefill. */
export function markTmaSendStartParamConsumed(
  startParam: string | undefined,
  storage: TmaSendStartParamStorage | null = defaultTmaSendStartParamStorage(),
): boolean {
  if (!validTmaSendStartParam(startParam) || !storage) return false;
  try {
    storage.setItem(tmaSendStartParamConsumedKey(startParam), "1");
    return true;
  } catch {
    return false;
  }
}

/** localStorage flag a manual sign-out sets, so the mini app doesn't silently sign them back in. */
export const TMA_SIGNED_OUT_KEY = "fazer.tma.signedOut";

/** Boot-era mirror of the manual sign-out flag, readable before any React provider hydrates. */
export const EXPLICIT_LOGOUT_KEY = "fazer_explicit_logout";

function explicitLogoutStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** True when the user deliberately signed out, using either the legacy or boot-era flag. */
export function hasExplicitLogout(): boolean {
  const storage = explicitLogoutStorage();
  if (!storage) return false;
  try {
    return storage.getItem(TMA_SIGNED_OUT_KEY) === "1" || storage.getItem(EXPLICIT_LOGOUT_KEY) === "1";
  } catch {
    return false;
  }
}

/** Marks both logout flags atomically enough for WebViews whose storage events are unreliable. */
export function markExplicitLogout(): void {
  const storage = explicitLogoutStorage();
  if (!storage) return;
  try {
    storage.setItem(TMA_SIGNED_OUT_KEY, "1");
    storage.setItem(EXPLICIT_LOGOUT_KEY, "1");
  } catch {
    // private WebView modes can refuse storage
  }
}

/** Clears both logout flags when a deliberate sign-in begins or finishes. */
export function clearExplicitLogout(): void {
  const storage = explicitLogoutStorage();
  if (!storage) return;
  try {
    storage.removeItem(TMA_SIGNED_OUT_KEY);
    storage.removeItem(EXPLICIT_LOGOUT_KEY);
  } catch {
    // private WebView modes can refuse storage
  }
}

/**
 * Headers carrying this launch's raw initData for App Lock status checks. Telegram signs a fresh
 * auth_date on every genuine cold launch of the mini app, which lets the server void unlock
 * cookies minted before this launch - the one close-and-reopen signal the WebView cannot fake or
 * lose. Empty outside Telegram (or before the SDK injects), where the checks simply skip it.
 */
export function tmaLaunchProofHeaders(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  let initData = (window as { Telegram?: { WebApp?: { initData?: unknown } } }).Telegram?.WebApp?.initData;
  if (typeof initData !== 'string' || initData.length === 0) {
    // telegram-web-app.js loads async, but the launch proof must ride on the very first App Lock
    // status check at frame 0: read tgWebAppData straight from the URL fragment Telegram opened
    // the app with, exactly as the synchronous WebView detection does.
    try {
      const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      initData = fragment.get('tgWebAppData') ?? undefined;
    } catch {
      initData = undefined;
    }
  }
  if (typeof initData !== 'string' || initData.length === 0 || initData.length > 8192) return {};
  return { 'x-fazer-tma-init-data': initData };
}

