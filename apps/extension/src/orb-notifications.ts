import { FAZER_BRAND_BLUE, FAZER_MARK_PATH } from "./brand.ts";

export type CallIslandPhase = "incoming" | "outgoing" | "encrypting" | "connecting" | "active" | "ended";

/**
 * The compact call snapshot the web CallProvider publishes on `fazer:call-state`.
 * `startedAtMs` is the server-stamped connect time (epoch ms) the pill timer runs off.
 */
export interface CallIslandState {
  callId: string;
  phase: CallIslandPhase;
  peerName: string;
  peerHandle: string;
  peerAvatar: string | null;
  startedAtMs: number | null;
  /** Server-stamped ring creation time when known; the hard 45s ring TTL is measured from it. */
  ringStartedAtMs?: number;
  muted: boolean;
  /** Mic permission blocked or missing: the pill surfaces a one-click open instead of dead air. */
  micNeeded?: boolean;
  /** True while ICE is disconnected and the owner is attempting one bounded recovery. */
  reconnecting?: boolean;
  /** Remote speech energy mirrored by the media owner, 0..1 while connected. */
  audioLevel?: number | null;
  /** Internal terminal flash label; network input never carries terminal phase. */
  endedLabel?: "Call ended" | "Call declined" | "No answer";
  /** Actionable accept failure copy shown in place of silent ringing fallback copy. */
  errorLabel?: string;
}

