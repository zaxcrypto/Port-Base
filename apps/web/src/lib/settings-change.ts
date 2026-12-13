import type { Settings } from "./api/contract";
import { normalizeBalance } from "./amount";
import { parseUsdc } from "./chain";

/** The cap on the daily limit a user may configure, as the settings API enforces it. */
export const MAX_DAILY_LIMIT = "1000000";

/**
 * What the settings form holds while someone edits: the limits as typed, and the switches.
 * `xCustomLimit`/`telegramCustomLimit` mean "override the shared social pay limit for this channel";
 * when off, the channel inherits it and the draft sends `null` so the server clears the override.
 */
export interface SettingsDraft {
  dailyLimit: string;
  /** @deprecated Every transfer authenticates; kept only so stale drafts don't fail validation. */
  passkeyThreshold?: string;
  socialPayLimit: string;
  xReplies: boolean;
  applyLimitsInternal?: boolean;
  xCustomLimit?: boolean;
  xReplyLimit?: string;
  telegramBot?: boolean;
  telegramCustomLimit?: boolean;
  telegramPerTxLimit?: string;
  telegramDailyLimit?: string;
  telegramRequireWebApprovalAbove?: string;
  appLockEnabled?: boolean;
  appLockTimeoutMinutes?: 30 | 60 | 120 | 300;
  showPublicPendingOnX?: boolean;
}

export type DraftCheck =
  | { ok: true; next: Settings }
  | {
      ok: false;
      dailyLimit?: string;
      passkeyThreshold?: string;
      socialPayLimit?: string;
      xReplyLimit?: string;
      telegramPerTxLimit?: string;
      telegramDailyLimit?: string;
      telegramRequireWebApprovalAbove?: string;
    };

/** What the saved settings look like as a fresh draft: overrides map to the custom-limit toggles. */
export function toDraft(s: Settings): SettingsDraft {
  return {
    dailyLimit: s.dailyLimit,
    socialPayLimit: s.socialPayLimit ?? "0",
    xReplies: s.xReplies,
    applyLimitsInternal: Boolean(s.applyLimitsInternal),
    xCustomLimit: s.xReplyLimit !== undefined && s.xReplyLimit !== null,
    xReplyLimit: s.xReplyLimit ?? "",
    telegramBot: Boolean(s.telegramBot),
    telegramCustomLimit: s.telegramPerTxLimit !== undefined && s.telegramPerTxLimit !== null,
    telegramPerTxLimit: s.telegramPerTxLimit ?? "",
    telegramDailyLimit: s.telegramDailyLimit,
    telegramRequireWebApprovalAbove: s.telegramRequireWebApprovalAbove,
    appLockEnabled: s.appLockEnabled !== false,
    appLockTimeoutMinutes: s.appLockTimeoutMinutes ?? 30,
    showPublicPendingOnX: s.showPublicPendingOnX !== false,
  };
}

/** Checks a draft the way the API will, so problems show before saving. */
export function checkDraft(draft: SettingsDraft): DraftCheck {
  const dailyLimit = normalizeBalance(draft.dailyLimit);
  const passkeyThreshold = draft.passkeyThreshold === undefined ? undefined : normalizeBalance(draft.passkeyThreshold);
  const socialPayLimit = normalizeBalance(draft.socialPayLimit);
  const xCustom = draft.xCustomLimit ?? Boolean(draft.xReplyLimit);
  const telegramCustom = draft.telegramCustomLimit ?? Boolean(draft.telegramPerTxLimit);
  const xReplyLimit = xCustom ? normalizeBalance(draft.xReplyLimit ?? "") : undefined;
  const telegramPerTxLimit = telegramCustom ? normalizeBalance(draft.telegramPerTxLimit ?? "") : undefined;
  const hasTgDaily = draft.telegramDailyLimit !== undefined;
  const hasTgWebApproval = draft.telegramRequireWebApprovalAbove !== undefined;
  const telegramDailyLimit = hasTgDaily ? normalizeBalance(draft.telegramDailyLimit!) : undefined;
  const telegramRequireWebApprovalAbove = hasTgWebApproval
    ? normalizeBalance(draft.telegramRequireWebApprovalAbove!)
    : undefined;

  const errors: {
    dailyLimit?: string;
    passkeyThreshold?: string;
    socialPayLimit?: string;
    xReplyLimit?: string;
    telegramPerTxLimit?: string;
    telegramDailyLimit?: string;
    telegramRequireWebApprovalAbove?: string;
  } = {};

  if (!dailyLimit) errors.dailyLimit = "Enter an amount like 250.";
  else if (parseUsdc(dailyLimit) > parseUsdc(MAX_DAILY_LIMIT)) errors.dailyLimit = "Up to 1,000,000 USDC.";
  if (passkeyThreshold !== undefined && !passkeyThreshold) errors.passkeyThreshold = "Enter an amount like 25.";
  else if (passkeyThreshold && dailyLimit && parseUsdc(passkeyThreshold) > parseUsdc(dailyLimit)) {
    errors.passkeyThreshold = "Keep this at or below your daily limit.";
  }
  if (!socialPayLimit) errors.socialPayLimit = "Enter an amount like 20.";
  else if (dailyLimit && parseUsdc(socialPayLimit) > parseUsdc(dailyLimit)) {
    errors.socialPayLimit = "Keep this at or below your daily limit.";
  }
  if (xCustom) {
    if (!xReplyLimit) errors.xReplyLimit = "Enter an amount like 10.";
    else if (dailyLimit && parseUsdc(xReplyLimit) > parseUsdc(dailyLimit)) {
      errors.xReplyLimit = "Keep this at or below your daily limit.";
    }
  }
  if (hasTgDaily) {
    if (!telegramDailyLimit) errors.telegramDailyLimit = "Enter an amount like 100.";
    else if (parseUsdc(telegramDailyLimit) > parseUsdc(MAX_DAILY_LIMIT)) {
      errors.telegramDailyLimit = "Up to 1,000,000 USDC.";
    }
  }
  if (telegramCustom) {
    if (!telegramPerTxLimit) errors.telegramPerTxLimit = "Enter an amount like 25.";
    else if (dailyLimit && parseUsdc(telegramPerTxLimit) > parseUsdc(dailyLimit)) {
      errors.telegramPerTxLimit = "Keep this at or below your daily limit.";
    } else if (telegramDailyLimit && parseUsdc(telegramPerTxLimit) > parseUsdc(telegramDailyLimit)) {
      errors.telegramPerTxLimit = "Keep this at or below your Telegram daily limit.";
    }
  }
  if (hasTgWebApproval) {
    if (!telegramRequireWebApprovalAbove) errors.telegramRequireWebApprovalAbove = "Enter an amount like 50.";
    else if (parseUsdc(telegramRequireWebApprovalAbove) > parseUsdc(MAX_DAILY_LIMIT)) {
      errors.telegramRequireWebApprovalAbove = "Up to 1,000,000 USDC.";
    }
  }

  if (
    !dailyLimit ||
    (passkeyThreshold !== undefined && !passkeyThreshold) ||
    !socialPayLimit ||
    errors.dailyLimit ||
    errors.passkeyThreshold ||
    errors.socialPayLimit ||
    errors.xReplyLimit ||
    errors.telegramPerTxLimit ||
    errors.telegramDailyLimit ||
    errors.telegramRequireWebApprovalAbove
  ) {
    return { ok: false, ...errors };
  }
  return {
    ok: true,
    next: {
      dailyLimit,
      // Deprecated client-side too: the server pins the stored threshold to 0 either way.
      passkeyThreshold: passkeyThreshold ?? "0",
      socialPayLimit,
      xReplies: draft.xReplies,
      applyLimitsInternal: Boolean(draft.applyLimitsInternal),
      xReplyLimit: xCustom ? (xReplyLimit ?? null) : null,
      ...(draft.telegramBot !== undefined ? { telegramBot: draft.telegramBot } : {}),
      telegramPerTxLimit: telegramCustom ? (telegramPerTxLimit ?? null) : null,
      ...(telegramDailyLimit ? { telegramDailyLimit } : {}),
      ...(telegramRequireWebApprovalAbove ? { telegramRequireWebApprovalAbove } : {}),
      appLockEnabled: draft.appLockEnabled !== false,
      appLockTimeoutMinutes: draft.appLockTimeoutMinutes ?? 30,
      showPublicPendingOnX: draft.showPublicPendingOnX !== false,
    },
  };
}