/** mm:ss (or h:mm:ss past the hour) for the live call timer, always tabular digits. */
export function formatCallIslandTimer(elapsedMs: number): string {
  const total = Math.max(0, Math.floor(elapsedMs / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Converts mirrored remote speech energy into one three-bar orb meter height in px. */
export function orbVoiceBarHeight(level: number | null | undefined, index: number): number {
  if (typeof level !== "number" || !Number.isFinite(level) || level <= 0.004) return 3;
  const spread = 1 - Math.abs(index - 1) / 2;
  const scaled = Math.min(1, level * 4) * (0.55 + 0.45 * spread) + 0.08;
  return Math.max(3, Math.min(10, Math.round(scaled * 10)));
}

/**
 * True only for a real orb-displayable peer identity: a non-empty handle (or, failing that, a
 * real display name) that is not the server's "Fazer user" fallback. Same rule as
 * hasRealCallPeerIdentity in call-sync.ts, duplicated because call-sync imports this module -
 * keep both in sync.
 */
export function hasRealOrbPeerIdentity(peerHandle: unknown, peerName?: unknown): boolean {
  const real = (value: unknown): boolean => {
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    if (!trimmed) return false;
    const stripped = trimmed.replace(/^@+/, "").trim();
    if (!stripped) return false;
    return stripped.toLowerCase() !== "fazer user";
  };
  return real(peerHandle) || real(peerName);
}

/** The status line: phase copy while connecting, live timer once the call is active. */
export function callIslandStatusText(
  state: Pick<CallIslandState, "phase" | "startedAtMs" | "endedLabel" | "reconnecting" | "errorLabel">,
  nowMs: number,
): string {
  if (typeof state.errorLabel === "string" && state.errorLabel.trim().length > 0) return state.errorLabel;
  if (state.phase === "active" && state.reconnecting === true) return "Reconnecting...";
  if (state.phase === "active" && state.startedAtMs !== null) {
    const elapsedMs = Math.max(0, nowMs - state.startedAtMs);
    if (elapsedMs >= ORB_CALL_MAX_DURATION_MS - ORB_CALL_WARNING_REMAINING_MS && elapsedMs < ORB_CALL_MAX_DURATION_MS) {
      return `${formatCallIslandTimer(elapsedMs)} - ${Math.max(1, Math.ceil((ORB_CALL_MAX_DURATION_MS - elapsedMs) / 1000))}s left`;
    }
    return formatCallIslandTimer(elapsedMs);
  }
  if (state.phase === "ended") return state.endedLabel ?? "Call ended";
  // An active phase without the server connectedAt stamp is still connecting; 00:00 must
  // never appear during key exchange or ICE.
  if (state.phase === "active") return "Connecting...";
  if (state.phase === "encrypting") return "Encrypting...";
  if (state.phase === "incoming") return "Incoming call";
  return state.phase === "outgoing" ? "Calling..." : "Connecting...";
}

export const ORB_NOTIFY_MESSAGE = "fazer/orb-notify" as const;
export const ORB_CALL_ENDED_MESSAGE = "fazer/orb-call-ended" as const;
export const ORB_OPEN_URL_MESSAGE = "fazer/open-url" as const;
export const ORB_OPEN_MIC_PERMISSION_MESSAGE = "fazer/open-mic-permission" as const;
export const ORB_DECLINE_CALL_MESSAGE = "fazer/orb-decline-call" as const;
export const ORB_ACCEPT_CALL_MESSAGE = "fazer/orb-accept-call" as const;
export const ORB_POLL_NOW_MESSAGE = "fazer/poll-notifications" as const;
export const ORB_DEBUG_TEST_MESSAGE = "fazer/debug-test-orb-notify" as const;
export const ORB_TEST_NOTIFY_MESSAGE = "fazer/test-orb-notify" as const;
export const ORB_NOTIFY_STATE_KEY = "orbNotifyState" as const;
export const ORB_NOTIFY_DEBUG_KEY = "fazer_orb_notify_debug" as const;
export const ORB_POLL_ALARM = "fazer-orb-notifications" as const;
/**
 * MV3 alarm heartbeat period. This is the guaranteed wake and the idle cadence floor: idle
 * notification/call polling never runs faster than this across worker restarts.
 */
export const ORB_POLL_INTERVAL_MINUTES = 5;
/** Fast poll cadence reserved for genuinely active states (a call ringing or connected). */
export const ORB_ACTIVE_INTERVAL_MS = 4_000;
/** Minimum spacing between idle background polls: 5 minutes, never faster. */
export const ORB_IDLE_MIN_INTERVAL_MS = 300_000;
/** Minimum time between tab-presence recomputation; chrome.tabs events refresh it sooner. */
export const ORB_TAB_PRESENCE_CACHE_MS = 15_000;
export const ORB_FOCUS_THROTTLE_MS = 15_000;
export const ORB_FOCUS_BURST_DELAYS_MS = [900, 2000, 3800] as const;
export const ORB_AUTH_BACKOFF_MS = 30_000;
export const ORB_PILL_AUTO_CLOSE_MS = 5000;
export const ORB_CALL_RING_MS = 45_000;
export const ORB_CALL_MAX_DURATION_MS = 5 * 60 * 1000;
export const ORB_CALL_WARNING_REMAINING_MS = 30_000;
export const ORB_PILL_GAP_MS = 80;
export const ORB_TOAST_AUTO_DISMISS_MS = 4_500;
export const ORB_TOAST_MAX_VISIBLE = 3;
export const ORB_TOAST_STACK_GAP_PX = 8;
export const ORB_TOAST_SLIDE_MS = 220;
export const ORB_TOAST_EXIT_MS = 190;
export const MAX_SEEN_IDS = 500;
/** Live alerting freshness windows. Older rows stay in lists/history but never pop or ring. */
export const ORB_NOTIFICATION_LIVE_FRESH_MS = 90_000;
export const ORB_INCOMING_CALL_LIVE_FRESH_MS = 45_000;

export type IdleState = "active" | "idle" | "locked";

export interface OrbNotificationItem {
  id: string;
  type: string;
  category: string;
  title: string;
  body: string;
  summary: string;
  createdAt: string;
  url: string;
  amount?: string | null;
  assetSymbol?: string | null;
  chain?: string | null;
  handle?: string | null;
  preview?: string | null;
  route?: string | null;
  callId?: string | null;
  avatar?: string | null;
}

export interface OrbNotifyMessage {
  type: typeof ORB_NOTIFY_MESSAGE;
  items: OrbNotificationItem[];
}

export interface OrbNotifyStorageState {
  cursor: string | null;
  etag: string | null;
  seenIds: string[];
  lastPollAt: number;
  authBackoffUntil: number;
  /** Once the first successful fetch has been silently seeded, later deltas may alert. */
  baselineHydrated?: boolean;
  /** Last ringing call id observed by the worker, persisted across MV3 restarts. */
  activeCallId?: string | null;
  /** Last ringing/accepted live call id observed by the worker, persisted across MV3 restarts. */
  liveCallId?: string | null;
}

export const DEFAULT_ORB_NOTIFY_STATE: OrbNotifyStorageState = {
  cursor: null,
  etag: null,
  seenIds: [],
  lastPollAt: 0,
  authBackoffUntil: 0,
  baselineHydrated: false,
  activeCallId: null,
  liveCallId: null,
};

export function asOrbNotifyState(value: unknown): OrbNotifyStorageState {
  if (typeof value !== "object" || value === null) return { ...DEFAULT_ORB_NOTIFY_STATE };
  const input = value as Record<string, unknown>;
  const cursor = typeof input.cursor === "string" && input.cursor.length > 0 && input.cursor.length <= 200 ? input.cursor : null;
  const etag = typeof input.etag === "string" && input.etag.length > 0 && input.etag.length <= 250 ? input.etag : null;
  const seenIds = Array.isArray(input.seenIds)
    ? input.seenIds.filter((id): id is string => typeof id === "string" && id.length > 0).slice(-MAX_SEEN_IDS)
    : [];
  const lastPollAt =
    typeof input.lastPollAt === "number" && Number.isFinite(input.lastPollAt) && input.lastPollAt >= 0
      ? input.lastPollAt
      : 0;
  const authBackoffUntil =
    typeof input.authBackoffUntil === "number" && Number.isFinite(input.authBackoffUntil) && input.authBackoffUntil >= 0
      ? input.authBackoffUntil
      : 0;
  const activeCallId = typeof input.activeCallId === "string" && input.activeCallId.length <= 120 ? input.activeCallId : null;
  const liveCallId = typeof input.liveCallId === "string" && input.liveCallId.length <= 120 ? input.liveCallId : activeCallId;
  return {
    cursor,
    etag,
    seenIds,
    lastPollAt,
    authBackoffUntil,
    activeCallId,
    liveCallId,
    ...(input.baselineHydrated === true || input.baselineHydrated === false
      ? { baselineHydrated: input.baselineHydrated }
      : {}),
  };
}

function isOrbNotificationItem(value: unknown): value is OrbNotificationItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  const optStr = (v: unknown) => v === undefined || v === null || typeof v === "string";
  return (
    typeof item.id === "string" &&
    item.id.length > 0 &&
    typeof item.type === "string" &&
    typeof item.category === "string" &&
    typeof item.title === "string" &&
    typeof item.body === "string" &&
    typeof item.summary === "string" &&
    typeof item.createdAt === "string" &&
    typeof item.url === "string" &&
    optStr(item.amount) &&
    optStr(item.assetSymbol) &&
    optStr(item.chain) &&
    optStr(item.handle) &&
    optStr(item.preview) &&
    optStr(item.route) &&
    optStr(item.callId) &&
    optStr(item.avatar)
  );
}

export function isOrbNotifyMessage(value: unknown): value is OrbNotifyMessage {
  if (typeof value !== "object" || value === null) return false;
  const input = value as Record<string, unknown>;
  return (
    input.type === ORB_NOTIFY_MESSAGE &&
    Array.isArray(input.items) &&
    input.items.length > 0 &&
    input.items.every(isOrbNotificationItem)
  );
}

const FANCY_DASHES = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`, "g");
const EMOJI_PATTERN = /\p{Extended_Pictographic}/gu;

function sanitizeAsciiLine(raw: string): string {
  return raw
    .replace(EMOJI_PATTERN, "")
    .replace(FANCY_DASHES, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Formats amounts cleanly, dropping only an all-zero fraction. Precision is semantic for
 * stock and crypto amounts - `0.001012` SPACEX must never collapse to `0` - so this never
 * rounds, mirroring `compactNotificationAmount` in apps/web/src/lib/notification-assets.ts.
 * Keep both implementations in sync.
 */
export function formatCompactUsdcAmount(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.replace(/,/g, "").replace(/\s+[A-Z0-9]{1,12}\s*$/i, "").trim();
  if (!cleaned) return "";
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cleaned)) return sanitizeAsciiLine(cleaned);
  const [whole, fraction = ""] = cleaned.split(".");
  if (!fraction || /^0+$/.test(fraction)) return whole;
  return `${whole}.${fraction}`;
}

const SHORT_CHAIN_MAP: Record<string, string> = {
  arc: "Arc",
  "arc testnet": "Arc",
  "arc-testnet": "Arc",
  base: "Base",
  "base sepolia": "Base",
  "base-sepolia": "Base",
  arbitrum: "Arbitrum",
  "arbitrum sepolia": "Arbitrum",
  "arb sepolia": "Arbitrum",
  "arbitrum-sepolia": "Arbitrum",
  optimism: "Optimism",
  "op sepolia": "Optimism",
  "optimism sepolia": "Optimism",
  "op-sepolia": "Optimism",
  polygon: "Polygon",
  "polygon amoy": "Polygon",
  "polygon-amoy": "Polygon",
  avalanche: "Avalanche",
  "avalanche fuji": "Avalanche",
  "avax fuji": "Avalanche",
  unichain: "Unichain",
  "unichain sepolia": "Unichain",
  monad: "Monad",
  "monad testnet": "Monad",
  solana: "Solana",
  "solana devnet": "Solana",
  "sol-devnet": "Solana",
  ethereum: "Ethereum",
  eth: "Ethereum",
  sepolia: "Ethereum",
  "ethereum sepolia": "Ethereum",
};

/** Maps raw chain identifiers and testnet names to clean short network names. */
export function formatShortChainName(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = sanitizeAsciiLine(raw).replace(/\.$/, "");
  if (!cleaned) return "";
  const mapped = SHORT_CHAIN_MAP[cleaned.toLowerCase()];
  if (mapped) return mapped;
  return cleaned.replace(/\s+(Testnet|Sepolia|Amoy|Fuji|Devnet|Mainnet)$/i, "").trim();
}

function normalizeHandle(raw: string | null | undefined): string {
  if (!raw) return "";
  const clean = sanitizeAsciiLine(raw).replace(/^@+/, "");
  return clean ? `@${clean}` : "";
}

function truncatePreview(raw: string, maxLen = 32): string {
  const clean = sanitizeAsciiLine(raw);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

const IGNORED_ORB_PATTERNS = [
  "settings saved",
  "setting saved",
  "preferences saved",
  "address copied",
  "copied to clipboard",
  "link copied",
  "send initiated",
  "transfer initiated",
  "bridge initiated",
  "payment initiated",
  "profile updated",
  "avatar updated",
];

/** Suppresses noisy or local in-progress events so only actionable alerts trigger the floating orb. */
export function shouldDisplayOrbNotification(item: {
  type?: string;
  category?: string;
  title?: string;
  body?: string;
  summary?: string | null;
}): boolean {
  const combined = sanitizeAsciiLine(`${item.title ?? ""} ${item.body ?? ""} ${item.summary ?? ""}`).toLowerCase();
  if (!combined) return false;
  return !IGNORED_ORB_PATTERNS.some((pattern) => combined.includes(pattern));
}

export function isIncomingCallNotification(item: {
  category?: string;
  title?: string;
  body?: string;
  summary?: string | null;
}): boolean {
  const cat = (item.category ?? "").toLowerCase();
  const title = (item.title ?? "").toLowerCase();
  const summary = (item.summary ?? "").toLowerCase();
  if (title.includes("missed") || summary.includes("missed") || title.includes("ended") || title.includes("declined")) {
    return false;
  }
  return cat === "call" || title.includes("incoming call") || summary.includes("incoming call");
}

export interface OrbAvatarPreset {
  bg: readonly [string, string];
  sphere: readonly [string, string, string, string];
  eye: string;
}

export const FAZER_ORB_AVATAR_ORDER = [
  "nova-ai",
  "pixel-bot",
  "cyber-agent",
  "astro-bot",
  "echo-bot",
  "aurora-ai",
  "nexus-ai",
  "solis-ai",
  "glitch-bot",
  "zeno-bot",
  "grok-bot",
  "sparky-bot",
] as const;

export type OrbAvatarPresetKey = (typeof FAZER_ORB_AVATAR_ORDER)[number] | "fazer-blue";

export const FAZER_ORB_AVATAR_PRESETS: Record<OrbAvatarPresetKey, OrbAvatarPreset> = {
  "nova-ai": {
    bg: ["#141829", "#070913"],
    sphere: ["#93c5fd", "#3b82f6", "#1d4ed8", "#1e3a8a"],
    eye: "#060d1f",
  },
  "pixel-bot": {
    bg: ["#0e231d", "#050e0c"],
    sphere: ["#a7f3d0", "#10b981", "#047857", "#064e3b"],
    eye: "#021f17",
  },
  "cyber-agent": {
    bg: ["#21152d", "#0b0610"],
    sphere: ["#f5d0fe", "#a855f7", "#7e22ce", "#581c87"],
    eye: "#150524",
  },
  "astro-bot": {
    bg: ["#0e2329", "#040e11"],
    sphere: ["#a5f3fc", "#06b6d4", "#0e7490", "#164e63"],
    eye: "#031f24",
  },
  "echo-bot": {
    bg: ["#2c0e18", "#120409"],
    sphere: ["#fbcfe8", "#ec4899", "#be185d", "#831843"],
    eye: "#1f030f",
  },
  "aurora-ai": {
    bg: ["#0e2320", "#040e0c"],
    sphere: ["#99f6e4", "#14b8a6", "#0f766e", "#134e4a"],
    eye: "#021f1b",
  },
  "nexus-ai": {
    bg: ["#2c142c", "#120512"],
    sphere: ["#e9d5ff", "#c084fc", "#9333ea", "#6b21a8"],
    eye: "#1b051e",
  },
  "solis-ai": {
    bg: ["#181e29", "#080c14"],
    sphere: ["#cbd5e1", "#64748b", "#334155", "#1e293b"],
    eye: "#090d14",
  },
  "glitch-bot": {
    bg: ["#2c1a0e", "#120a05"],
    sphere: ["#fef08a", "#eab308", "#ca8a04", "#854d0e"],
    eye: "#1b1202",
  },
  "zeno-bot": {
    bg: ["#2c0e0e", "#120404"],
    sphere: ["#fecaca", "#ef4444", "#b91c1c", "#7f1d1d"],
    eye: "#1f0202",
  },
  "grok-bot": {
    bg: ["#24262b", "#0f1013"],
    sphere: ["#ffffff", "#e2e4e9", "#b6b9c2", "#8c909b"],
    eye: "#141518",
  },
  "sparky-bot": {
    bg: ["#2c1a0e", "#120a05"],
    sphere: ["#fed7aa", "#f97316", "#c2410c", "#7c2d12"],
    eye: "#1b0b04",
  },
  "fazer-blue": {
    bg: ["#0000cc", "#000066"],
    sphere: ["#dbdbfe", "#4d4dff", "#0000ff", "#0000a8"],
    eye: "#ffffff",
  },
};

export function resolveOrbAvatarPreset(
  avatarHint?: string | null,
  handleSeed?: string | null,
): OrbAvatarPresetKey {
  if (typeof avatarHint === "string" && avatarHint.trim().length > 0) {
    const clean = avatarHint
      .trim()
      .toLowerCase()
      .replace(/^\/ai-avatars\//, "")
      .replace(/\.svg$/, "");
    if (clean in FAZER_ORB_AVATAR_PRESETS) {
      return clean as OrbAvatarPresetKey;
    }
  }
  const cleanSeed = sanitizeAsciiLine(handleSeed ?? "").replace(/^@+/, "").toLowerCase();
  if (cleanSeed.length > 0) {
    let hash = 0;
    for (let i = 0; i < cleanSeed.length; i += 1) {
      hash = (hash * 31 + cleanSeed.charCodeAt(i)) >>> 0;
    }
    return FAZER_ORB_AVATAR_ORDER[hash % FAZER_ORB_AVATAR_ORDER.length]!;
  }
  return "fazer-blue";
}

export type OrbPillVisualKind = "usdc" | "asset" | "platform" | "fazer" | "avatar" | "refund" | "security" | "claim" | "alert";

export type OrbPlatform = "x" | "discord" | "github" | "farcaster" | "telegram" | "google";

/**
 * The inline data URI the orb draws for a non-USDC asset (USDC keeps its inline vector logo).
 * Generated from apps/web/public/tokens at build time - a stock added there joins automatically.
 */
export function orbTokenIconDataUri(symbol: string): string | null {
  return ORB_TOKEN_ICON_DATA_URIS[symbol.trim().toUpperCase()] ?? null;
}
export type OrbPillLayout = "single" | "stack" | "call";

export interface OrbPillPresentation {
  layout: OrbPillLayout;
  visualKind: OrbPillVisualKind;
  chainBadge: string | null;
  platformBadge?: OrbPlatform | null;
  assetSymbol?: string | null;
  avatarPreset: OrbAvatarPresetKey;
  primaryText: string;
  secondaryText: string | null;
  captionAbove: boolean;
  callId: string | null;
}

import { createAcceptGestureTracker, isGenuineEvent } from "./orb-gesture.ts";
import { ORB_TOKEN_ICON_DATA_URIS } from "./orb-token-icons.gen.ts";

// Plain English event words that generic titles start with ("Deposit Received"): never tickers,
// but a case-insensitive title parse used to lift them ("DEPOSIT") into copy and visuals.
const ORB_GENERIC_EVENT_WORDS = new Set(["DEPOSIT", "PAYMENT", "TRANSFER", "BRIDGE", "GATEWAY", "RECEIVED", "SENT"]);

function orbAssetSymbol(input: { title?: string | null; body?: string | null; assetSymbol?: string | null }): string {
  const explicit = typeof input.assetSymbol === "string" ? input.assetSymbol.trim().toUpperCase() : "";
  if (/^[A-Z0-9]{1,12}$/.test(explicit) && !ORB_GENERIC_EVENT_WORDS.has(explicit)) return explicit;
  const title = input.title ?? "";
  // Case-sensitive on purpose: real tickers are uppercase in copy, while generic sentence-case
  // titles ("Deposit Received") must never parse their first word as one.
  const received = /^\s*([A-Z0-9]{1,12})\s+Received\b/.exec(title)?.[1];
  if (received && !ORB_GENERIC_EVENT_WORDS.has(received.toUpperCase())) return received.toUpperCase();
  const matches = [...(input.body ?? "").matchAll(/[0-9][0-9,]*(?:\.[0-9]+)?\s*([A-Z0-9]{1,12})\b/g)].map((m) => m[1]!.toUpperCase());
  const unique = [...new Set(matches)];
  return unique.length === 1 ? unique[0]! : unique.includes("USDC") ? "USDC" : "";
}

const KNOWN_CHAIN_BADGES = new Set(["Arc", "Base", "Arbitrum", "Optimism", "Polygon", "Ethereum", "Avalanche", "Solana"]);

function resolveOrbPlatform(body: string, title = ""): OrbPlatform | null {
  const combined = `${title} ${body}`;
  const match = combined.match(/\b(?:on|via)\s+(X|Twitter|Discord|GitHub|Farcaster|Warpcast|Telegram|Google|Email)\b/i);
  if (!match) return null;
  const raw = match[1]!.toLowerCase();
  if (raw === "x" || raw === "twitter") return "x";
  if (raw === "discord") return "discord";
  if (raw === "github") return "github";
  if (raw === "farcaster" || raw === "warpcast") return "farcaster";
  if (raw === "telegram") return "telegram";
  if (raw === "google" || raw === "email") return "google";
  return null;
}

export function describeOrbPillPresentation(
  summary: string,
  item?: Partial<OrbNotificationItem>,
): OrbPillPresentation {
  const cleanSummary = sanitizeAsciiLine(summary || (item ? formatOrbSummary({ title: item.title ?? "", body: item.body ?? "", summary: item.summary ?? "", ...item }) : "New Fazer activity"));
  const summaryLower = cleanSummary.toLowerCase();
  const titleLower = sanitizeAsciiLine(item?.title ?? "").toLowerCase();
  const body = sanitizeAsciiLine(item?.body ?? "");
  const bodyLower = body.toLowerCase();
  const assetSymbol = orbAssetSymbol({ title: item?.title, body, assetSymbol: item?.assetSymbol });
  const cat = (item?.category ?? "").toLowerCase();

  const handleFromItem = normalizeHandle(item?.handle);
  const handleFromSummary = normalizeHandle(cleanSummary.match(/(@[A-Za-z0-9_.-]+)/)?.[1]);
  const handleFromBody = normalizeHandle(body.match(/(@[A-Za-z0-9_.-]+)/)?.[1]);
  const who = handleFromItem || handleFromSummary || handleFromBody;

  const rawChain =
    formatShortChainName(item?.chain) ||
    formatShortChainName(cleanSummary.match(/\bon\s+(Arc|Base|Arbitrum|Optimism|Polygon|Avalanche|Ethereum|Solana)\b/i)?.[1]) ||
    formatShortChainName(body.match(/\bon\s+([A-Za-z0-9 .-]+?)(?:\.|$)/i)?.[1]);
  const chainBadge = KNOWN_CHAIN_BADGES.has(rawChain) ? rawChain : null;

  if ((item && isIncomingCallNotification(item)) || summaryLower.startsWith("incoming call")) {
    return {
      layout: "call",
      visualKind: "avatar",
      chainBadge: null,
      avatarPreset: resolveOrbAvatarPreset(item?.avatar, who || item?.title),
      primaryText: who || sanitizeAsciiLine(item?.title ?? "") || "Fazer caller",
      secondaryText: null,
      captionAbove: false,
      callId: typeof item?.callId === "string" && item.callId.length > 0 ? item.callId : null,
    };
  }

  if (titleLower.includes("missed") || summaryLower.startsWith("missed call")) {
    return {
      layout: "single",
      visualKind: who || item?.avatar ? "avatar" : "claim",
      chainBadge: null,
      avatarPreset: resolveOrbAvatarPreset(item?.avatar, who || item?.title),
      primaryText: cleanSummary,
      secondaryText: null,
      captionAbove: false,
      callId: null,
    };
  }

  if (cat === "chat" || titleLower.includes("message") || summaryLower.startsWith("message from ")) {
    const msgMatch = cleanSummary.match(/^Message from ([^:]+?)(?::\s*(.+))?$/i);
    const sender = who || normalizeHandle(msgMatch?.[1]) || sanitizeAsciiLine(msgMatch?.[1] ?? "") || "Message";
    const preview = sanitizeAsciiLine(
      item?.preview ??
        msgMatch?.[2] ??
        (bodyLower !== "sent you a message" && !bodyLower.startsWith("message from ") ? body : ""),
    );
    if (preview) {
      return {
        layout: "stack",
        visualKind: "avatar",
        chainBadge: null,
        avatarPreset: resolveOrbAvatarPreset(item?.avatar, sender),
        primaryText: sender,
        secondaryText: truncatePreview(preview, 32),
        captionAbove: false,
        callId: null,
      };
    }
    return {
      layout: "single",
      visualKind: "avatar",
      chainBadge: null,
      avatarPreset: resolveOrbAvatarPreset(item?.avatar, sender),
      primaryText: cleanSummary,
      secondaryText: null,
      captionAbove: false,
      callId: null,
    };
  }

  if (summaryLower.includes("failed") || titleLower.includes("failed") || titleLower.includes("needs your action")) {
    return {
      layout: "single",
      visualKind: "alert",
      chainBadge: null,
      avatarPreset: "fazer-blue",
      primaryText: cleanSummary,
      secondaryText: null,
      captionAbove: false,
      callId: null,
    };
  }

  if (cat === "security" || item?.type === "security" || titleLower.includes("sign-in") || summaryLower.includes("sign-in")) {
    return {
      layout: "single",
      visualKind: "security",
      chainBadge: null,
      avatarPreset: "fazer-blue",
      primaryText: cleanSummary,
      secondaryText: null,
      captionAbove: false,
      callId: null,
    };
  }

  if (summaryLower.startsWith("refunded") || titleLower.includes("refund") || bodyLower.includes("refunded")) {
    return {
      layout: "single",
      visualKind: "refund",
      chainBadge: null,
      avatarPreset: "fazer-blue",
      primaryText: cleanSummary,
      secondaryText: null,
      captionAbove: false,
      callId: null,
    };
  }

  if (
    titleLower === "payment sent" ||
    titleLower.startsWith("payment sent") ||
    summaryLower.includes(" sent to ")
  ) {
    const platformBadge = resolveOrbPlatform(body, item?.title ?? "");
    if (platformBadge) {
      return {
        layout: "single",
        visualKind: "platform",
        chainBadge: null,
        platformBadge,
        assetSymbol: assetSymbol || null,
        avatarPreset: "fazer-blue",
        primaryText: cleanSummary,
        secondaryText: null,
        captionAbove: false,
        callId: null,
      };
    }
    return {
      layout: "single",
      visualKind: assetSymbol === "USDC" ? "usdc" : assetSymbol && orbTokenIconDataUri(assetSymbol) ? "asset" : "fazer",
      chainBadge,
      assetSymbol: assetSymbol || null,
      avatarPreset: "fazer-blue",
      primaryText: cleanSummary,
      secondaryText: null,
      captionAbove: false,
      callId: null,
    };
  }

  // Any identified asset arriving - USDC, ETH or a stock - is the incoming-money visual, however
  // the copy phrases it ("Deposit Received", "NFLX Received", "arrived").
  const assetReceivedCopy =
    assetSymbol !== "" &&
    (titleLower.includes("received") ||
      titleLower.includes("arrived") ||
      titleLower.includes("deposit") ||
      summaryLower.includes("received") ||
      summaryLower.includes("arrived") ||
      bodyLower.startsWith("received "));

  if (
    summaryLower.includes("usdc received") ||
    summaryLower.includes("usdc arrived") ||
    summaryLower.includes("bridge completed") ||
    cat === "bridge" ||
    titleLower === "usdc received" ||
    titleLower.includes("bridge") ||
    bodyLower.startsWith("received ") ||
    assetReceivedCopy
  ) {
    return {
      layout: "single",
      visualKind: assetSymbol === "USDC" ? "usdc" : assetSymbol && orbTokenIconDataUri(assetSymbol) ? "asset" : "fazer",
      chainBadge,
      assetSymbol: assetSymbol || null,
      avatarPreset: "fazer-blue",
      primaryText: cleanSummary,
      secondaryText: null,
      captionAbove: false,
      callId: null,
    };
  }

  if (who || item?.avatar) {
    return {
      layout: "single",
      visualKind: "avatar",
      chainBadge: null,
      avatarPreset: resolveOrbAvatarPreset(item?.avatar, who),
      primaryText: cleanSummary,
      secondaryText: null,
      captionAbove: false,
      callId: null,
    };
  }

  return {
    layout: "single",
    visualKind: "claim",
    chainBadge: null,
    avatarPreset: "fazer-blue",
    primaryText: cleanSummary,
    secondaryText: null,
    captionAbove: false,
    callId: null,
  };
}

export const NOTIFY_PILL_STYLE = `
:host {
  all: initial; position: fixed; z-index: 2147483647; display: flex; align-items: center;
  pointer-events: none; overflow: visible;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif;
}
:host([hidden]) { display: none; }
.notify-pill {
  display: inline-flex; align-items: center; gap: 10px; box-sizing: border-box;
  width: fit-content; min-width: 210px; max-width: min(320px, calc(100vw - 88px));
  min-height: 44px; margin: 0; padding: 8px 14px 8px 10px;
  border-radius: 999px; background: var(--fazer-surface-card, #ffffff);
  border: 1px solid var(--fazer-surface-edge, rgba(13, 16, 23, 0.12));
  box-shadow: 0 10px 28px -6px rgb(13 16 23 / 0.22), 0 2px 8px -2px rgb(13 16 23 / 0.1);
  color: var(--fazer-surface-ink, #0d1017);
  cursor: pointer; pointer-events: auto; outline: none;
  user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
  interpolate-size: allow-keywords;
  transition:
    width 240ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 160ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 160ms ease;
}
.notify-pill[data-layout="stack"], .notify-pill[data-layout="call"] {
  border-radius: 24px; padding: 8px 12px 8px 10px;
}
.notify-pill[data-layout="call"] { gap: 10px; padding: 8px 10px; }
.notify-pill:focus-visible { outline: 2px solid var(--fazer-ring); outline-offset: 2px; }
/* The unified stack: pinned call row + toast rows + overflow pill share one anchored column. */
.notify-stack {
  display: flex; flex-direction: column; align-items: flex-start; gap: 8px;
  pointer-events: none;
}
.notify-stack[data-expanded] {
  max-height: min(320px, calc(100vh - 140px));
  overflow-y: auto;
  overscroll-behavior: contain;
  pointer-events: auto;
  scrollbar-width: thin;
  padding-inline-end: 2px;
}
:host([data-vdir="up"]) .notify-stack { flex-direction: column-reverse; }
:host([data-side="right"]) .notify-stack { align-items: flex-end; }
:host([data-side="left"]) .notify-stack { align-items: flex-start; }
.notify-row { display: flex; flex: none; pointer-events: none; }
.notify-row[hidden] { display: none; }
.notify-overflow {
  flex: none; display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box;
  height: 26px; margin: 0; padding: 0 12px; border-radius: 999px; cursor: pointer;
  background: var(--fazer-surface-card, #ffffff);
  border: 1px solid var(--fazer-surface-edge, rgba(13, 16, 23, 0.12));
  box-shadow: 0 4px 14px -4px rgb(13 16 23 / 0.18);
  color: var(--fazer-surface-muted, #5e6573);
  font: 600 11px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif;
  letter-spacing: 0.01em; pointer-events: auto; outline: none;
  user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
}
.notify-overflow:hover { color: var(--fazer-surface-ink, #0d1017); }
.notify-overflow:focus-visible { outline: 2px solid var(--fazer-ring); outline-offset: 2px; }
.notify-overflow[hidden] { display: none; }
.notify-visual {
  position: relative; flex: none; width: 28px; height: 28px;
  display: grid; place-items: center; overflow: visible;
}
.notify-pill[data-layout="call"] .notify-visual { width: 30px; height: 30px; }
.notify-avatar {
  display: none; width: 100%; height: 100%; border-radius: 9999px; overflow: hidden;
  box-shadow: 0 0 0 1px var(--fazer-surface-edge, rgba(13, 16, 23, 0.12));
}
.notify-pill[data-visual="avatar"] .notify-avatar { display: block; }
.notify-usdc-wrap {
  display: none; position: relative; width: 100%; height: 100%;
}
.notify-pill[data-visual="usdc"] .notify-usdc-wrap { display: block; }
.notify-usdc-svg { display: block; width: 100%; height: 100%; border-radius: 9999px; }
.notify-asset-wrap {
  display: none; position: relative; width: 100%; height: 100%;
}
.notify-pill[data-visual="asset"] .notify-asset-wrap { display: block; }
.notify-asset-svg { display: block; width: 100%; height: 100%; border-radius: 9999px; overflow: hidden; }
.notify-platform-wrap {
  display: none; position: relative; width: 100%; height: 100%;
}
.notify-pill[data-visual="platform"] .notify-platform-wrap { display: block; }
.notify-platform-svg {
  display: block; width: 100%; height: 100%; border-radius: 9999px; overflow: hidden;
  box-shadow: 0 0 0 1px var(--fazer-surface-edge, rgba(13, 16, 23, 0.12));
}
.notify-platform-svg [data-platform] { display: none; }
.notify-platform-svg[data-platform="x"] [data-platform="x"],
.notify-platform-svg[data-platform="discord"] [data-platform="discord"],
.notify-platform-svg[data-platform="github"] [data-platform="github"],
.notify-platform-svg[data-platform="farcaster"] [data-platform="farcaster"],
.notify-platform-svg[data-platform="telegram"] [data-platform="telegram"],
.notify-platform-svg[data-platform="google"] [data-platform="google"] { display: block; }
.notify-chain-badge {
  display: none; position: absolute; right: -2px; bottom: -2px; width: 12px; height: 12px;
  border-radius: 9999px; overflow: hidden;
  box-shadow: 0 0 0 1.5px var(--fazer-surface-card, #ffffff);
}
.notify-chain-badge[data-active] { display: block; }
.notify-chain-badge [data-chain] { display: none; }
.notify-chain-badge[data-chain="Arc"] [data-chain="Arc"],
.notify-chain-badge[data-chain="Base"] [data-chain="Base"],
.notify-chain-badge[data-chain="Arbitrum"] [data-chain="Arbitrum"],
.notify-chain-badge[data-chain="Optimism"] [data-chain="Optimism"],
.notify-chain-badge[data-chain="Polygon"] [data-chain="Polygon"],
.notify-chain-badge[data-chain="Ethereum"] [data-chain="Ethereum"],
.notify-chain-badge[data-chain="Avalanche"] [data-chain="Avalanche"],
.notify-chain-badge[data-chain="Solana"] [data-chain="Solana"] { display: block; }
.notify-icon-wrap {
  display: none; width: 28px; height: 28px; border-radius: 9999px;
  align-items: center; justify-content: center;
  background: var(--fazer-surface-hover, rgba(13, 16, 23, 0.06));
  color: var(--fazer-surface-ink, #0d1017);
}
.notify-pill[data-visual="refund"] .notify-icon-wrap,
.notify-pill[data-visual="security"] .notify-icon-wrap,
.notify-pill[data-visual="claim"] .notify-icon-wrap,
.notify-pill[data-visual="fazer"] .notify-icon-wrap,
.notify-pill[data-visual="alert"] .notify-icon-wrap { display: flex; }
.notify-pill[data-visual="fazer"] .notify-icon-wrap { color: #ffffff; background: ${FAZER_BRAND_BLUE}; }
.notify-pill[data-visual="alert"] .notify-icon-wrap { color: #ffffff; background: #dc2626; }
.notify-pill[data-visual="refund"] .notify-icon-wrap { color: #ffffff; background: #16a34a; }
.notify-icon-wrap [data-icon] { display: none; }
.notify-icon-wrap .notify-fazer-mark { display: none; }
.notify-pill[data-visual="fazer"] .notify-icon-wrap > svg:first-child { display: none; }
.notify-pill[data-visual="fazer"] .notify-icon-wrap .notify-fazer-mark { display: block; }
.notify-pill[data-visual="refund"] .notify-icon-wrap [data-icon="refund"],
.notify-pill[data-visual="security"] .notify-icon-wrap [data-icon="security"],
.notify-pill[data-visual="claim"] .notify-icon-wrap [data-icon="claim"],
.notify-pill[data-visual="alert"] .notify-icon-wrap [data-icon="alert"] { display: block; }
.notify-copy {
  display: flex; flex-direction: column; justify-content: center; min-width: 0; flex: 1 1 auto; gap: 1px;
  overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif;
}
.notify-caption {
  display: none; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  font: 500 11px/1.15 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif;
  color: var(--fazer-surface-muted, #5e6573); opacity: 0.78;
}
.notify-label {
  display: block; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  font: 600 13px/1.2 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif;
  letter-spacing: -0.01em; color: var(--fazer-surface-ink, #0d1017);
}
.notify-pill[data-layout="stack"] .notify-label { font-size: 12.5px; }
.notify-subline {
  display: none; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  font: 400 12px/1.2 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif;
  color: var(--fazer-surface-muted, #5e6573); opacity: 0.85;
}
.notify-caption[data-visible], .notify-subline[data-visible] { display: block; }
.notify-actions {
  display: none; align-items: center; gap: 6px; flex: none; margin-left: 2px;
}
.notify-pill[data-layout="call"] .notify-actions { display: flex; }
.notify-action {
  display: grid; place-items: center; box-sizing: border-box; width: 28px; height: 28px;
  margin: 0; padding: 0; border: 0; border-radius: 9999px; cursor: pointer;
  transition: transform 100ms cubic-bezier(0.16, 1, 0.3, 1), opacity 160ms ease, background-color 140ms ease;
  outline: none; -webkit-tap-highlight-color: transparent; touch-action: manipulation;
}
.notify-action:hover { transform: scale(1.08); }
.notify-action:active { transform: scale(0.92); }
.notify-action:focus-visible { outline: 2px solid var(--fazer-ring); outline-offset: 2px; }
.notify-action-decline { background: #ef4444; color: #ffffff; }
.notify-action-decline:hover { background: #dc2626; transform: scale(1.08); }
.notify-action-accept { background: #16a34a; color: #ffffff; }
.notify-action-accept:hover { background: #15803d; transform: scale(1.08); }
.notify-action-mute { display: none; background: var(--fazer-surface-hover, rgba(13, 16, 23, 0.06)); color: var(--fazer-surface-ink, #0d1017); }
.notify-action-mute[data-muted] { background: var(--fazer-accent, #315cff); color: #ffffff; }
.notify-action-mute [data-icon="mic-off"] { display: none; }
.notify-action-mute[data-muted] [data-icon="mic-off"] { display: block; }
.notify-action-mute[data-muted] [data-icon="mic"] { display: none; }
.notify-live-status {
  display: none; align-items: center; gap: 5px; max-width: 100%;
  white-space: nowrap; overflow: hidden;
}
.notify-live-phone { flex: none; display: block; color: #30d158; }
.notify-live-time {
  flex: none; display: inline-block; min-width: 38px;
  font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif;
  font-variant-numeric: tabular-nums; color: var(--fazer-surface-muted, #5e6573); letter-spacing: 0.01em;
}
.notify-live-time[data-live] { color: #30d158; }
.notify-live-dots { flex: none; display: none; align-items: flex-end; gap: 2px; height: 10px; margin-left: 1px; }
.notify-live-dots i {
  display: block; width: 2.5px; border-radius: 2px; background: #30d158; opacity: 0.85;
  height: 10px; transform-origin: bottom center; transform: scaleY(0.35); will-change: transform;
  animation: notify-live-bar 1.1s ease-in-out infinite;
}
.notify-live-dots i:nth-child(2) { animation-delay: 0.18s; }
.notify-live-dots i:nth-child(3) { animation-delay: 0.36s; }
.notify-live-dots[data-amplitude] i { animation: none; transition: transform 100ms linear, opacity 100ms linear; }
@keyframes notify-live-bar {
  0%, 100% { transform: scaleY(0.35); opacity: 0.55; }
  50% { transform: scaleY(1); opacity: 1; }
}
/* Live call mode: the pill keeps the same theme surface as every other orb element. It was
   a hardcoded obsidian slab with a heavy drop shadow before, an inverted black pill floating
   over light pages, which the design system bans and the product owner rejected outright. */
.notify-pill[data-mode="live-call"] {
  width: 220px; min-width: 220px; max-width: min(220px, calc(100vw - 88px));
  border-radius: 999px; background: var(--fazer-surface-card, #ffffff);
  border: 1px solid var(--fazer-surface-edge, rgba(13, 16, 23, 0.12));
  box-shadow: none;
  color: var(--fazer-surface-ink, #0d1017);
  transition: transform 160ms cubic-bezier(0.16, 1, 0.3, 1), border-radius 220ms cubic-bezier(0.16, 1, 0.3, 1), background-color 220ms ease;
}
.notify-pill[data-mode="live-call"] .notify-caption,
.notify-pill[data-mode="live-call"] .notify-subline { display: none; }
.notify-pill[data-mode="live-call"] .notify-live-status { display: flex; }
.notify-pill[data-mode="live-call"][data-connected] .notify-live-dots { display: flex; }
.notify-pill[data-mode="live-call"] .notify-action-accept { display: none; }
@keyframes fazer-call-marquee {
  0%, 18% { transform: translateX(0); }
  52%, 68% { transform: translateX(var(--fazer-marquee-shift, -32%)); }
  100% { transform: translateX(0); }
}
@keyframes fazer-call-shimmer {
  from { transform: translateX(-100%); }
  to { transform: translateX(100%); }
}
.notify-pill[data-layout="call"] {
  min-width: 224px; max-width: min(308px, calc(100vw - 88px));
}
.notify-pill[data-layout="call"] .notify-label {
  position: relative;
  font-size: 14px; line-height: 1.2; letter-spacing: -0.015em;
  display: inline-block; width: fit-content; min-width: 0; max-width: none; overflow: visible; overflow-x: clip; text-overflow: clip;
  text-align: left;
  align-self: flex-start;
}
.notify-pill[data-layout="call"] .notify-label::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image: linear-gradient(
    100deg,
    transparent 35%,
    color-mix(in srgb, var(--fazer-surface-card, #ffffff) 72%, transparent) 50%,
    transparent 65%
  );
  transform: translateX(-100%);
  will-change: transform;
  animation: fazer-call-shimmer 1.8s linear infinite;
}
.notify-pill[data-layout="call"] .notify-label[data-marquee="true"] {
  text-align: left;
  padding-right: 14px;
  will-change: transform;
  animation: fazer-call-marquee 6.5s ease-in-out infinite;
}
.notify-pill[data-mode="live-call"][data-phase="incoming"] {
  width: fit-content; min-width: 224px; max-width: min(308px, calc(100vw - 88px));
  padding: 7px 10px 7px 9px; gap: 10px;
}
.notify-pill[data-mode="live-call"][data-phase="incoming"] .notify-live-status { display: none; }
.notify-pill[data-mode="live-call"][data-phase="incoming"] .notify-actions { margin-left: 4px; }
.notify-pill[data-mode="live-call"][data-phase="incoming"] .notify-action-accept { display: grid; }
.notify-pill[data-mode="live-call"][data-connected] .notify-action-mute { display: grid; }
.notify-pill[data-mode="live-call"][data-phase="ended"] .notify-actions { display: none; }
@media (prefers-reduced-motion: reduce) {
  .notify-pill, .notify-action { transition: none; }
  .notify-action:hover, .notify-action-decline:hover, .notify-action-accept:hover, .notify-action:active { transform: none; }
  .notify-live-dots i { animation: none; transform: scaleY(0.6); }
  .notify-pill[data-layout="call"] .notify-label::after { animation: none; display: none; }
  .notify-pill[data-layout="call"] .notify-label[data-marquee="true"] { animation: none; text-overflow: ellipsis; overflow: hidden; max-width: 100%; }
}
@media print { :host { display: none; } }
`;

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
  ...children: SVGElement[]
): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (children.length > 0) node.append(...children);
  return node;
}

export interface OrbNotificationPillDomCallbacks {
  onOpen?: (item: OrbPillPresentation) => void;
  onAcceptCall?: (callId: string | null) => void;
  onDeclineCall?: (callId: string | null) => void;
  /** Live call mode controls (the pill morphed into the call pill). */
  onMute?: () => void;
  onEndCall?: () => void;
  /** Explicit live-pill tap when microphone access is needed. */
  onOpenMicPermission?: (message: { type: typeof ORB_OPEN_MIC_PERMISSION_MESSAGE; callId: string | null }) => void;
}

export interface OrbNotificationPillDom {
  pill: HTMLElement;
  label: HTMLElement;
  caption: HTMLElement;
  subline: HTMLElement;
  acceptButton: HTMLButtonElement;
  declineButton: HTMLButtonElement;
  muteButton: HTMLButtonElement;
  liveTime: HTMLElement;
  render: (presentation: OrbPillPresentation, rawSummary: string) => void;
  /** Morphs the pill into the live-call look on the shared theme surface; render on every timer tick. */
  renderCall: (state: CallIslandState, nowMs: number) => void;
  /** Leaves live-call mode, restoring normal notification rendering. */
  clearCall: () => void;
}

let nextOrbAvatarGradId = 0;

/**
 * Creates a single reusable, zero-network-fetch Shadow DOM notification pill using
 * inline Fazer orb avatar SVGs, official USDC + chain mini-badges, and compact
 * iPhone Dynamic Island Accept/Decline actions for incoming calls.
 */
export function createOrbNotificationPillDom(
  doc: Document,
  callbacks?: OrbNotificationPillDomCallbacks,
): OrbNotificationPillDom {
  let latestPresentation: OrbPillPresentation | null = null;
  const gradSeq = ++nextOrbAvatarGradId;
  const bgGradId = `fazer-orb-bg-${gradSeq}`;
  const spGradId = `fazer-orb-sp-${gradSeq}`;

  const pill = doc.createElement("div");
  pill.className = "notify-pill";
  pill.setAttribute("role", "button");
  pill.tabIndex = 0;
  pill.setAttribute("aria-label", "Open Fazer notification");

  const visual = doc.createElement("span");
  visual.className = "notify-visual";
  visual.setAttribute("aria-hidden", "true");

  // 1. Pre-mounted inline Fazer orb avatar SVG (mutated in-place per preset stop colors).
  // Each pill gets unique gradient IDs: in Chromium, url(#id) resolves to the first matching
  // element in the ShadowRoot, so duplicate IDs caused toast rows to reference the hidden
  // (display: none) call row's <defs> and render completely transparent avatars.
  const bgStop0 = svgEl(doc, "stop", { offset: "0%", "stop-color": "#0000cc" });
  const bgStop1 = svgEl(doc, "stop", { offset: "100%", "stop-color": "#000066" });
  const bgGrad = svgEl(doc, "radialGradient", { id: bgGradId, cx: "50%", cy: "50%", r: "70%" }, bgStop0, bgStop1);
  const spStop0 = svgEl(doc, "stop", { offset: "0%", "stop-color": "#dbdbfe" });
  const spStop1 = svgEl(doc, "stop", { offset: "55%", "stop-color": "#4d4dff" });
  const spStop2 = svgEl(doc, "stop", { offset: "85%", "stop-color": "#0000ff" });
  const spStop3 = svgEl(doc, "stop", { offset: "100%", "stop-color": "#0000a8" });
  const spGrad = svgEl(doc, "radialGradient", { id: spGradId, cx: "38%", cy: "42%", r: "62%" }, spStop0, spStop1, spStop2, spStop3);
  const eyeLeft = svgEl(doc, "rect", { x: "75", y: "145", width: "46", height: "98", rx: "23", fill: "#ffffff" });
  const eyeRight = svgEl(doc, "rect", { x: "155", y: "115", width: "46", height: "92", rx: "23", fill: "#ffffff" });
  const avatarSvg = svgEl(
    doc,
    "svg",
    { viewBox: "0 0 400 400", class: "notify-avatar", fill: "none" },
    svgEl(doc, "defs", {}, bgGrad, spGrad),
    svgEl(doc, "rect", { width: "400", height: "400", fill: `url(#${bgGradId})` }),
    svgEl(doc, "circle", { cx: "160", cy: "275", r: "235", fill: `url(#${spGradId})` }),
    svgEl(doc, "g", { transform: "rotate(35 150 200)" }, eyeLeft, eyeRight),
  );

  // 2. Pre-mounted inline official USDC logo SVG + chain mini-badge SVG.
  const usdcWrap = doc.createElement("span");
  usdcWrap.className = "notify-usdc-wrap";
  const usdcSvg = svgEl(
    doc,
    "svg",
    { viewBox: "0 0 96 96", class: "notify-usdc-svg", fill: "none" },
    svgEl(doc, "path", {
      d: "M48 95C73.9574 95 95 73.9574 95 48C95 22.0426 73.9574 1 48 1C22.0426 1 1 22.0426 1 48C1 73.9574 22.0426 95 48 95Z",
      fill: "#0B53BF",
    }),
    svgEl(doc, "path", {
      d: "M56.4609 13.7778V19.8291C68.5341 23.4716 77.3759 34.6928 77.3759 47.9997C77.3759 61.3066 68.5341 72.5278 56.4609 76.1703V82.2216C71.8534 78.4616 83.2509 64.5672 83.2509 47.9997C83.2509 31.4322 71.8534 17.5378 56.4609 13.7778Z",
      fill: "white",
    }),
    svgEl(doc, "path", {
      d: "M18.625 47.9997C18.625 34.6928 27.4669 23.4716 39.54 19.8291V13.7778C24.1475 17.5378 12.75 31.4322 12.75 47.9997C12.75 64.5672 24.1475 78.4616 39.54 82.2216V76.1703C27.4669 72.5572 18.625 61.3066 18.625 47.9997Z",
      fill: "white",
    }),
    svgEl(doc, "path", {
      d: "M60.6319 54.5506C60.6319 42.5362 41.8025 47.4713 41.8025 40.8325C41.8025 38.4531 43.7119 36.9256 47.3544 36.9256C51.7019 36.9256 53.2 39.0406 53.67 41.89H59.6625C59.1279 36.5426 56.0588 33.1662 50.9382 32.1604V27.4375H45.0632V31.9918C39.4534 32.7062 35.9275 35.973 35.9275 40.8325C35.9275 52.9056 54.7863 48.3819 54.7863 54.9031C54.7863 57.3706 52.4069 59.0156 48.3825 59.0156C43.1244 59.0156 41.3913 56.695 40.745 53.4931H34.8994C35.2781 59.3502 38.8897 63.0159 45.0632 63.9307V68.5625H50.9382V63.9923C56.9633 63.2139 60.6319 59.7089 60.6319 54.5506Z",
      fill: "white",
    }),
  );

  const chainBadgeSvg = svgEl(
    doc,
    "svg",
    { viewBox: "0 0 32 32", class: "notify-chain-badge", fill: "none" },
    svgEl(
      doc,
      "g",
      { "data-chain": "Arc" },
      svgEl(doc, "circle", { cx: "16", cy: "16", r: "16", fill: "#1B3158" }),
      svgEl(doc, "path", {
        d: "M16 5.5C19.6 5.5 22.8 10.6 24.4 23.7H21.2C20.4 17.5 18.4 10.8 16 10.8C13.6 10.8 11.6 17.5 10.8 23.7H7.6C9.2 10.6 12.4 5.5 16 5.5Z",
        fill: "#ffffff",
      }),
      svgEl(doc, "path", { d: "M11.8 19.6C15.5 18.9 19.3 19.3 22.2 20.6L21.5 22.8C18.8 21.7 15.2 21.3 12 21.9Z", fill: "#ffffff" }),
    ),
    svgEl(
      doc,
      "g",
      { "data-chain": "Base" },
      svgEl(doc, "circle", { cx: "16", cy: "16", r: "16", fill: "#0232FF" }),
      svgEl(doc, "rect", { x: "0", y: "14.5", width: "21", height: "3", fill: "#ffffff" }),
    ),
    svgEl(
      doc,
      "g",
      { "data-chain": "Arbitrum" },
      svgEl(doc, "circle", { cx: "16", cy: "16", r: "16", fill: "#213147" }),
      svgEl(doc, "path", { d: "M16 6L24.5 11V21L16 26L7.5 21V11L16 6Z", stroke: "#98BCDC", "stroke-width": "2" }),
      svgEl(doc, "path", { d: "M14 11.5L9.5 21H12.3L16 13.5L19.7 21H22.5L18 11.5H14Z", fill: "#ffffff" }),
    ),
    svgEl(
      doc,
      "g",
      { "data-chain": "Optimism" },
      svgEl(doc, "circle", { cx: "16", cy: "16", r: "16", fill: "#FE0420" }),
      svgEl(doc, "circle", { cx: "11.5", cy: "16", r: "3.3", fill: "#ffffff" }),
      svgEl(doc, "rect", { x: "16.5", y: "12.8", width: "6.5", height: "6.4", rx: "2.2", fill: "#ffffff" }),
    ),
    svgEl(
      doc,
      "g",
      { "data-chain": "Polygon" },
      svgEl(doc, "circle", { cx: "16", cy: "16", r: "16", fill: "#7B3FE4" }),
      svgEl(doc, "path", {
        d: "M19.8 13L16 15.1L12.2 13L9 14.8V18.4L12.2 20.2L15.4 18.4V15.5L16.6 14.8V17.7L19.8 19.5L23 17.7V14.8L19.8 13Z",
        fill: "#ffffff",
      }),
    ),
    svgEl(
      doc,
      "g",
      { "data-chain": "Ethereum" },
      svgEl(doc, "circle", { cx: "16", cy: "16", r: "16", fill: "#627EEA" }),
      svgEl(doc, "path", { d: "M16 6L22 16L16 19.5L10 16L16 6ZM16 26L22 17.5L16 21L10 17.5L16 26Z", fill: "#ffffff" }),
    ),
    svgEl(
      doc,
      "g",
      { "data-chain": "Avalanche" },
      svgEl(doc, "circle", { cx: "16", cy: "16", r: "16", fill: "#E84142" }),
      svgEl(doc, "path", { d: "M16 7.5L23 21.5H18.8L16 16L13.2 21.5H9L16 7.5Z", fill: "#ffffff" }),
    ),
    svgEl(
      doc,
      "g",
      { "data-chain": "Solana" },
      svgEl(doc, "circle", { cx: "16", cy: "16", r: "16", fill: "#14161F" }),
      svgEl(doc, "path", { d: "M9 11H22L20 13H7L9 11ZM7 15H20L22 17H9L7 15ZM9 19H22L20 21H7L9 19Z", fill: "#14F195" }),
    ),
  );
  usdcWrap.append(usdcSvg);

  // Non-USDC asset visual: the token logo as an inline SVG image node with a data URI href, so the
  // pill keeps its zero-fetch rule (no <img>, no network, no async pop-in) while drawing real art.
  const assetWrap = doc.createElement("span");
  assetWrap.className = "notify-asset-wrap";
  const assetImgNode = svgEl(doc, "image", { x: "0", y: "0", width: "96", height: "96", preserveAspectRatio: "xMidYMid meet" });
  const assetSvg = svgEl(
    doc,
    "svg",
    { viewBox: "0 0 96 96", class: "notify-asset-svg", fill: "none" },
    svgEl(doc, "circle", { cx: "48", cy: "48", r: "48", fill: "#ffffff" }),
    assetImgNode,
  );
  assetWrap.append(assetSvg);

  // 3. Pre-mounted inline vector icons for refund, security, claim, and alert.
  const iconWrap = doc.createElement("span");
  iconWrap.className = "notify-icon-wrap";
  const iconSvg = svgEl(
    doc,
    "svg",
    { viewBox: "0 0 24 24", width: "16", height: "16", fill: "none", stroke: "currentColor", "stroke-width": "2.1", "stroke-linecap": "round", "stroke-linejoin": "round" },
    svgEl(
      doc,
      "g",
      { "data-icon": "refund" },
      svgEl(doc, "path", { d: "M9 14L4 9l5-5" }),
      svgEl(doc, "path", { d: "M4 9h10.5a5.5 5.5 0 0 1 0 11H11" }),
    ),
    svgEl(
      doc,
      "g",
      { "data-icon": "security" },
      svgEl(doc, "path", { d: "M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6l7-3z" }),
      svgEl(doc, "path", { d: "M9.5 12l1.7 1.7L15 10" }),
    ),
    svgEl(
      doc,
      "g",
      { "data-icon": "claim" },
      svgEl(doc, "path", { d: "M12 4v11" }),
      svgEl(doc, "path", { d: "M7.5 11.5L12 16l4.5-4.5" }),
      svgEl(doc, "path", { d: "M5 19.5h14" }),
    ),
    svgEl(
      doc,
      "g",
      { "data-icon": "alert" },
      svgEl(doc, "circle", { cx: "12", cy: "12", r: "8.5" }),
      svgEl(doc, "path", { d: "M12 8.5v4.2" }),
      svgEl(doc, "circle", { cx: "12", cy: "16", r: "0.75", fill: "currentColor" }),
    ),
  );
  const fazerMarkSvg = svgEl(
    doc,
    "svg",
    { viewBox: "145 184 735 656", "shape-rendering": "geometricPrecision", width: "16", height: "14", fill: "currentColor", class: "notify-fazer-mark", "aria-hidden": "true" },
    svgEl(doc, "path", { d: FAZER_MARK_PATH }),
  );
  iconWrap.append(iconSvg, fazerMarkSvg);

  const platformWrap = doc.createElement("span");
  platformWrap.className = "notify-platform-wrap";
  const tgGradId = `fazer-tg-${gradSeq}`;
  const platformSvg = svgEl(
    doc,
    "svg",
    { viewBox: "0 0 100 100", class: "notify-platform-svg", fill: "none" },
    svgEl(
      doc,
      "defs",
      {},
      svgEl(
        doc,
        "linearGradient",
        { id: tgGradId, x1: "50%", y1: "0%", x2: "50%", y2: "100%" },
        svgEl(doc, "stop", { offset: "0%", "stop-color": "#2AABEE" }),
        svgEl(doc, "stop", { offset: "100%", "stop-color": "#229ED9" }),
      ),
    ),
    svgEl(
      doc,
      "g",
      { "data-platform": "x" },
      svgEl(doc, "circle", { cx: "50", cy: "50", r: "50", fill: "#000000" }),
      svgEl(
        doc,
        "g",
        { transform: "translate(24, 24) scale(2.1667)" },
        svgEl(doc, "path", {
          fill: "#FFFFFF",
          d: "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z",
        }),
      ),
    ),
    svgEl(
      doc,
      "g",
      { "data-platform": "discord" },
      svgEl(doc, "circle", { cx: "50", cy: "50", r: "50", fill: "#5865F2" }),
      svgEl(
        doc,
        "g",
        { transform: "translate(22, 22) scale(2.3333)" },
        svgEl(doc, "path", {
          fill: "#FFFFFF",
          d: "M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.0777.0777 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z",
        }),
      ),
    ),
    svgEl(
      doc,
      "g",
      { "data-platform": "github" },
      svgEl(doc, "circle", { cx: "50", cy: "50", r: "50", fill: "#181717" }),
      svgEl(
        doc,
        "g",
        { transform: "translate(23, 23) scale(2.25)" },
        svgEl(doc, "path", {
          fill: "#FFFFFF",
          d: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
        }),
      ),
    ),
    svgEl(
      doc,
      "g",
      { "data-platform": "farcaster" },
      svgEl(doc, "circle", { cx: "50", cy: "50", r: "50", fill: "#855DCD" }),
      svgEl(
        doc,
        "g",
        { transform: "translate(23.5, 23.5) scale(2.208)" },
        svgEl(doc, "path", {
          fill: "#FFFFFF",
          d: "M5.25 3.5h13.5v2.2h-1.5v14.8h-3v-6.2a2.25 2.25 0 0 0-4.5 0v6.2h-3V5.7h-1.5z",
        }),
      ),
    ),
    svgEl(
      doc,
      "g",
      { "data-platform": "telegram" },
      svgEl(doc, "circle", { cx: "50", cy: "50", r: "50", fill: `url(#${tgGradId})` }),
      svgEl(
        doc,
        "g",
        { transform: "scale(4.16667)" },
        svgEl(doc, "path", {
          fill: "#FFFFFF",
          d: "M16.906 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z",
        }),
      ),
    ),
    svgEl(
      doc,
      "g",
      { "data-platform": "google" },
      svgEl(doc, "circle", { cx: "50", cy: "50", r: "49", fill: "#FFFFFF", stroke: "rgba(0,0,0,0.08)", "stroke-width": "2" }),
      svgEl(
        doc,
        "g",
        { transform: "translate(25, 25) scale(2.0833)" },
        svgEl(doc, "path", { fill: "#4285F4", d: "M23.52 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.81z" }),
        svgEl(doc, "path", { fill: "#34A853", d: "M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.28v3.11A12 12 0 0 0 12 24z" }),
        svgEl(doc, "path", { fill: "#FBBC05", d: "M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.8.14-1.57.38-2.29V6.6H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.4l4.01-3.11z" }),
        svgEl(doc, "path", { fill: "#EA4335", d: "M12 4.77c1.76 0 3.34.61 4.59 1.8l3.43-3.43C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.6l4.01 3.11C6.23 6.88 8.88 4.77 12 4.77z" }),
      ),
    ),
  );
  platformWrap.append(platformSvg);

  visual.append(avatarSvg, usdcWrap, assetWrap, platformWrap, iconWrap, chainBadgeSvg);

  // 4. Text stack: caption (optional above), bold label, optional muted subline below.
  const copy = doc.createElement("span");
  copy.className = "notify-copy";
  const caption = doc.createElement("span");
  caption.className = "notify-caption";
  const label = doc.createElement("span");
  label.className = "notify-label";
  const subline = doc.createElement("span");
  subline.className = "notify-subline";
  // Live-call status row (live-call mode only): green phone glyph, tabular timer, audio bars.
  const liveStatus = doc.createElement("span");
  liveStatus.className = "notify-live-status";
  const livePhone = svgEl(
    doc,
    "svg",
    { viewBox: "0 0 24 24", width: "11", height: "11", fill: "currentColor", class: "notify-live-phone", "aria-hidden": "true" },
    svgEl(doc, "path", { d: "M20.5 15.2a12.8 12.8 0 0 1-4-.64 1.8 1.8 0 0 0-1.82.44l-1.9 1.9a14.4 14.4 0 0 1-5.68-5.68l1.9-1.9a1.8 1.8 0 0 0 .44-1.82 12.8 12.8 0 0 1-.64-4A1.8 1.8 0 0 0 7 1.7H3.8A1.8 1.8 0 0 0 2 3.5C2 13.7 10.3 22 20.5 22a1.8 1.8 0 0 0 1.8-1.8V17a1.8 1.8 0 0 0-1.8-1.8z" }),
  );
  const liveTime = doc.createElement("span");
  liveTime.className = "notify-live-time";
  const liveDots = doc.createElement("span");
  liveDots.className = "notify-live-dots";
  liveDots.setAttribute("aria-hidden", "true");
  liveDots.append(doc.createElement("i"), doc.createElement("i"), doc.createElement("i"));
  liveStatus.append(livePhone, liveTime, liveDots);
  copy.append(caption, label, subline, liveStatus);

  // 5. Compact iPhone Dynamic Island incoming-call action buttons (28px circles).
  const actions = doc.createElement("span");
  actions.className = "notify-actions";

  // Mute toggle: hidden until the pill morphs into an active live call.
  const muteButton = doc.createElement("button") as HTMLButtonElement;
  muteButton.type = "button";
  muteButton.className = "notify-action notify-action-mute";
  muteButton.dataset.action = "mute";
  muteButton.dataset.orbControl = "";
  muteButton.setAttribute("aria-label", "Mute");
  muteButton.setAttribute("aria-pressed", "false");
  muteButton.append(
    svgEl(
      doc,
      "svg",
      { viewBox: "0 0 24 24", width: "14", height: "14", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
      svgEl(doc, "g", { "data-icon": "mic" },
        svgEl(doc, "rect", { x: "9", y: "2", width: "6", height: "12", rx: "3" }),
        svgEl(doc, "path", { d: "M5 10v1a7 7 0 0 0 14 0v-1" }),
        svgEl(doc, "line", { x1: "12", y1: "18", x2: "12", y2: "22" }),
      ),
      svgEl(doc, "g", { "data-icon": "mic-off" },
        svgEl(doc, "line", { x1: "2", y1: "2", x2: "22", y2: "22" }),
        svgEl(doc, "path", { d: "M18.89 13.23A7.12 7.12 0 0 0 19 12v-1" }),
        svgEl(doc, "path", { d: "M5 10v1a7 7 0 0 0 .47 1.84" }),
        svgEl(doc, "path", { d: "M15 9.34V5a3 3 0 0 0-5.68-1.33" }),
        svgEl(doc, "path", { d: "M9 9v3a3 3 0 0 0 5.12 2.12" }),
        svgEl(doc, "line", { x1: "12", y1: "18", x2: "12", y2: "22" }),
      ),
    ),
  );

  const declineButton = doc.createElement("button") as HTMLButtonElement;
  declineButton.type = "button";
  declineButton.className = "notify-action notify-action-decline";
  declineButton.dataset.action = "decline";
  declineButton.dataset.orbControl = "";
  declineButton.setAttribute("aria-label", "Decline call");
  declineButton.append(
    svgEl(
      doc,
      "svg",
      { viewBox: "0 0 24 24", width: "14", height: "14", fill: "currentColor", "aria-hidden": "true" },
      svgEl(doc, "path", {
        d: "M20.5 15.2a12.8 12.8 0 0 1-4-.64 1.8 1.8 0 0 0-1.82.44l-1.9 1.9a14.4 14.4 0 0 1-5.68-5.68l1.9-1.9a1.8 1.8 0 0 0 .44-1.82 12.8 12.8 0 0 1-.64-4A1.8 1.8 0 0 0 7 1.7H3.8A1.8 1.8 0 0 0 2 3.5C2 13.7 10.3 22 20.5 22a1.8 1.8 0 0 0 1.8-1.8V17a1.8 1.8 0 0 0-1.8-1.8z",
        transform: "rotate(135 12 12)",
      }),
    ),
  );

  const acceptButton = doc.createElement("button") as HTMLButtonElement;
  acceptButton.type = "button";
  acceptButton.className = "notify-action notify-action-accept";
  acceptButton.dataset.action = "accept";
  acceptButton.dataset.orbControl = "";
  acceptButton.setAttribute("aria-label", "Accept call");
  acceptButton.append(
    svgEl(
      doc,
      "svg",
      { viewBox: "0 0 24 24", width: "14", height: "14", fill: "currentColor", "aria-hidden": "true" },
      svgEl(doc, "path", { d: "M20.5 15.2a12.8 12.8 0 0 1-4-.64 1.8 1.8 0 0 0-1.82.44l-1.9 1.9a14.4 14.4 0 0 1-5.68-5.68l1.9-1.9a1.8 1.8 0 0 0 .44-1.82 12.8 12.8 0 0 1-.64-4A1.8 1.8 0 0 0 7 1.7H3.8A1.8 1.8 0 0 0 2 3.5C2 13.7 10.3 22 20.5 22a1.8 1.8 0 0 0 1.8-1.8V17a1.8 1.8 0 0 0-1.8-1.8z" }),
    ),
  );
  const wave = doc.createElement("span");
  wave.className = "mika-wave";
  wave.setAttribute("aria-hidden", "true");
  const bars = Array.from({ length: 9 }, (_, i) => {
    const bar = doc.createElement("i");
    bar.style.animationDelay = "-" + ((i * 37) % 13) / 10 + "s";
    wave.append(bar);
    return bar;
  });
  muteButton.append(wave);
  actions.append(muteButton, declineButton, acceptButton);

  // Controls must never look like the start of an orb drag, even if a future host layout
  // nests this pill inside a draggable surface. Click handlers remain the single activation path.
  for (const control of [muteButton, declineButton, acceptButton]) {
    control.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
    });
  }

  // Genuine-gesture tracking for Accept: only browser-stamped input counts, and a pointer press
  // must land down-and-up inside the button within a human window. Anything else - a script
  // dispatch, or a clickjack that slid the button under the cursor mid-press - never arms it.
  const acceptGesture = createAcceptGestureTracker();
  const acceptRect = () =>
    typeof acceptButton.getBoundingClientRect === "function" ? acceptButton.getBoundingClientRect() : null;
  acceptButton.addEventListener("pointerdown", (event) => {
    if (!isGenuineEvent(event as unknown as { isTrusted?: boolean })) return;
    const pointer = event as unknown as { clientX?: number; clientY?: number };
    if (typeof pointer.clientX !== "number" || typeof pointer.clientY !== "number") return;
    acceptGesture.notePointerDown({ x: pointer.clientX, y: pointer.clientY }, Date.now());
  });
  acceptButton.addEventListener("pointerup", (event) => {
    if (!isGenuineEvent(event as unknown as { isTrusted?: boolean })) return;
    const pointer = event as unknown as { clientX?: number; clientY?: number };
    const rect = acceptRect();
    if (!rect || typeof pointer.clientX !== "number" || typeof pointer.clientY !== "number") return;
    acceptGesture.notePointerUp({ x: pointer.clientX, y: pointer.clientY }, rect, Date.now());
  });
  acceptButton.addEventListener("keydown", (event) => {
    if (!isGenuineEvent(event as unknown as { isTrusted?: boolean })) return;
    const key = (event as unknown as { key?: string }).key;
    if (key === "Enter" || key === " " || key === "Spacebar") acceptGesture.noteTrustedKeyDown(Date.now());
  });

  pill.append(visual, copy, actions);

  /** Non-null while the pill is morphed into live-call mode. */
  let liveCallId: string | null = null;
  let liveMicNeeded = false;

  declineButton.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    // Script-dispatched presses never steer a live call; only browser-stamped user input counts.
    if (!isGenuineEvent(event)) return;
    if (pill.dataset.phase === "ended") return;
    // In live-call mode the same solid red button ends an established call, while a rehydrated
    // incoming ring still uses it as Decline.
    if (liveCallId) {
      if (pill.dataset.phase === "incoming") callbacks?.onDeclineCall?.(liveCallId);
      else callbacks?.onEndCall?.();
      return;
    }
    callbacks?.onDeclineCall?.(latestPresentation?.callId ?? null);
  });
  acceptButton.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    // Accepting activates the microphone, so it is the strictest control on the orb: trusted
    // input is not enough on its own - the press must be a genuine pointer sequence or keyboard
    // activation tracked moments before this click, never a bare or synthetic one.
    if (!isGenuineEvent(event)) return;
    if (!acceptGesture.isArmed(Date.now())) return;
    acceptGesture.reset();
    if (liveCallId && pill.dataset.phase !== "incoming") return;
    callbacks?.onAcceptCall?.(liveCallId ?? latestPresentation?.callId ?? null);
  });
  muteButton.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!isGenuineEvent(event)) return;
    callbacks?.onMute?.();
  });
  pill.addEventListener("click", (event) => {
    if (!isGenuineEvent(event)) return;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (path.includes(actions) || path.includes(acceptButton) || path.includes(declineButton) || path.includes(muteButton)) {
      return;
    }
    // Live-call mode never navigates anywhere; the controls are the only interaction. The one
    // exception is the mic-needed state: an explicit tap opens the compact permission helper.
    if (liveCallId) {
      if (liveMicNeeded) {
        callbacks?.onOpenMicPermission?.({ type: ORB_OPEN_MIC_PERMISSION_MESSAGE, callId: liveCallId });
      }
      return;
    }
    if (latestPresentation) callbacks?.onOpen?.(latestPresentation);
  });
  pill.addEventListener("keydown", (event) => {
    if (liveCallId || event.target !== pill) return;
    const key = (event as KeyboardEvent).key;
    if ((key === "Enter" || key === " ") && latestPresentation) {
      event.preventDefault();
      callbacks?.onOpen?.(latestPresentation);
    }
  });

  function applyAvatarPreset(presetKey: OrbAvatarPresetKey): void {
    const preset = FAZER_ORB_AVATAR_PRESETS[presetKey] ?? FAZER_ORB_AVATAR_PRESETS["fazer-blue"];
    bgStop0.setAttribute("stop-color", preset.bg[0]);
    bgStop1.setAttribute("stop-color", preset.bg[1]);
    spStop0.setAttribute("stop-color", preset.sphere[0]);
    spStop1.setAttribute("stop-color", preset.sphere[1]);
    spStop2.setAttribute("stop-color", preset.sphere[2]);
    spStop3.setAttribute("stop-color", preset.sphere[3]);
    eyeLeft.setAttribute("fill", preset.eye);
    eyeRight.setAttribute("fill", preset.eye);
  }

  function render(presentation: OrbPillPresentation, rawSummary: string): void {
    if (liveCallId || presentation.callId !== latestPresentation?.callId) acceptGesture.reset();
    liveCallId = null;
    liveMicNeeded = false;
    delete pill.dataset.mode;
    delete pill.dataset.phase;
    latestPresentation = presentation;
    pill.dataset.layout = presentation.layout;
    pill.dataset.visual = presentation.visualKind;
    pill.setAttribute("aria-label", rawSummary || presentation.primaryText);

    applyAvatarPreset(presentation.avatarPreset);

    if ((presentation.visualKind === "usdc" || presentation.visualKind === "asset" || presentation.visualKind === "fazer") && presentation.chainBadge) {
      chainBadgeSvg.dataset.active = "";
      chainBadgeSvg.dataset.chain = presentation.chainBadge;
    } else {
      delete chainBadgeSvg.dataset.active;
      delete chainBadgeSvg.dataset.chain;
    }

    if (presentation.visualKind === "platform" && presentation.platformBadge) {
      platformSvg.dataset.platform = presentation.platformBadge;
    } else {
      delete platformSvg.dataset.platform;
    }

    if (presentation.visualKind === "asset" && presentation.assetSymbol) {
      const dataUri = orbTokenIconDataUri(presentation.assetSymbol);
      if (dataUri) {
        assetImgNode.setAttribute("href", dataUri);
        assetImgNode.dataset.active = "";
      } else {
        assetImgNode.removeAttribute("href");
        delete assetImgNode.dataset.active;
      }
    } else {
      assetImgNode.removeAttribute("href");
      delete assetImgNode.dataset.active;
    }

    if (presentation.layout === "call" && presentation.captionAbove && presentation.secondaryText) {
      caption.textContent = presentation.secondaryText;
      caption.dataset.visible = "";
      delete subline.dataset.visible;
      subline.textContent = "";
    } else if (presentation.layout === "stack" && presentation.secondaryText) {
      delete caption.dataset.visible;
      caption.textContent = "";
      subline.textContent = presentation.secondaryText;
      subline.dataset.visible = "";
    } else {
      delete caption.dataset.visible;
      caption.textContent = "";
      delete subline.dataset.visible;
      subline.textContent = "";
    }

    label.textContent = presentation.primaryText;
    if (presentation.layout === "call" && presentation.primaryText.length > 14) {
      label.dataset.marquee = "true";
      const approxShiftPx = Math.max(24, (presentation.primaryText.length - 12) * 8);
      label.style.setProperty("--fazer-marquee-shift", `-${approxShiftPx}px`);
    } else {
      delete label.dataset.marquee;
      label.style.removeProperty?.("--fazer-marquee-shift");
    }
  }

  function renderCall(state: CallIslandState, nowMs: number): void {
    const companion = "mika" in pill.dataset;
    if (companion && pill.dataset.phase !== state.phase && !doc.hidden &&
      !doc.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      copy.animate?.([{ opacity: 0.25 }, { opacity: 1 }], { duration: 120 });
    }
    if (liveCallId !== state.callId) acceptGesture.reset();
    liveCallId = state.callId;
    liveMicNeeded = state.micNeeded === true;
    latestPresentation = null;
    pill.dataset.mode = "live-call";
    pill.dataset.layout = "call";
    pill.dataset.visual = "avatar";
    pill.dataset.phase = state.phase;
    pill.dataset.callPeer = state.peerHandle || state.peerName || "";
    pill.dataset.callActions = state.phase === "incoming" ? "accept,decline" : state.phase === "active" || state.phase === "connecting" || state.phase === "encrypting" ? "mute,end" : "";
    if (state.phase === "active" && state.startedAtMs !== null) pill.dataset.connected = "";
    else delete pill.dataset.connected;

    applyAvatarPreset(resolveOrbAvatarPreset(state.peerAvatar, state.peerHandle || state.peerName));

    const who = (companion && state.peerName) || state.peerHandle || state.peerName || "Fazer user";
    if (label.textContent !== who) label.textContent = who;
    if (state.phase === "incoming" && who.length > 14) {
      label.dataset.marquee = "true";
      const approxShiftPx = Math.max(24, (who.length - 12) * 8);
      label.style.setProperty("--fazer-marquee-shift", `-${approxShiftPx}px`);
    } else {
      delete label.dataset.marquee;
      label.style.removeProperty?.("--fazer-marquee-shift");
    }
    if (companion) {
      muteButton.title = state.muted ? "Unmute" : "Mute";
      if (state.reconnecting) pill.dataset.retrying = "";
      else delete pill.dataset.retrying;
      if (state.audioLevel != null) {
        pill.dataset.level = "";
        if (!state.muted && !state.reconnecting && !doc.hidden) {
          bars.forEach((bar, i) => {
            const level = orbVoiceBarHeight(state.audioLevel, i % 3) / 10;
            bar.style.setProperty("--level", String(level * (1 - Math.abs(i-4) / 9)));
          });
        }
      } else delete pill.dataset.level;
    }
    const status = callIslandStatusText(state, nowMs);
    if (liveTime.textContent !== status) liveTime.textContent = status;
    if (state.phase === "active" && state.startedAtMs !== null) {
      if (liveTime.dataset.live !== "") liveTime.dataset.live = "";
    } else if ("live" in liveTime.dataset) {
      delete liveTime.dataset.live;
    }
    if (state.phase === "active" && state.startedAtMs !== null) {
      if (liveDots.dataset.amplitude !== "") liveDots.dataset.amplitude = "";
      Array.from(liveDots.children).forEach((bar, index) => {
        const nextTransform = `scaleY(${(orbVoiceBarHeight(state.audioLevel, index) / 10).toFixed(2)})`;
        const el = bar as HTMLElement;
        if (el.style.transform !== nextTransform) el.style.transform = nextTransform;
      });
    } else {
      if ("amplitude" in liveDots.dataset) delete liveDots.dataset.amplitude;
      Array.from(liveDots.children).forEach((bar) => {
        const el = bar as HTMLElement;
        if (el.style.transform !== "") el.style.transform = "";
      });
    }
    const nextAriaLabel =
      state.phase === "active" && state.startedAtMs !== null ? `Live voice call with ${who}, ${status}` : `${status} ${who}`;
    if (pill.getAttribute("aria-label") !== nextAriaLabel) {
      pill.setAttribute("aria-label", nextAriaLabel);
    }

    if (state.muted) {
      muteButton.dataset.muted = "";
      muteButton.setAttribute("aria-label", "Unmute");
      muteButton.setAttribute("aria-pressed", "true");
    } else {
      delete muteButton.dataset.muted;
      muteButton.setAttribute("aria-label", "Mute");
      muteButton.setAttribute("aria-pressed", "false");
    }
    declineButton.setAttribute("aria-label", state.phase === "incoming" ? "Decline call" : "End call");
  }

  function clearCall(): void {
    liveCallId = null;
    liveMicNeeded = false;
    delete pill.dataset.mode;
    delete pill.dataset.phase;
    delete pill.dataset.retrying;
    delete pill.dataset.level;
    delete pill.dataset.callPeer;
    delete pill.dataset.callActions;
    delete pill.dataset.connected;
    delete liveDots.dataset.amplitude;
    Array.from(liveDots.children).forEach((bar) => {
      (bar as HTMLElement).style.transform = "";
    });
    delete liveTime.dataset.live;
    liveTime.textContent = "";
    delete muteButton.dataset.muted;
    muteButton.setAttribute("aria-label", "Mute");
    muteButton.setAttribute("aria-pressed", "false");
    declineButton.setAttribute("aria-label", "Decline call");
  }

  return {
    pill,
    label,
    caption,
    subline,
    acceptButton,
    declineButton,
    muteButton,
    liveTime,
    render,
    renderCall,
    clearCall,
  };
}

export function resolveOrbNotificationRoute(item: {
  type?: string;
  category?: string;
  title?: string;
  body?: string;
  url?: string | null;
  route?: string | null;
}): string {
  if (typeof item.route === "string" && item.route.startsWith("/")) return item.route;
  if (typeof item.url === "string" && item.url.length > 0) {
    if (item.url.startsWith("/")) return item.url;
    try {
      const parsed = new URL(item.url);
      if (parsed.pathname && parsed.pathname !== "/notifications") {
        return `${parsed.pathname}${parsed.search}`;
      }
    } catch {
      // Ignore unparseable URL and derive from category.
    }
  }
  const cat = (item.category ?? "").toLowerCase();
  const titleLower = (item.title ?? "").toLowerCase();
  const bodyLower = (item.body ?? "").toLowerCase();
  if (cat === "call" || cat === "chat" || titleLower.includes("request") || bodyLower.includes("requested")) {
    return "/chat";
  }
  if (cat === "bridge" || titleLower.includes("bridge")) return "/bridge?tab=history";
  if (cat === "gateway" || titleLower.includes("gateway")) return "/gateway?tab=history";
  if (cat === "security" || item.type === "security" || titleLower.includes("sign-in")) {
    return "/profile?section=security";
  }
  return "/activity";
}

/** Formats any high-value Fazer event into crisp, compact ASCII copy for the floating orb pill. */
export function formatOrbEventSummary(item: {
  type?: string;
  category?: string;
  title: string;
  body: string;
  summary?: string | null;
  amount?: string | null;
  assetSymbol?: string | null;
  chain?: string | null;
  handle?: string | null;
  preview?: string | null;
}): string {
  const title = sanitizeAsciiLine(item.title);
  const body = sanitizeAsciiLine(item.body);
  const titleLower = title.toLowerCase();
  const bodyLower = body.toLowerCase();
  const cat = (item.category ?? "").toLowerCase();

  const assetSymbol = orbAssetSymbol({ title, body, assetSymbol: item.assetSymbol });
  const amountPattern = /([0-9][0-9,]*(?:\.[0-9]+)?)\s*([A-Z0-9]{1,12})\b/g;
  const amountMatches = [...body.matchAll(amountPattern)];
  const amountMatch = amountMatches.find((m) => m[2]!.toUpperCase() === assetSymbol) ?? (amountMatches.length === 1 ? amountMatches[0] : undefined);
  const amount = formatCompactUsdcAmount(item.amount ?? amountMatch?.[1] ?? null);
  const assetLabel = amount ? `${amount}${assetSymbol ? ` ${assetSymbol}` : ""}` : assetSymbol;
  const chainMatch = body.match(/\bon\s+([A-Za-z0-9 .-]+?)(?:\.|$)/i);
  const chain = formatShortChainName(item.chain ?? chainMatch?.[1] ?? null);
  const handleMatch = body.match(/(@[A-Za-z0-9_.-]+)/);
  const titleHandleMatch = title.match(/(@[A-Za-z0-9_.-]+)/);
  const who = normalizeHandle(item.handle ?? handleMatch?.[1] ?? titleHandleMatch?.[1] ?? (cat === "chat" || cat === "call" ? title : ""));

  if (cat === "call" || titleLower.includes("call")) {
    if (titleLower.includes("missed") || bodyLower.includes("missed")) {
      return who ? `Missed call from ${who}` : "Missed call";
    }
    return who ? `Incoming call from ${who}` : "Incoming call";
  }

  if (cat === "chat" || titleLower.includes("message") || bodyLower === "sent you a message") {
    const sender = who || "someone";
    const rawPreview = sanitizeAsciiLine(item.preview ?? (bodyLower !== "sent you a message" && !bodyLower.startsWith("message from ") ? body : ""));
    if (rawPreview) {
      return `Message from ${sender}: ${truncatePreview(rawPreview, 28)}`;
    }
    return `Message from ${sender}`;
  }

  if (titleLower.includes("request") || bodyLower.includes("requested")) {
    if (who && assetLabel) return `${who} requested ${assetLabel}`;
    if (assetLabel) return `Payment request: ${assetLabel}`;
    return who ? `${who} requested ${assetSymbol || "a payment"}` : "Payment request";
  }

  if (titleLower === "payment sent" || titleLower.startsWith("payment sent")) {
    if (assetLabel && who) return `${assetLabel} Sent To ${who}`;
    if (assetLabel) return `Sent ${assetLabel}`;
    if (who) return `Sent payment to ${who}`;
    return "Payment sent";
  }

  if (titleLower.includes("claimed") || bodyLower.includes(" claimed ")) {
    if (who && assetLabel) return `${who} claimed your ${assetLabel}`;
    if (assetLabel) return `Claimed ${assetLabel}`;
    return who ? `${who} claimed your ${assetSymbol || "payment"}` : "Payment claimed";
  }

  if (titleLower.includes("refund") || bodyLower.includes("refunded")) {
    return assetLabel ? `Refunded ${assetLabel}` : `Refunded ${assetSymbol || "payment"}`;
  }

  if (cat === "bridge" || titleLower.includes("bridge") || titleLower.includes("gateway")) {
    if (titleLower.includes("failed") || titleLower.includes("needs your action") || bodyLower.includes("failed") || bodyLower.includes("couldn't finish")) {
      return "Bridge failed - funds safe";
    }
    if (assetLabel && chain) return `${assetLabel} arrived on ${chain}`;
    if (assetLabel) return `${assetLabel} arrived`;
    return chain ? `${assetSymbol || "Funds"} arrived on ${chain}` : "Bridge completed";
  }

  if (titleLower.includes("failed") || bodyLower.includes("transfer failed")) {
    return "Transfer failed - funds safe";
  }

  if (cat === "security" || item.type === "security" || titleLower.includes("sign-in") || bodyLower.includes("signed in")) {
    const deviceMatch = body.match(/\bon\s+([^.]+?)(?:\.|$)/i) ?? title.match(/\bon\s+([^.]+?)(?:\.|$)/i);
    const device = deviceMatch?.[1]?.trim();
    if (titleLower.includes("sign-in") || bodyLower.includes("signed in")) {
      return device ? `New sign-in on ${device}` : "New sign-in detected";
    }
    return truncatePreview(title || body || "Security alert", 44);
  }

  if (titleLower === "usdc received" || titleLower.includes("received") || bodyLower.startsWith("received ")) {
    if (assetLabel && chain) return `${assetLabel} received on ${chain}`;
    if (assetLabel && who) return `${assetLabel} received from ${who}`;
    if (assetLabel) return `${assetLabel} received`;
  }

  const combined = body && body.toLowerCase() !== titleLower ? `${title} - ${body}` : title;
  return truncatePreview(combined || "New Fazer activity", 48);
}

/** Ensures clean single-line text with ASCII hyphens only and zero emojis. */
export function formatOrbSummary(
  item: Pick<OrbNotificationItem, "summary" | "title" | "body"> &
    Partial<Pick<OrbNotificationItem, "type" | "category" | "amount" | "assetSymbol" | "chain" | "handle" | "preview">>,
): string {
  if (item.amount || item.chain || item.handle || item.preview || !item.summary) {
    return formatOrbEventSummary(item);
  }
  const cleaned = sanitizeAsciiLine(item.summary);
  return cleaned || formatOrbEventSummary(item);
}

/**
 * Returns true if the active tab can host the floating Fazer orb.
 * Without the broad `"tabs"` permission in manifest.json, Chrome omits `tab.url` (`undefined`)
 * for third-party sites (X, GitHub, Google) and only populates `tab.url` for permitted origins
 * like `WEB_ORIGIN`. Therefore, a missing `tab.url` MUST be allowed so third-party tabs still
 * receive live orb notifications; only known non-http(s) pages and `WEB_ORIGIN` are excluded.
 */
export function isMountableOrbTab(
  tab: { id?: number; url?: string },
  webOrigin: string,
): tab is { id: number; url?: string } {
  if (typeof tab.id !== "number" || tab.id < 0) return false;
  if (typeof tab.url !== "string") return true;
  if (!/^https?:\/\//.test(tab.url)) return false;
  try {
    return new URL(tab.url).origin !== new URL(webOrigin).origin;
  } catch {
    return false;
  }
}

export function isTestOrbNotifyTrigger(value: unknown): value is { type: string; summary?: string } {
  if (typeof value !== "object" || value === null) return false;
  const input = value as Record<string, unknown>;
  const validType = input.type === ORB_TEST_NOTIFY_MESSAGE || input.type === ORB_DEBUG_TEST_MESSAGE;
  if (!validType) return false;
  return input.summary === undefined || typeof input.summary === "string";
}

export function createSyntheticOrbNotificationItem(
  summary?: string,
  webOrigin = "https://fazer.pro",
  nowMs = Date.now(),
): OrbNotificationItem {
  const clean =
    typeof summary === "string" && summary.trim().length > 0
      ? summary.trim().slice(0, 64)
      : "Received 10.00 USDC on Arc Testnet";
  const formatted = formatOrbSummary({ title: "USDC Received", body: clean, summary: clean });
  return {
    id: `test-${nowMs}`,
    type: "payment",
    category: "payment",
    title: "USDC Received",
    body: formatted,
    summary: formatted,
    createdAt: new Date(nowMs).toISOString(),
    url: `${webOrigin}/notifications`,
  };
}

export interface OrbTabQueryInfo {
  active?: boolean;
  lastFocusedWindow?: boolean;
  currentWindow?: boolean;
  windowType?: "normal" | "popup" | "panel" | "app" | "devtools";
}

export interface OrbQueryTab {
  id?: number;
  url?: string;
}

/**
 * Resolves candidate active browser tabs restricted to `windowType: "normal"` so open
 * extension popups (such as MetaMask) never intercept notification delivery.
 */
export async function findActiveOrbTabIds(
  queryTabs: (query: OrbTabQueryInfo) => Promise<OrbQueryTab[]>,
  webOrigin: string,
): Promise<number[]> {
  const queries: OrbTabQueryInfo[] = [
    { active: true, lastFocusedWindow: true, windowType: "normal" },
    { active: true, currentWindow: true, windowType: "normal" },
    { active: true, windowType: "normal" },
  ];
  const seen = new Set<number>();
  const tabIds: number[] = [];
  for (const query of queries) {
    const tabs = await queryTabs(query).catch(() => []);
    for (const tab of tabs) {
      if (isMountableOrbTab(tab, webOrigin) && !seen.has(tab.id)) {
        seen.add(tab.id);
        tabIds.push(tab.id);
      }
    }
  }
  return tabIds;
}

export interface OrbNotifyDebugState {
  lastAttemptAt: number;
  lastStatus: number | null;
  lastReason: string | null;
  lastError: string | null;
  lastDelivered: number;
  cursor: string | null;
  activeTabId: number | null;
  webOrigin: string;
}

export interface BackgroundWatcherDeps {
  webOrigin: string;
  isSignedIn?: () => Promise<boolean> | boolean;
  getIdleState: () => Promise<IdleState>;
  getState: () => Promise<OrbNotifyStorageState>;
  setState: (next: OrbNotifyStorageState) => Promise<void>;
  setDebugState?: (debug: OrbNotifyDebugState) => Promise<void> | void;
  onLog?: (event: string, data?: Record<string, unknown>) => void;
  fetchFn?: typeof fetch;
  getActiveTabId: () => Promise<number | null>;
  sendToTab: (tabId: number, message: OrbNotifyMessage) => Promise<boolean | void>;
  onCallEnded?: (callId: string, reason: "ringing-ended" | "terminal") => Promise<void> | void;
  /** The persistent terminal-call blocklist: incoming-call rows for these ids never alert. */
  isCallEnded?: (callId: string) => boolean;
  /**
   * The active network mode ("mainnet" | "testnet"), when the worker knows it. It is sent on
   * every poll as the `networkMode` param and `x-fazer-network-mode` header so the server only
   * ever returns that mode's rows, and a mode switch drops the other mode's cursor/etag so the
   * two ledgers can never collide.
   */
  getNetworkMode?: () => "mainnet" | "testnet";
  now?: () => number;
}

export interface PollOptions {
  throttled?: boolean;
  force?: boolean;
}

export interface PollOutcome {
  polled: boolean;
  delivered: number;
  reason?:
  | "signed_out"
  | "auth_backoff"
  | "throttled"
  | "inactive"
  | "not_modified"
  | "unauthorized"
  | "error"
  | "cursor_reset"
  | "in_flight";
  status?: number;
}

/**
 * Single centralized notification watcher for background service worker use:
 * never runs per-tab, respects active browser state, uses URL `?etag=` and cursor
 * delta queries (no CORS-preflight custom headers), backs off gracefully on `401`,
 * deduplicates globally via persisted seen IDs, and forwards unseen items only to the
 * currently active tab.
 */
function notificationSeenKey(item: Pick<OrbNotificationItem, "id" | "createdAt">): string {
  // The durable ledger is keyed by notification occurrence, not just row id. Chat burst rows are
  // coalesced in place and refresh createdAt for a genuinely new message; that new occurrence must
  // still alert, while the exact same row replaying after reload must not.
  return `${item.id}:${item.createdAt}`;
}

/** True only when a row is fresh enough to produce a live orb alert right now. */
export function isOrbNotificationLiveFresh(item: OrbNotificationItem, nowMs = Date.now()): boolean {
  const createdAtMs = Date.parse(item.createdAt);
  if (!Number.isFinite(createdAtMs)) return false;
  const ageMs = nowMs - createdAtMs;
  const freshnessMs = isIncomingCallNotification(item) ? ORB_INCOMING_CALL_LIVE_FRESH_MS : ORB_NOTIFICATION_LIVE_FRESH_MS;
  return ageMs <= freshnessMs;
}

function incomingNotificationCallId(item: OrbNotificationItem): string | null {
  if (typeof item.callId === "string" && item.callId.length > 0) return item.callId;
  if (item.id.startsWith("incoming-call:")) return item.id.slice("incoming-call:".length);
  return null;
}

function mergeSeenIds(existing: readonly string[], additions: readonly string[]): string[] {
  const merged: string[] = [];
  const present = new Set<string>();
  for (const id of existing) {
    if (!id || present.has(id)) continue;
    present.add(id);
    merged.push(id);
  }
  for (const id of additions) {
    if (!id || present.has(id)) continue;
    present.add(id);
    merged.push(id);
  }
  return merged.slice(-MAX_SEEN_IDS);
}

/** Serialize storage updates within one worker. A poll may have started before a push. */
export function createOrbStateWriter(
  read: () => Promise<OrbNotifyStorageState>,
  save: (state: OrbNotifyStorageState) => Promise<void>,
) {
  let tail = Promise.resolve();
  function enqueue(update: (current: OrbNotifyStorageState) => OrbNotifyStorageState | null) {
    const result = tail.then(async () => {
      const next = update(await read());
      if (next) await save(next);
    });
    // Keep the queue usable after a failed write while reporting it to the caller.
    tail = result.catch(() => {});
    return result;
  }
  return {
    recordSeen(item: Pick<OrbNotificationItem, "id" | "createdAt">) {
      if (!item.id || !item.createdAt) return Promise.resolve();
      const key = notificationSeenKey(item);
      return enqueue((current) => current.seenIds.includes(key)
        ? null
        : { ...current, seenIds: mergeSeenIds(current.seenIds, [key]) });
    },
    setState(next: OrbNotifyStorageState) {
      return enqueue((current) => ({
        ...next,
        seenIds: mergeSeenIds(current.seenIds, next.seenIds),
      }));
    },
  };
}

export function createBackgroundNotificationWatcher(deps: BackgroundWatcherDeps) {
  const now = deps.now ?? (() => Date.now());
  const doFetch: typeof fetch = deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  let inFlight: Promise<PollOutcome> | null = null;
  let queuedForcePromise: Promise<PollOutcome> | null = null;
  let lastAttemptAt = 0;
  let inMemoryBackoffUntil = 0;
  let pendingUnseen: OrbNotificationItem[] = [];
  let lastActiveCallId: string | null = null;
  let lastLiveCallId: string | null = null;
  let callCursorsHydrated = false;
  /** The network mode the last poll ran against; a flip drops stale cursor/etag of the other mode. */
  let lastPolledMode: "mainnet" | "testnet" | null = null;

  async function recordDebug(debug: OrbNotifyDebugState, event: string): Promise<void> {
    deps.onLog?.(event, { ...debug });
    if (!deps.setDebugState) return;
    try {
      await deps.setDebugState(debug);
    } catch {
      // Ignore storage write errors during diagnostics.
    }
  }

  async function runPoll(opts?: PollOptions): Promise<PollOutcome> {
    const currentNow = now();
    if (opts?.force) {
      inMemoryBackoffUntil = 0;
    }
    if (deps.isSignedIn && !(await deps.isSignedIn())) {
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: null,
          lastReason: "signed_out",
          lastError: null,
          lastDelivered: 0,
          cursor: null,
          activeTabId: null,
          webOrigin: deps.webOrigin,
        },
        "poll_skipped",
      );
      return { polled: false, delivered: 0, reason: "signed_out" };
    }

    const idleState = await deps.getIdleState().catch(() => "active" as IdleState);
    if (idleState === "locked") {
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: null,
          lastReason: "inactive",
          lastError: null,
          lastDelivered: 0,
          cursor: null,
          activeTabId: null,
          webOrigin: deps.webOrigin,
        },
        "poll_skipped",
      );
      return { polled: false, delivered: 0, reason: "inactive" };
    }

    const state = await deps.getState();
    if (!callCursorsHydrated) {
      lastActiveCallId = state.activeCallId ?? null;
      lastLiveCallId = state.liveCallId ?? lastActiveCallId;
      callCursorsHydrated = true;
    }
    if (inMemoryBackoffUntil > currentNow) {
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: null,
          lastReason: "auth_backoff",
          lastError: null,
          lastDelivered: 0,
          cursor: state.cursor,
          activeTabId: null,
          webOrigin: deps.webOrigin,
        },
        "poll_skipped",
      );
      return { polled: false, delivered: 0, reason: "auth_backoff" };
    }

    const recentPollAt = Math.max(lastAttemptAt, state.lastPollAt);
    if (!opts?.force && opts?.throttled && recentPollAt > 0 && currentNow - recentPollAt < ORB_FOCUS_THROTTLE_MS) {
      return { polled: false, delivered: 0, reason: "throttled" };
    }
    lastAttemptAt = currentNow;

    const requestMode = deps.getNetworkMode?.() ?? null;
    // A mode switch makes the stored cursor and etag belong to the other network's ledger: drop
    // them so the first poll of the new mode reseeds a fresh baseline instead of 400ing forever.
    const modeSwitched = requestMode !== null && lastPolledMode !== null && requestMode !== lastPolledMode;
    if (modeSwitched) {
      state.cursor = null;
      state.etag = null;
      await deps.setState(state);
    }
    if (requestMode !== null) lastPolledMode = requestMode;

    const url = new URL("/api/notifications/latest", deps.webOrigin);
    if (requestMode !== null) {
      url.searchParams.set("networkMode", requestMode);
    }
    const cleanCursor = state.cursor?.trim();
    if (cleanCursor) {
      url.searchParams.set("since", cleanCursor);
    }
    const cleanEtag = state.etag?.trim();
    if (cleanEtag && !opts?.force) {
      url.searchParams.set("etag", cleanEtag);
    }

    let response: Response;
    try {
      response = await doFetch.call(globalThis, url.toString(), {
        method: "GET",
        credentials: "include",
        redirect: "error",
        cache: "no-store",
        ...(requestMode !== null ? { headers: { "x-fazer-network-mode": requestMode } } : {}),
      });
    } catch (error) {
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: null,
          lastReason: "error",
          lastError: error instanceof Error ? error.message : "network_error",
          lastDelivered: 0,
          cursor: state.cursor,
          activeTabId: null,
          webOrigin: deps.webOrigin,
        },
        "poll_error",
      );
      return { polled: true, delivered: 0, reason: "error" };
    }

    if (response.status === 304) {
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: 304,
          lastReason: "not_modified",
          lastError: null,
          lastDelivered: 0,
          cursor: state.cursor,
          activeTabId: null,
          webOrigin: deps.webOrigin,
        },
        "poll_304",
      );
      return { polled: true, delivered: 0, reason: "not_modified", status: 304 };
    }

    if (response.status === 401 || response.status === 403 || response.status === 423) {
      console.warn("[fazer] notification poll unauthorized", response.status);
      inMemoryBackoffUntil = currentNow + ORB_AUTH_BACKOFF_MS;
      await deps.setState({
        ...state,
        etag: null,
        authBackoffUntil: 0,
        lastPollAt: currentNow,
      });
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: response.status,
          lastReason: "unauthorized",
          lastError: `HTTP ${response.status}`,
          lastDelivered: 0,
          cursor: state.cursor,
          activeTabId: null,
          webOrigin: deps.webOrigin,
        },
        "poll_unauthorized",
      );
      return { polled: true, delivered: 0, reason: "unauthorized", status: response.status };
    }

    if (response.status === 400) {
      // A cursor the server calls invalid can never become valid again (legacy format, corrupted
      // storage, cross-deployment mismatch), so keeping it loops 400s forever. Drop it and the
      // etag: the next poll reseeds a fresh baseline instead of erroring on every cycle.
      await deps.setState({
        ...state,
        cursor: null,
        etag: null,
        lastPollAt: currentNow,
      });
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: response.status,
          lastReason: "cursor_reset",
          lastError: `HTTP ${response.status}`,
          lastDelivered: 0,
          cursor: null,
          activeTabId: null,
          webOrigin: deps.webOrigin,
        },
        "poll_cursor_reset",
      );
      return { polled: true, delivered: 0, reason: "cursor_reset", status: response.status };
    }

    if (!response.ok) {
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: response.status,
          lastReason: "error",
          lastError: `HTTP ${response.status}`,
          lastDelivered: 0,
          cursor: state.cursor,
          activeTabId: null,
          webOrigin: deps.webOrigin,
        },
        "poll_error",
      );
      return { polled: true, delivered: 0, reason: "error", status: response.status };
    }

    let body: { items?: unknown; cursor?: unknown; activeCallId?: unknown; liveCallId?: unknown } | null = null;
    try {
      body = (await response.json()) as { items?: unknown; cursor?: unknown; activeCallId?: unknown; liveCallId?: unknown };
    } catch (error) {
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: response.status,
          lastReason: "error",
          lastError: error instanceof Error ? error.message : "invalid_json",
          lastDelivered: 0,
          cursor: state.cursor,
          activeTabId: null,
          webOrigin: deps.webOrigin,
        },
        "poll_error",
      );
      return { polled: true, delivered: 0, reason: "error", status: response.status };
    }

    const activeCallId =
      typeof body?.activeCallId === "string" && body.activeCallId.length > 0 ? body.activeCallId : null;
    const liveCallId =
      typeof body?.liveCallId === "string" && body.liveCallId.length > 0 ? body.liveCallId : activeCallId;
    const endedCalls = new Map<string, "ringing-ended" | "terminal">();
    if (lastActiveCallId && activeCallId !== lastActiveCallId) endedCalls.set(lastActiveCallId, "ringing-ended");
    if (lastLiveCallId && liveCallId !== lastLiveCallId) endedCalls.set(lastLiveCallId, "terminal");
    for (const [endedCallId, reason] of endedCalls) {
      await Promise.resolve(deps.onCallEnded?.(endedCallId, reason)).catch(() => {});
    }
    lastActiveCallId = activeCallId;
    lastLiveCallId = liveCallId;

    const rawItems = Array.isArray(body?.items)
      ? body.items.filter(isOrbNotificationItem).filter(shouldDisplayOrbNotification)
      : [];
    const seen = new Set(state.seenIds);
    const queuedKeys = new Set<string>();
    const candidateItems: OrbNotificationItem[] = [];
    const silentlySeenItems: OrbNotificationItem[] = [];
    // Legacy installs did not persist the explicit flag. A cursor or successful poll timestamp
    // already proves their baseline existed; a brand-new explicit false remains a silent baseline.
    const alreadyHydrated =
      state.baselineHydrated === true ||
      (state.baselineHydrated === undefined && (state.cursor !== null || state.lastPollAt > 0));
    const baselineHydration = !alreadyHydrated;
    // A row reissued with the same id (chat bursts coalesce this way) supersedes any older
    // undelivered snapshot of that row. Exact replays still collapse through the occurrence key.
    const rawIds = new Set(rawItems.map((item) => item.id));
    const carriedPending = pendingUnseen.filter((item) => {
      if (rawIds.has(item.id)) return false;
      // An undelivered ring is live only while the server still says that exact call is ringing.
      // Otherwise a cancelled call would appear later when a sheet closes or an orb tab returns.
      if (isIncomingCallNotification(item)) {
        const pendingCallId = incomingNotificationCallId(item);
        if (pendingCallId && pendingCallId !== activeCallId) return false;
        if (pendingCallId && deps.isCallEnded?.(pendingCallId)) return false;
      }
      return true;
    });
    for (const item of [...carriedPending, ...rawItems]) {
      if (!shouldDisplayOrbNotification(item)) continue;
      // A row for a call the persistent blocklist already marks terminal must never alert,
      // however fresh it looks - it is the residue of a dead ring, not a live one.
      if (isIncomingCallNotification(item)) {
        const itemCallId = incomingNotificationCallId(item);
        if (itemCallId && deps.isCallEnded?.(itemCallId)) {
          silentlySeenItems.push(item);
          continue;
        }
      }
      const key = notificationSeenKey(item);
      // Bare ids are honored as a legacy ledger format; current entries are occurrence keys.
      if (seen.has(key) || seen.has(item.id) || queuedKeys.has(key)) continue;
      queuedKeys.add(key);
      // First successful hydration is a baseline, never a replay of old rows as live alerts.
      // Later deltas still stay silent when they are already outside the freshness window.
      if (baselineHydration || !isOrbNotificationLiveFresh(item, currentNow)) {
        silentlySeenItems.push(item);
        continue;
      }
      candidateItems.push(item);
    }
    const silentlySeenIds = silentlySeenItems.map(notificationSeenKey);

    const nextCursor =
      typeof body?.cursor === "string" || body?.cursor === null ? body.cursor : state.cursor;
    const nextEtag = response.headers.get("etag") ?? state.etag;
    inMemoryBackoffUntil = 0;

    if (candidateItems.length === 0) {
      pendingUnseen = [];
      await deps.setState({
        cursor: nextCursor,
        etag: nextEtag,
        seenIds: mergeSeenIds(state.seenIds, silentlySeenIds),
        lastPollAt: currentNow,
        authBackoffUntil: 0,
        baselineHydrated: true,
        activeCallId,
        liveCallId,
      });
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: 200,
          lastReason: "ok",
          lastError: null,
          lastDelivered: 0,
          cursor: nextCursor,
          activeTabId: null,
          webOrigin: deps.webOrigin,
        },
        "poll_ok",
      );
      return { polled: true, delivered: 0, status: 200 };
    }

    const activeTabId = await deps.getActiveTabId().catch(() => null);
    let acknowledged = false;
    if (activeTabId !== null) {
      const ack = await deps
        .sendToTab(activeTabId, { type: ORB_NOTIFY_MESSAGE, items: candidateItems })
        .catch(() => false);
      acknowledged = ack !== false;
    }

    if (acknowledged) {
      pendingUnseen = [];
      const nextSeenIds = mergeSeenIds(state.seenIds, [...silentlySeenIds, ...candidateItems.map(notificationSeenKey)]);
      await deps.setState({
        cursor: nextCursor,
        etag: nextEtag,
        seenIds: nextSeenIds,
        lastPollAt: currentNow,
        authBackoffUntil: 0,
        baselineHydrated: true,
        activeCallId,
        liveCallId,
      });
      await recordDebug(
        {
          lastAttemptAt: currentNow,
          lastStatus: 200,
          lastReason: "delivered",
          lastError: null,
          lastDelivered: candidateItems.length,
          cursor: nextCursor,
          activeTabId,
          webOrigin: deps.webOrigin,
        },
        "poll_delivered",
      );
      return { polled: true, delivered: candidateItems.length, status: 200 };
    }

    // Do not burn cursor/etag or fresh unseen ids until an orb tab explicitly confirms pill
    // display. Rows that were already silent (baseline or stale) are safe to ledger now.
    pendingUnseen = candidateItems.slice(-MAX_SEEN_IDS);
    await deps.setState({
      ...state,
      seenIds: mergeSeenIds(state.seenIds, silentlySeenIds),
      lastPollAt: currentNow,
      baselineHydrated: true,
      activeCallId,
      liveCallId,
    });
    await recordDebug(
      {
        lastAttemptAt: currentNow,
        lastStatus: 200,
        lastReason: "delivery_pending",
        lastError: null,
        lastDelivered: 0,
        cursor: state.cursor,
        activeTabId,
        webOrigin: deps.webOrigin,
      },
      "poll_delivery_pending",
    );
    return { polled: true, delivered: 0, status: 200 };
  }

  async function executePoll(opts?: PollOptions): Promise<PollOutcome> {
    try {
      return await runPoll(opts);
    } finally {
      inFlight = null;
    }
  }

  function poll(opts?: PollOptions): Promise<PollOutcome> {
    if (inFlight) {
      if (opts?.force) {
        if (!queuedForcePromise) {
          queuedForcePromise = inFlight.then(() => {
            queuedForcePromise = null;
            return poll({ force: true });
          });
        }
        return queuedForcePromise;
      }
      return inFlight;
    }
    inFlight = executePoll(opts);
    return inFlight;
  }

  return {
    poll,
    async resetBackoff(): Promise<void> {
      lastAttemptAt = 0;
      inMemoryBackoffUntil = 0;
      const state = await deps.getState();
      if (state.authBackoffUntil > 0) {
        await deps.setState({ ...state, authBackoffUntil: 0 });
      }
    },
  };
}

export interface OrbPillControllerDeps {
  autoCloseMs?: number;
  callRingMs?: number;
  gapMs?: number;
  isPanelOpen: () => boolean;
  onShow: (summary: string, item: OrbNotificationItem) => void;
  onHide: () => void;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timer: ReturnType<typeof setTimeout> | undefined) => void;
  now?: () => number;
}

/**
 * Manages the orb's live slide-out notification pill queue, 5s auto-close timer
 * (up to the remaining 45s server ring window for incoming calls), hover pause,
 * clean dismissal, and back-to-back pacing.
 */
export function createOrbPillController(deps: OrbPillControllerDeps) {
  const autoCloseMs = deps.autoCloseMs ?? ORB_PILL_AUTO_CLOSE_MS;
  const callRingMs = deps.callRingMs ?? ORB_CALL_RING_MS;
  const gapMs = deps.gapMs ?? ORB_PILL_GAP_MS;
  const setTimer = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimeoutFn ?? ((t) => {
    if (t !== undefined) clearTimeout(t);
  });
  const now = deps.now ?? (() => Date.now());

  const queue: OrbNotificationItem[] = [];
  let current: OrbNotificationItem | null = null;
  let hovered = false;
  let paused = false;
  let startedAt = 0;
  let remainingMs = autoCloseMs;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let nextTimer: ReturnType<typeof setTimeout> | undefined;

  /** Incoming calls share the server's absolute 45s accept window instead of restarting it locally. */
  function liveDurationMs(item: OrbNotificationItem): number {
    if (!isIncomingCallNotification(item)) return autoCloseMs;
    const createdAtMs = Date.parse(item.createdAt);
    if (!Number.isFinite(createdAtMs)) return callRingMs;
    return Math.max(0, Math.min(callRingMs, callRingMs - (now() - createdAtMs)));
  }

  function scheduleHide(ms: number): void {
    clearTimer(hideTimer);
    startedAt = now();
    hideTimer = setTimer(() => {
      hideTimer = undefined;
      finishCurrent();
    }, ms);
  }

  function finishCurrent(): void {
    clearTimer(hideTimer);
    hideTimer = undefined;
    if (!current) return;
    current = null;
    notifyHidden();
    if (queue.length > 0 && !deps.isPanelOpen() && !paused) {
      clearTimer(nextTimer);
      nextTimer = setTimer(() => {
        nextTimer = undefined;
        showNext();
      }, gapMs);
    }
  }

  function showNext(): void {
    clearTimer(hideTimer);
    hideTimer = undefined;
    clearTimer(nextTimer);
    nextTimer = undefined;
    if (paused) return;
    if (deps.isPanelOpen()) {
      queue.length = 0;
      return;
    }
    const next = queue.shift();
    if (!next) return;
    current = next;
    remainingMs = liveDurationMs(next);
    deps.onShow(formatOrbSummary(next), next);
    if (!hovered) {
      scheduleHide(remainingMs);
    } else {
      startedAt = now();
    }
  }

  function clearAllTimers(): void {
    clearTimer(hideTimer);
    hideTimer = undefined;
    clearTimer(nextTimer);
    nextTimer = undefined;
  }

  /** While paused the live-call pill owns the portal, so hides must not clobber it. */
  function notifyHidden(): void {
    if (!paused) deps.onHide();
  }

  return {
    enqueue(items: OrbNotificationItem[]): void {
      if (deps.isPanelOpen()) return;
      for (const item of items) {
        if (!shouldDisplayOrbNotification(item)) continue;
        if (current?.id === item.id || queue.some((queued) => queued.id === item.id)) continue;
        queue.push(item);
      }
      if (!current && nextTimer === undefined && !paused) {
        showNext();
      }
    },

    /**
     * Pauses transient notifications while a live call pill owns the orb portal: queued items
     * wait, timers freeze, and hides no longer touch the DOM. Unpausing re-shows whatever was
     * current (fresh timer) or moves on to the next queued item.
     */
    setPaused(nextPaused: boolean): void {
      if (paused === nextPaused) return;
      paused = nextPaused;
      clearAllTimers();
      if (paused) return;
      if (current) {
        remainingMs = liveDurationMs(current);
        deps.onShow(formatOrbSummary(current), current);
        if (!hovered) scheduleHide(remainingMs);
      } else if (queue.length > 0 && !deps.isPanelOpen()) {
        showNext();
      }
    },

    isPaused(): boolean {
      return paused;
    },

    getCurrentItem(): OrbNotificationItem | null {
      return current;
    },

    setHovered(nextHovered: boolean): void {
      if (hovered === nextHovered) return;
      hovered = nextHovered;
      if (!current) return;
      if (hovered) {
        const elapsed = Math.max(0, now() - startedAt);
        remainingMs = Math.max(0, remainingMs - elapsed);
        clearTimer(hideTimer);
        hideTimer = undefined;
      } else {
        const delay = remainingMs <= 0 ? 150 : remainingMs;
        scheduleHide(delay);
      }
    },

    dismiss(): void {
      clearAllTimers();
      if (!current) return;
      current = null;
      notifyHidden();
    },

    dismissCall(callId?: string | null): void {
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        const queued = queue[i]!;
        if (
          isIncomingCallNotification(queued) &&
          (!callId || queued.callId === callId || queued.id === `incoming-call:${callId}`)
        ) {
          queue.splice(i, 1);
        }
      }
      if (
        current &&
        isIncomingCallNotification(current) &&
        (!callId || current.callId === callId || current.id === `incoming-call:${callId}`)
      ) {
        clearAllTimers();
        current = null;
        notifyHidden();
        if (queue.length > 0 && !deps.isPanelOpen() && !paused) {
          nextTimer = setTimer(() => {
            nextTimer = undefined;
            showNext();
          }, gapMs);
        }
      }
    },

    onPanelOpen(): void {
      queue.length = 0;
      clearAllTimers();
      if (!current) return;
      current = null;
      notifyHidden();
    },

    teardown(): void {
      queue.length = 0;
      hovered = false;
      clearAllTimers();
      if (current) {
        current = null;
        notifyHidden();
      }
    },

    isShowing(): boolean {
      return current !== null;
    },
  };
}

export interface OrbToastStackView {
  /** Toast items currently rendered, stack order (the row beside the orb first). */
  visible: OrbNotificationItem[];
  /** Items queued beyond the visible slots while collapsed. */
  hiddenCount: number;
  /** Whether the overflow pill expanded the stack past its visible limit. */
  expanded: boolean;
}

export interface OrbToastStackControllerDeps {
  isPanelOpen: () => boolean;
  onRender: (view: OrbToastStackView) => void;
  maxVisible?: number;
  autoDismissMs?: number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timer: ReturnType<typeof setTimeout> | undefined) => void;
  now?: () => number;
}

interface OrbToastEntry {
  item: OrbNotificationItem;
  remainingMs: number;
  startedAt: number;
  hovered: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Manages the notification toast stack beside the orb: up to `maxVisible` toasts at once,
 * each with a strict auto-dismiss timer that pauses while its own row is hovered, a FIFO
 * queue that promotes into freed slots, and a `+N more` overflow count that expands on click.
 * Toast timers only run while a row is actually visible, so queued items never expire unseen.
 */
export function createOrbToastStackController(deps: OrbToastStackControllerDeps) {
  const maxVisible = deps.maxVisible ?? ORB_TOAST_MAX_VISIBLE;
  const autoDismissMs = deps.autoDismissMs ?? ORB_TOAST_AUTO_DISMISS_MS;
  const setTimer = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimeoutFn ?? ((t) => {
    if (t !== undefined) clearTimeout(t);
  });
  const now = deps.now ?? (() => Date.now());

  const entries: OrbToastEntry[] = [];
  let expanded = false;

  const visibleLimit = (): number => (expanded ? entries.length : Math.min(entries.length, maxVisible));

  function emit(): void {
    const limit = visibleLimit();
    deps.onRender({
      visible: entries.slice(0, limit).map((entry) => entry.item),
      hiddenCount: expanded ? 0 : Math.max(0, entries.length - maxVisible),
      expanded,
    });
  }

  function disarm(entry: OrbToastEntry): void {
    clearTimer(entry.timer);
    entry.timer = undefined;
  }

  function expire(entry: OrbToastEntry): void {
    const index = entries.indexOf(entry);
    if (index < 0) return;
    entries.splice(index, 1);
    syncTimers();
    emit();
  }

  function arm(entry: OrbToastEntry): void {
    disarm(entry);
    entry.startedAt = now();
    entry.timer = setTimer(() => {
      entry.timer = undefined;
      expire(entry);
    }, entry.remainingMs);
  }

  function syncTimers(): void {
    const limit = visibleLimit();
    entries.forEach((entry, index) => {
      if (index < limit && !entry.hovered) {
        if (entry.timer === undefined) arm(entry);
      } else {
        disarm(entry);
      }
    });
  }

  function setExpanded(nextExpanded: boolean): void {
    if (expanded === nextExpanded) return;
    expanded = nextExpanded;
    syncTimers();
    emit();
  }

  return {
    enqueue(items: OrbNotificationItem[]): void {
      if (deps.isPanelOpen()) return;
      let added = false;
      for (const item of items) {
        if (!shouldDisplayOrbNotification(item)) continue;
        if (entries.some((entry) => entry.item.id === item.id)) continue;
        entries.push({ item, remainingMs: autoDismissMs, startedAt: 0, hovered: false, timer: undefined });
        added = true;
      }
      if (!added) return;
      syncTimers();
      emit();
    },

    /** Per-row hover pause: the hovered toast freezes its remaining countdown, resuming on leave. */
    setEntryHovered(id: string, hovered: boolean): void {
      const entry = entries.find((candidate) => candidate.item.id === id);
      if (!entry || entry.hovered === hovered) return;
      if (hovered) {
        entry.hovered = true;
        const elapsed = Math.max(0, now() - entry.startedAt);
        entry.remainingMs = Math.max(0, entry.remainingMs - elapsed);
        disarm(entry);
        return;
      }
      entry.hovered = false;
      entry.remainingMs = entry.remainingMs <= 0 ? 150 : entry.remainingMs;
      syncTimers();
    },

    toggleExpanded(): void {
      setExpanded(!expanded);
    },

    setExpanded,

    isExpanded(): boolean {
      return expanded;
    },

    hasContent(): boolean {
      return entries.length > 0;
    },

    onPanelOpen(): void {
      for (const entry of entries) disarm(entry);
      if (entries.length === 0 && !expanded) return;
      entries.length = 0;
      expanded = false;
      emit();
    },

    teardown(): void {
      for (const entry of entries) disarm(entry);
      entries.length = 0;
      expanded = false;
    },
  };
}

export interface OrbCallPillControllerDeps {
  /** Renders the live-call state into the morphed pill DOM (called on show and every tick). */
  renderCall: (state: CallIslandState, nowMs: number) => void;
  /** Resets the pill DOM back to normal notification rendering. */
  clearCall: () => void;
  /** Reveals + positions the orb-side portal without touching notification rendering. */
  showPill: () => void;
  /** Hides the orb-side portal. */
  hidePill: () => void;
  /** Pauses/resumes the transient notification queue while the call pill owns the portal. */
  setPaused?: (paused: boolean) => void;
  /** Starts the 240ms slide-behind-orb terminal exit animation. */
  beginExit?: () => void;
  /** Cancels an in-flight terminal exit when a new call preempts it. */
  cancelExit?: () => void;
  now?: () => number;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (timer: ReturnType<typeof setInterval> | undefined) => void;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timer: ReturnType<typeof setTimeout> | undefined) => void;
}