const orNull = (v: string | null | undefined): bigint | null => (v === undefined || v === null ? null : parseUsdc(v));

/** True when nothing would change. Compares amounts by value, so "500" and "500.0" are the same. */
export function sameSettings(a: Settings, b: Settings): boolean {
  return (
    parseUsdc(a.dailyLimit) === parseUsdc(b.dailyLimit) &&
    orNull(a.socialPayLimit ?? "0") === orNull(b.socialPayLimit ?? "0") &&
    a.xReplies === b.xReplies &&
    Boolean(a.applyLimitsInternal) === Boolean(b.applyLimitsInternal) &&
    orNull(a.xReplyLimit) === orNull(b.xReplyLimit) &&
    Boolean(a.telegramBot) === Boolean(b.telegramBot) &&
    orNull(a.telegramPerTxLimit) === orNull(b.telegramPerTxLimit) &&
    orNull(a.telegramDailyLimit) === orNull(b.telegramDailyLimit) &&
    orNull(a.telegramRequireWebApprovalAbove) === orNull(b.telegramRequireWebApprovalAbove) &&
    Boolean(a.appLockEnabled !== false) === Boolean(b.appLockEnabled !== false) &&
    (a.appLockTimeoutMinutes ?? 30) === (b.appLockTimeoutMinutes ?? 30) &&
    Boolean(a.showPublicPendingOnX !== false) === Boolean(b.showPublicPendingOnX !== false)
  );
}

const DEFAULT_TG_DAILY = 100_000_000n;
const DEFAULT_TG_WEB_APPROVAL = 50_000_000n;

/** Client-side mirror of the server's effective social cap, used only to preview "needs approval". */
function effectiveSocialUnits(s: Settings, channel: "x" | "telegram"): bigint {
  const enabled = channel === "x" ? s.xReplies : Boolean(s.telegramBot);
  if (!enabled) return 0n;
  const override = channel === "x" ? orNull(s.xReplyLimit) : orNull(s.telegramPerTxLimit);
  const base = override ?? orNull(s.socialPayLimit ?? "0") ?? 0n;
  const daily = parseUsdc(s.dailyLimit);
  const capped = base < daily ? base : daily;
  return capped > 0n ? capped : 0n;
}

/**
 * Whether the change weakens protection anywhere (a raised cap, a channel switched on, internal limits
 * off, an override removed when inheriting would raise the cap). The server decides this on its own,
 * this only previews that a passkey or password will be asked for.
 */
export function weakens(from: Settings, to: Settings): boolean {
  if (parseUsdc(to.dailyLimit) > parseUsdc(from.dailyLimit)) return true;
  if ((orNull(to.socialPayLimit ?? "0") ?? 0n) > (orNull(from.socialPayLimit ?? "0") ?? 0n)) return true;
  if (to.xReplies && !from.xReplies) return true;
  if (Boolean(to.telegramBot) && !Boolean(from.telegramBot)) return true;
  if (Boolean(from.applyLimitsInternal) && !Boolean(to.applyLimitsInternal)) return true;
  if (effectiveSocialUnits(to, "x") > effectiveSocialUnits(from, "x")) return true;
  if (effectiveSocialUnits(to, "telegram") > effectiveSocialUnits(from, "telegram")) return true;
  if ((orNull(to.telegramDailyLimit) ?? DEFAULT_TG_DAILY) > (orNull(from.telegramDailyLimit) ?? DEFAULT_TG_DAILY)) {
    return true;
  }
  if (
    (orNull(to.telegramRequireWebApprovalAbove) ?? DEFAULT_TG_WEB_APPROVAL) >
    (orNull(from.telegramRequireWebApprovalAbove) ?? DEFAULT_TG_WEB_APPROVAL)
  ) {
    return true;
  }
  if (Boolean(from.appLockEnabled !== false) && !(to.appLockEnabled !== false)) return true;
  if ((to.appLockTimeoutMinutes ?? 30) > (from.appLockTimeoutMinutes ?? 30)) return true;
  return false;
}

/** @deprecated use `weakens`, kept for callers on the old name. */
export const loosens = weakens;