/**
 * Owns the orb pill's live-call mode: a non-null state morphs the pill into the dark obsidian
 * call look docked beside the orb (never auto-dismissing) and starts the 1s timer tick; null
 * restores normal notification behavior. Tab switches keep the exact live pill because every
 * tab ticks locally off the same server-stamped `startedAtMs`.
 */
export function createOrbCallPillController(deps: OrbCallPillControllerDeps) {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
  const clearTimer = deps.clearIntervalFn ?? ((t) => {
    if (t !== undefined) clearInterval(t);
  });
  const setTimeoutTimer = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimeoutTimer = deps.clearTimeoutFn ?? ((t) => {
    if (t !== undefined) clearTimeout(t);
  });

  let current: CallIslandState | null = null;
  let ringStartedAt: number | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let terminalTimer: ReturnType<typeof setTimeout> | undefined;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;

  function ringingStateExpired(state: CallIslandState): boolean {
    if (state.phase !== "incoming" && state.phase !== "outgoing") return false;
    const startedAt = typeof state.ringStartedAtMs === "number" && Number.isFinite(state.ringStartedAtMs)
      ? state.ringStartedAtMs
      : ringStartedAt;
    return startedAt !== null && now() - startedAt >= ORB_CALL_RING_MS;
  }

  function activeStateExpired(state: CallIslandState): boolean {
    return state.phase === "active" && state.startedAtMs !== null && now() - state.startedAtMs >= ORB_CALL_MAX_DURATION_MS;
  }

  function stopTimer(): void {
    clearTimer(timer);
    timer = undefined;
  }

  function ensureTimer(): void {
    if (timer !== undefined) return;
    timer = setTimer(() => {
      if (!current) return;
      if (ringingStateExpired(current)) {
        update(null, "expired");
        return;
      }
      if (activeStateExpired(current)) {
        update(null);
        return;
      }
      deps.renderCall(current, now());
    }, 1_000);
  }

  function clearTerminalSequence(): void {
    clearTimeoutTimer(terminalTimer);
    terminalTimer = undefined;
    clearTimeoutTimer(exitTimer);
    exitTimer = undefined;
    deps.cancelExit?.();
  }

  function hideNow(): void {
    clearTerminalSequence();
    current = null;
    ringStartedAt = null;
    stopTimer();
    deps.clearCall();
    deps.hidePill();
    deps.setPaused?.(false);
  }

  function terminalLabelFor(state: CallIslandState, terminalHint?: "expired"): CallIslandState["endedLabel"] {
    if (terminalHint === "expired") return "No answer";
    if (state.phase === "incoming") return "Call declined";
    if (state.phase === "outgoing") return "No answer";
    return "Call ended";
  }

  function beginTerminalHold(previous: CallIslandState, terminalHint?: "expired"): void {
    stopTimer();
    clearTerminalSequence();
    const terminal: CallIslandState = {
      ...previous,
      phase: "ended",
      startedAtMs: null,
      muted: previous.muted,
      endedLabel: terminalLabelFor(previous, terminalHint),
    };
    current = terminal;
    deps.renderCall(terminal, now());
    deps.showPill();
    terminalTimer = setTimeoutTimer(() => {
      terminalTimer = undefined;
      deps.beginExit?.();
      exitTimer = setTimeoutTimer(() => {
        exitTimer = undefined;
        hideNow();
      }, 240);
    }, 1_400);
  }

  function update(state: CallIslandState | null, terminalHint?: "expired"): void {
    const wasActive = current !== null && current.phase !== "ended";
    const callPhaseRank = (phase: CallIslandState["phase"]): number => {
      if (phase === "ended") return 4;
      if (phase === "active") return 3;
      if (phase === "connecting" || phase === "encrypting") return 2;
      return 1;
    };
    if (
      state &&
      current?.callId === state.callId &&
      callPhaseRank(current.phase) >= 2 &&
      callPhaseRank(state.phase) < callPhaseRank(current.phase) &&
      !(typeof state.errorLabel === "string" && state.errorLabel.trim().length > 0)
    ) {
      return;
    }
    if (state) {
      // A fresh call preempts any terminal hold or exit already in flight.
      clearTerminalSequence();
      // Fail closed at the render gate as well: an incoming ring without a real peer identity
      // is the exact ghost pill shape. Every inbound boundary already validates this, so one
      // reaching here means a bug - it must never paint "Fazer user - Incoming call".
      if (state.phase === "incoming" && !hasRealOrbPeerIdentity(state.peerHandle, state.peerName)) {
        state = null;
      }
    }
    if (state) {
      const ringing = state.phase === "incoming" || state.phase === "outgoing";
      if (!ringing) {
        ringStartedAt = null;
      } else if (typeof state.ringStartedAtMs === "number" && Number.isFinite(state.ringStartedAtMs)) {
        ringStartedAt = state.ringStartedAtMs;
      } else if (current?.callId !== state.callId || ringStartedAt === null) {
        ringStartedAt = now();
      }
      if (ringingStateExpired(state)) {
        state = null;
      }
    } else {
      ringStartedAt = null;
    }
    if (!state) {
      if (!current) {
        // Clearing is intentionally idempotent: a stale visual pill must disappear even when the
        // in-memory live state was already lost by a reload or a mismatched terminal event.
        hideNow();
        return;
      }
      if (current.phase !== "ended") beginTerminalHold(current, terminalHint);
      return;
    }
    current = state;
    deps.renderCall(state, now());
    deps.showPill();
    if (!wasActive) deps.setPaused?.(true);
    ensureTimer();
  }

  return {
    update,
    clearIfCall(callId: string | null): void {
      // Even when worker memory was lost, a terminal broadcast must still remove any stale DOM pill.
      if (!current) {
        update(null);
        return;
      }
      if (callId && current.callId !== callId) return;
      update(null);
    },
    isActive(): boolean {
      return current !== null;
    },
    teardown(): void {
      const wasActive = current !== null;
      current = null;
      ringStartedAt = null;
      stopTimer();
      clearTerminalSequence();
      if (wasActive) {
        deps.clearCall();
        deps.hidePill();
        deps.setPaused?.(false);
      }
    },
  };
}

export interface OrbToastStackDomDeps {
  maxVisible?: number;
  onOpen?: (item: OrbNotificationItem) => void;
  onAcceptCall?: (callId: string | null) => void;
  onDeclineCall?: (callId: string | null) => void;
  onRowHover?: (id: string, hovered: boolean) => void;
  onOverflowToggle?: () => void;
  /** Fires whenever a row is detached (exit finished), so host visibility can re-evaluate. */
  onLayout?: () => void;
  getSide?: () => "left" | "right";
  isReducedMotion?: () => boolean;
  onNewItem?: () => void;
}

export interface OrbToastRowProbe {
  kind: string;
  id: string;
  rect: { x: number; y: number; width: number; height: number };
}

/**
 * The unified orb stack DOM: row 0 is the pinned call pill wrapper the caller fills once,
 * followed by up-to-N toast pill rows and a compact `+N more` overflow toggle, all living in
 * one column container inside the portal shadow root so the whole stack shares one anchor.
 */
export function createOrbToastStackDom(doc: Document, deps: OrbToastStackDomDeps) {
  const maxVisible = deps.maxVisible ?? ORB_TOAST_MAX_VISIBLE;

  const container = doc.createElement("div");
  container.className = "notify-stack";
  const callRow = doc.createElement("div");
  callRow.className = "notify-row";
  callRow.dataset.row = "call";
  callRow.hidden = true;
  const overflowButton = doc.createElement("button");
  overflowButton.type = "button";
  overflowButton.className = "notify-overflow";
  overflowButton.dataset.row = "overflow";
  overflowButton.hidden = true;
  overflowButton.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    deps.onOverflowToggle?.();
  });
  container.append(callRow, overflowButton);

  interface ToastRow {
    id: string;
    el: HTMLElement;
    pill: OrbNotificationPillDom;
    item: OrbNotificationItem;
  }

  let callRowVisible = false;
  let rows: ToastRow[] = [];
  const exiting: ToastRow[] = [];

  function slideOffset(): string {
    return (deps.getSide?.() ?? "right") === "right" ? "translateX(26px)" : "translateX(-26px)";
  }

  function animateEnter(row: ToastRow): void {
    if (deps.isReducedMotion?.() !== false || typeof row.pill.pill.animate !== "function") return;
    try {
      row.pill.pill.animate(
        [
          { opacity: 0, transform: slideOffset() },
          { opacity: 1, transform: "translateX(0px)" },
        ],
        { duration: ORB_TOAST_SLIDE_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    } catch {
      // WAAPI unavailable: the row simply appears.
    }
  }

  function removeExiting(row: ToastRow): void {
    const index = exiting.indexOf(row);
    if (index >= 0) exiting.splice(index, 1);
    row.el.remove();
    deps.onLayout?.();
  }

  function animateExit(row: ToastRow): void {
    exiting.push(row);
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      removeExiting(row);
    };
    if (deps.isReducedMotion?.() !== false || typeof row.el.animate !== "function") {
      done();
      return;
    }
    try {
      const height = row.el.offsetHeight || 44;
      row.el.style.overflow = "hidden";
      const collapse = row.el.animate(
        [
          { height: `${height}px`, opacity: 1 },
          { height: "0px", opacity: 0 },
        ],
        { duration: ORB_TOAST_EXIT_MS, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" },
      );
      row.pill.pill.animate(
        [
          { opacity: 1, transform: "translateX(0px)" },
          { opacity: 0, transform: slideOffset() },
        ],
        { duration: ORB_TOAST_EXIT_MS - 20, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" },
      );
      Promise.resolve(collapse.finished).then(done, done);
      setTimeout(done, ORB_TOAST_EXIT_MS + 120);
    } catch {
      done();
    }
  }

  function createRow(item: OrbNotificationItem): ToastRow {
    const el = doc.createElement("div");
    el.className = "notify-row";
    el.dataset.row = "toast";
    const row: ToastRow = { id: item.id, el, item, pill: undefined as unknown as OrbNotificationPillDom };
    row.pill = createOrbNotificationPillDom(doc, {
      onOpen: () => deps.onOpen?.(row.item),
      onAcceptCall: (callId) => deps.onAcceptCall?.(callId),
      onDeclineCall: (callId) => deps.onDeclineCall?.(callId),
    });
    el.append(row.pill.pill);
    el.addEventListener("pointerenter", () => deps.onRowHover?.(row.item.id, true));
    el.addEventListener("pointerleave", () => deps.onRowHover?.(row.item.id, false));
    return row;
  }

  function renderPill(row: ToastRow, item: OrbNotificationItem): void {
    const summary = formatOrbSummary(item);
    row.pill.render(describeOrbPillPresentation(summary, item), summary);
  }

  return {
    container,
    callRow,

    setCallRowVisible(visible: boolean): void {
      callRowVisible = visible;
      callRow.hidden = !visible;
    },

    render(view: OrbToastStackView): void {
      const visibleIds = new Set(view.visible.map((item) => item.id));
      rows = rows.filter((row) => {
        if (visibleIds.has(row.id)) return true;
        animateExit(row);
        return false;
      });
      let anyNew = false;
      const ordered: ToastRow[] = [];
      for (const item of view.visible) {
        let row = rows.find((candidate) => candidate.id === item.id);
        if (!row) {
          // A same-id row still sliding out must not double-render the toast.
          const stale = exiting.findIndex((candidate) => candidate.id === item.id);
          if (stale >= 0) removeExiting(exiting[stale]!);
          row = createRow(item);
          rows.push(row);
          anyNew = true;
          animateEnter(row);
        }
        row.item = item;
        renderPill(row, item);
        ordered.push(row);
      }
      rows = ordered;
      container.prepend(callRow);
      let previous: HTMLElement = callRow;
      for (const row of ordered) {
        if (row.el !== previous.nextSibling) container.insertBefore(row.el, previous.nextSibling);
        previous = row.el;
      }
      container.append(overflowButton);
      if (view.expanded) container.dataset.expanded = "";
      else delete container.dataset.expanded;
      overflowButton.hidden = !(
        (!view.expanded && view.hiddenCount > 0) ||
        (view.expanded && ordered.length > maxVisible)
      );
      overflowButton.textContent = view.expanded ? "Show less" : `+${view.hiddenCount} more`;
      overflowButton.setAttribute("aria-label", view.expanded ? "Show fewer notifications" : `${view.hiddenCount} more notifications`);
      if (anyNew) deps.onNewItem?.();
    },

    hasVisibleRows(): boolean {
      return callRowVisible || rows.length > 0 || exiting.length > 0;
    },

    firstRowHeight(): number {
      if (callRowVisible) return callRow.offsetHeight || 44;
      return rows[0]?.el.offsetHeight || 44;
    },

    probeRects(): OrbToastRowProbe[] {
      const out: OrbToastRowProbe[] = [];
      for (const child of Array.from(container.children)) {
        const el = child as HTMLElement;
        if (el.hidden) continue;
        const kind = el.dataset.row ?? "row";
        if (kind === "call" && !callRowVisible) continue;
        const rect =
          typeof el.getBoundingClientRect === "function"
            ? el.getBoundingClientRect()
            : { x: 0, y: 0, width: 0, height: 0 };
        const id = rows.find((row) => row.el === el)?.item.id ?? "";
        out.push({ kind, id, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } });
      }
      return out;
    },

    teardown(): void {
      for (const row of exiting) row.el.remove();
      exiting.length = 0;
      for (const row of rows) row.el.remove();
      rows = [];
      callRowVisible = false;
      callRow.hidden = true;
    },
  };
}

/**
 * Computes the notification pill width in pixels from the rendered label width, a
 * character-count fallback (when Shadow DOM layout isn't measurable yet), and viewport bounds.
 */
export function computeOrbNotifyPillWidth(
  summary: string,
  measuredWidth: number,
  viewportWidth: number,
): number {
  const safeViewport = viewportWidth > 0 && Number.isFinite(viewportWidth) ? viewportWidth : 1024;
  const maxPill = Math.max(200, Math.min(320, safeViewport - 28));
  const safeMeasured = measuredWidth > 0 && Number.isFinite(measuredWidth) ? measuredWidth : 0;
  const estimated = Math.ceil(summary.trim().length * 8.2) + 84;
  return Math.min(Math.max(safeMeasured, estimated, 220), maxPill);
}

export interface OrbRectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface OrbPortalPlacement {
  side: "left" | "right";
  top: number;
  height: number;
  left: string;
  right: string;
}

/**
 * Anchors the top-level fixed notification pill portal directly beside the floating orb
 * using viewport coordinates, avoiding clipping by any host-page DOM ancestors.
 */
export function computeOrbPortalPlacement(
  orbRect: OrbRectLike,
  viewportWidth: number,
  viewportHeight: number,
): OrbPortalPlacement {
  const safeW = viewportWidth > 0 && Number.isFinite(viewportWidth) ? viewportWidth : 1280;
  const safeH = viewportHeight > 0 && Number.isFinite(viewportHeight) ? viewportHeight : 800;
  const side: "left" | "right" = orbRect.left + orbRect.width / 2 > safeW / 2 ? "right" : "left";
  const height = Math.min(Math.max(Math.round((orbRect.height || 52) - 8), 38), 48);
  const rawTop = orbRect.top + (orbRect.height - height) / 2;
  const top = Math.min(Math.max(Math.round(rawTop), 8), Math.max(8, safeH - height - 8));
  if (side === "right") {
    const rightPx = Math.max(12, Math.round(safeW - orbRect.left + 10));
    return { side, top, height, left: "auto", right: `${rightPx}px` };
  }
  const leftPx = Math.max(12, Math.round(orbRect.right + 10));
  return { side, top, height, left: `${leftPx}px`, right: "auto" };
}

export interface OrbStackPlacement {
  side: "left" | "right";
  vdir: "down" | "up";
  top: string;
  bottom: string;
  left: string;
  right: string;
}

/**
 * Anchors the unified notification stack (pinned call row + toast rows) against the orb:
 * horizontally pills always sit on the orb's inner edge (orb on the right half anchors them
 * to its left, and vice versa); vertically the first row stays centered on the orb while the
 * column grows toward the screen interior so every row stays on screen.
 */
export function computeOrbStackPlacement(
  orbRect: OrbRectLike,
  viewportWidth: number,
  viewportHeight: number,
  firstRowHeight = 44,
): OrbStackPlacement {
  const safeW = viewportWidth > 0 && Number.isFinite(viewportWidth) ? viewportWidth : 1280;
  const safeH = viewportHeight > 0 && Number.isFinite(viewportHeight) ? viewportHeight : 800;
  const rowH = firstRowHeight > 0 && Number.isFinite(firstRowHeight) ? Math.min(firstRowHeight, 96) : 44;
  const orbCx = orbRect.left + orbRect.width / 2;
  const orbCy = orbRect.top + orbRect.height / 2;
  const side: "left" | "right" = orbCx > safeW / 2 ? "right" : "left";
  const vdir: "down" | "up" = orbCy > safeH / 2 ? "up" : "down";
  let top = "auto";
  let bottom = "auto";
  if (vdir === "down") {
    top = `${Math.min(Math.max(Math.round(orbCy - rowH / 2), 8), Math.max(8, safeH - rowH - 8))}px`;
  } else {
    bottom = `${Math.max(Math.round(safeH - orbCy - rowH / 2), 0)}px`;
  }
  if (side === "right") {
    const rightPx = Math.max(12, Math.round(safeW - orbRect.left + 10));
    return { side, vdir, top, bottom, left: "auto", right: `${rightPx}px` };
  }
  const leftPx = Math.max(12, Math.round(orbRect.right + 10));
  return { side, vdir, top, bottom, left: `${leftPx}px`, right: "auto" };
}

/** The toast stack half of the unified portal, provided by `createOrbToastStackDom`. */
export interface OrbStackDomHandle {
  /** Row 0 beside the orb: toggles the pinned call pill wrapper's visibility. */
  setCallRowVisible(visible: boolean): void;
  /** True while the call row or any toast row (including rows sliding out) occupies the stack. */
  hasVisibleRows(): boolean;
  /** Height of the first stack row, used to center row 0 on the orb. */
  firstRowHeight(): number;
}

export interface OrbNotificationDomElements {
  host: HTMLElement;
  button: HTMLElement;
  pill: HTMLElement;
  label: HTMLElement;
  orb: HTMLElement;
  eyes?: HTMLElement[];
  portalHost?: HTMLElement;
  portalPill?: HTMLElement;
  portalLabel?: HTMLElement;
  portalRenderer?: Pick<OrbNotificationPillDom, "render">;
  stack?: OrbStackDomHandle;
  mountTarget?: HTMLElement;
  /** Runs after every anchor write (drag frames, snap frames, visibility flips) for probes. */
  onPositionSynced?: (orbRect: OrbRectLike) => void;
  defaultLabel: string;
  getViewportWidth?: () => number;
  getViewportHeight?: () => number;
  isReducedMotion?: () => boolean;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (id: number) => void;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timer: ReturnType<typeof setTimeout> | undefined) => void;
}

/**
 * Coordinates the top-level unclipped portal pill, fallback width variables, and WAAPI
 * hop + double-blink attention animations for incoming orb notifications.
 */
export function bindOrbNotificationDom(els: OrbNotificationDomElements) {
  const setTimer = els.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    els.clearTimeoutFn ??
    ((t) => {
      if (t !== undefined) clearTimeout(t);
    });
  const reqFrame =
    els.requestFrame ??
    ((cb) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : 0));
  const cancelFr =
    els.cancelFrame ??
    ((id) => {
      if (id && typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
    });

  let attentionTimer: ReturnType<typeof setTimeout> | undefined;
  let reducedBlinkTimer: ReturnType<typeof setTimeout> | undefined;
  let attentionFrame = 0;
  let activeAnimations: Animation[] = [];
  // Row 0 of the unified stack: true while the call pill (incoming/ringing/live) owns it.
  let callPillActive = false;
  let lastSide: "left" | "right" = "right";
  const stack = els.stack;

  function applyPortalHostStyles(
    portalHost: HTMLElement,
    visible: boolean,
    placement?: OrbStackPlacement,
  ): void {
    portalHost.style.setProperty("position", "fixed", "important");
    portalHost.style.setProperty("z-index", "2147483647", "important");
    portalHost.style.setProperty("display", visible ? "flex" : "none", "important");
    portalHost.style.setProperty("align-items", "center", "important");
    portalHost.style.setProperty("pointer-events", "none", "important");
    portalHost.style.setProperty("overflow", "visible", "important");
    portalHost.style.setProperty("opacity", visible ? "1" : "0", "important");
    portalHost.style.setProperty("visibility", visible ? "visible" : "hidden", "important");
    if (placement) {
      portalHost.style.setProperty("top", placement.top, "important");
      portalHost.style.setProperty("bottom", placement.bottom, "important");
      portalHost.style.setProperty("left", placement.left, "important");
      portalHost.style.setProperty("right", placement.right, "important");
    }
  }

  function cancelActiveAnimations(): void {
    for (const anim of activeAnimations) {
      try {
        anim.cancel();
      } catch {
        // Ignore completed or detached WAAPI animations.
      }
    }
    activeAnimations = [];
  }

  function clearAttention(): boolean {
    const wasActive = "attention" in els.button.dataset || attentionFrame !== 0;
    clearTimer(attentionTimer);
    attentionTimer = undefined;
    clearTimer(reducedBlinkTimer);
    reducedBlinkTimer = undefined;
    delete els.button.dataset.blink;
    if (attentionFrame) {
      cancelFr(attentionFrame);
      attentionFrame = 0;
    }
    delete els.button.dataset.attention;
    return wasActive;
  }

  function readOrbRect(): OrbRectLike {
    const raw =
      typeof els.orb.getBoundingClientRect === "function"
        ? els.orb.getBoundingClientRect()
        : typeof els.host.getBoundingClientRect === "function"
          ? els.host.getBoundingClientRect()
          : null;
    if (raw && raw.width > 0 && raw.height > 0) return raw;
    const w = els.getViewportWidth?.() ?? (typeof document !== "undefined" ? document.documentElement?.clientWidth ?? 1280 : 1280);
    const h = els.getViewportHeight?.() ?? (typeof document !== "undefined" ? document.documentElement?.clientHeight ?? 800 : 800);
    return { left: w - 70, top: h - 70, right: w - 18, bottom: h - 18, width: 52, height: 52 };
  }

  /**
   * Re-anchors the unified stack to the orb. Callers may pass the orb rect they already
   * computed (drag/snap code reads it once per frame), so every frame moves the whole
   * stack rigidly with the orb instead of trailing behind it.
   */
  function syncPosition(orbRect?: OrbRectLike): OrbStackPlacement | null {
    if (!els.portalHost || els.portalHost.hidden) return null;
    const viewportW =
      els.getViewportWidth?.() ??
      (typeof document !== "undefined" ? document.documentElement?.clientWidth ?? 1280 : 1280);
    const viewportH =
      els.getViewportHeight?.() ??
      (typeof document !== "undefined" ? document.documentElement?.clientHeight ?? 800 : 800);
    const anchor = orbRect ?? readOrbRect();
    const placement = computeOrbStackPlacement(
      anchor,
      viewportW,
      viewportH,
      stack?.firstRowHeight() ?? 44,
    );
    if (els.portalPill?.dataset?.mika !== undefined) {
      const incoming = els.portalPill.dataset.phase === "incoming" || !els.portalPill.dataset.phase;
      // Keep hit targets on screen during a crossing, even when neither side fits.
      const inset = Math.min(Math.max(8, viewportW - 224),
        Math.round((placement.side === "right" ? viewportW - anchor.left : anchor.right) + (incoming && callPillActive ? 17 : 49)));
      if (placement.side === "right") placement.right = inset + "px";
      else placement.left = inset + "px";
      els.portalPill.style.setProperty("--mika-room", Math.max(1, viewportW - inset - 8) + "px");
      if (callPillActive && viewportW >= 390) {
        const lift = incoming ? Math.round(anchor.height * .65) : 0;
        if (placement.vdir === "up") placement.bottom = (parseFloat(placement.bottom) + lift) + "px";
        else placement.top = Math.max(8, parseFloat(placement.top) - lift) + "px";
      }
      if (viewportW < 390 && callPillActive) {
        // Put controls above or below the button on compact screens.
        placement.left = placement.side === "left" ? "8px" : "auto";
        placement.right = placement.side === "right" ? "8px" : "auto";
        els.portalPill.style.setProperty("--mika-room", (viewportW - 16) + "px");
        const below = viewportH - anchor.bottom >= 144;
        placement.vdir = below ? "down" : "up";
        placement.bottom = below ? "auto" : Math.max(8, Math.min(viewportH - 84, viewportH - anchor.top + 172)) + "px";
        placement.top = below ? (anchor.bottom + 46) + "px" : "auto";
      }
    }
    lastSide = placement.side;
    els.portalHost.dataset.side = placement.side;
    els.portalHost.dataset.vdir = placement.vdir;
    applyPortalHostStyles(els.portalHost, true, placement);
    els.onPositionSynced?.(anchor);
    return placement;
  }

  function markCallPill(visible: boolean): void {
    callPillActive = visible;
    stack?.setCallRowVisible(visible);
  }

  function stackIsVisible(): boolean {
    return callPillActive || Boolean(stack?.hasVisibleRows());
  }

  /**
   * Single source of truth for stack visibility: while the call row or any toast row is
   * visible the host stays mounted, the orb keeps its notify state, and `data-stack` on the
   * orb button suppresses the wallet hover pill (hover may only highlight the orb itself).
   * Activity state lives exclusively on elements inside the closed shadow tree: the hosts
   * the page can see carry nothing that would reveal call or notification timing.
   */
  function refreshVisibility(): void {
    if (!els.portalHost) {
      // No portal host: still mirror stack state on the orb button for suppression rules.
      if (callPillActive) {
        els.button.dataset.notify = "";
        els.button.dataset.stack = "";
      } else {
        delete els.button.dataset.notify;
        delete els.button.dataset.stack;
      }
      return;
    }
    const visible = stackIsVisible();
    if (visible) {
      if (els.mountTarget && els.portalHost.parentNode !== els.mountTarget) {
        els.mountTarget.append(els.portalHost);
      }
      els.portalHost.hidden = false;
      applyPortalHostStyles(els.portalHost, true);
      els.button.dataset.notify = "";
      els.pill.dataset.notify = "";
      els.button.dataset.stack = "";
      syncPosition();
      return;
    }
    els.portalHost.hidden = true;
    applyPortalHostStyles(els.portalHost, false);
    delete els.button.dataset.notify;
    delete els.pill.dataset.notify;
    delete els.button.dataset.stack;
    delete els.button.dataset.call;
  }

  function triggerAttention(restartWithFrame: boolean, side: "left" | "right", slide = true): void {
    if (!els.host.isConnected) return;
    const reduced = Boolean(els.isReducedMotion?.());
    void els.orb.offsetWidth;
    const start = () => {
      attentionFrame = 0;
      if (!els.host.isConnected) return;
      cancelActiveAnimations();
      els.button.dataset.attention = "";
      if (reduced) {
        els.button.dataset.blink = "";
        reducedBlinkTimer = setTimer(() => {
          reducedBlinkTimer = undefined;
          delete els.button.dataset.blink;
        }, 130);
      } else {
        try {
          if (slide && els.portalPill && typeof els.portalPill.animate === "function") {
            const slideStart = side === "right" ? "translateX(12px)" : "translateX(-12px)";
            activeAnimations.push(
              els.portalPill.animate(
                [
                  { opacity: 0, transform: slideStart },
                  { opacity: 1, transform: "translateX(0)" },
                ],
                { duration: 260, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
              ),
            );
          }
          if (typeof els.orb.animate === "function") {
            activeAnimations.push(
              els.orb.animate(
                [
                  { transform: "translateY(0)" },
                  { transform: "translateY(-8px)", offset: 0.26 },
                  { transform: "translateY(0)", offset: 0.54 },
                  { transform: "translateY(-4px)", offset: 0.76 },
                  { transform: "translateY(0)" },
                ],
                { duration: 650, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
              ),
            );
          }
          for (const eye of els.eyes ?? []) {
            if (typeof eye.animate === "function") {
              activeAnimations.push(
                eye.animate(
                  [
                    { transform: "scaleY(1)" },
                    { transform: "scaleY(0.12)", offset: 0.18 },
                    { transform: "scaleY(1)", offset: 0.36 },
                    { transform: "scaleY(0.12)", offset: 0.64 },
                    { transform: "scaleY(1)", offset: 0.82 },
                    { transform: "scaleY(1)" },
                  ],
                  { duration: 520, easing: "ease-in-out" },
                ),
              );
            }
          }
        } catch {
          // Fallback cleanly to CSS keyframe rules if WAAPI is unavailable.
        }
      }
      attentionTimer = setTimer(() => {
        attentionTimer = undefined;
        delete els.button.dataset.attention;
      }, 700);
    };

    if (restartWithFrame && (typeof requestAnimationFrame === "function" || els.requestFrame)) {
      attentionFrame = reqFrame(start);
    } else {
      start();
    }
  }

  return {
    show(summary: string, item?: OrbNotificationItem): number {
      delete els.button.dataset.notify;
      delete els.pill.dataset.notify;
      if (item && isIncomingCallNotification(item)) {
        els.button.dataset.call = "";
      } else {
        delete els.button.dataset.call;
      }
      const hadAttention = clearAttention();

      els.label.textContent = summary;
      if (els.portalRenderer) {
        els.portalRenderer.render(describeOrbPillPresentation(summary, item), summary);
      } else if (els.portalLabel) {
        els.portalLabel.textContent = summary;
      }

      const measureEl = els.portalLabel ?? els.label;
      const measured = Math.max(
        measureEl.scrollWidth || 0,
        measureEl.offsetWidth || 0,
        els.label.scrollWidth || 0,
        els.label.offsetWidth || 0,
      );
      const viewportWidth =
        els.getViewportWidth?.() ??
        (typeof document !== "undefined" ? document.documentElement?.clientWidth ?? 1024 : 1024);
      const width = computeOrbNotifyPillWidth(summary, measured, viewportWidth);

      const widthPx = `${width}px`;
      els.host.style.setProperty("--dots-notify-pill", widthPx);
      els.button.style.setProperty("--dots-notify-pill", widthPx);
      els.pill.style.setProperty("--dots-notify-pill", widthPx);

      if (els.portalHost) {
        els.portalHost.style.setProperty("--dots-notify-pill", widthPx);
      }
      markCallPill(true);
      refreshVisibility();
      if (els.portalPill) {
        els.portalPill.style.setProperty("display", "inline-flex", "important");
        els.portalPill.style.setProperty("opacity", "1", "important");
        els.portalPill.style.setProperty("pointer-events", "auto", "important");
      }

      void els.pill.offsetWidth;

      triggerAttention(hadAttention, lastSide);
      return width;
    },

    hide(): void {
      clearAttention();
      cancelActiveAnimations();
      delete els.button.dataset.call;
      els.button.style.removeProperty("--dots-notify-pill");
      els.pill.style.removeProperty("--dots-notify-pill");
      els.label.textContent = els.defaultLabel;
      markCallPill(false);
      refreshVisibility();
      if (els.portalLabel) {
        els.portalLabel.textContent = "";
      }
    },

    syncPosition,

    /**
     * Re-evaluates stack visibility after the toast stack re-renders: keeps the host mounted
     * while any row is alive, re-anchors it to the orb, and drops `data-stack` (restoring the
     * wallet hover pill) once every row is gone.
     */
    refreshVisibility,

    /**
     * Orb-only attention (hop + blink, no pill slide) for stack rows, which animate
     * themselves out from behind the orb.
     */
    pokeAttention(): void {
      triggerAttention(true, lastSide, false);
    },

    /** Mirrors the orb's dragging flag so the stack can stay rigid (no transition lag). */
    setDragging(dragging: boolean): void {
      if (!els.portalHost) return;
      if (dragging) {
        els.portalHost.dataset.dragging = "";
      } else {
        delete els.portalHost.dataset.dragging;
      }
    },

    /**
     * Reveals + positions the orb-side portal without touching rendering, width variables, or
     * attention animations - used by the live-call pill, which renders through the pill DOM's
     * own `renderCall` instead of the notification presentation pipeline.
     */
    revealPortal(): void {
      if (!els.portalHost) return;
      const wasVisible = callPillActive;
      markCallPill(true);
      if (els.portalPill) {
        els.portalPill.style.setProperty("display", "inline-flex", "important");
        els.portalPill.style.setProperty("opacity", "1", "important");
        els.portalPill.style.setProperty("pointer-events", "auto", "important");
        if (!wasVisible && !els.isReducedMotion?.() && typeof els.portalPill.animate === "function") {
          try {
            const slideStart = lastSide === "right" ? "translateX(22px) scale(0.94)" : "translateX(-22px) scale(0.94)";
            els.portalPill.animate(
              [
                { opacity: 0, transform: slideStart },
                { opacity: 1, transform: "translateX(0px) scale(1)" },
              ],
              { duration: els.portalPill.dataset?.mika !== undefined ? 260 : 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
            );
          } catch {
            // WAAPI is polish only; the pill is already visible without it.
          }
        }
      }
      refreshVisibility();
    },
  };
}
