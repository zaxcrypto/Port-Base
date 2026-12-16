import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import { identities, settings, settingsAudit } from "@/db/schema";
import { verifyApproval, type Approval, type ApprovalFailure } from "./approvals";
import { defaultNetworkMode, parseNetworkMode, type NetworkMode } from "./network-mode";
import { resolveRuntimeDefaultNetworkMode } from "./runtime-config";
import { DEFAULT_POLICY } from "./policy";
import type { StepUpRp } from "./step-up";

/**
 * Per-user security settings. Tightening (lower limits, X replies off) is always allowed; loosening needs
 * an approval, a passkey for exactly the new values or the user's password, so a stolen session cannot lift
 * the limits, or let X replies spend, and then drain the wallet. Claim by X reply isn't a setting: the
 * sender chooses it on each payment.
 */

export interface UserSettings {
  dailyLimit: bigint;
  passkeyThreshold: bigint;
  /** Global per-payment cap for social channels (X replies, Telegram bot, future ones). */
  socialPayLimit: bigint;
  /** Pay from X replies (#117): replying "@<bot> 5" to a post pays its author. */
  xReplies: boolean;
  /** Enforce daily limit & approval threshold on internal Fazer transfers (Bridge/Gateway/Vaults to self). */
  applyLimitsInternal?: boolean;
  /** Per-payment cap override for X replies; null/undefined inherits `socialPayLimit`. */
  xReplyLimit?: bigint | null;
  /** Telegram Bot payments enabled flag (backed by telegram_bot_from timestamp). */
  telegramBot?: boolean;
  /** Timestamp when Telegram Bot payments were enabled (null when off). */
  telegramBotFrom?: Date | null;
  /** Per-payment cap override for Telegram bot /send; null/undefined inherits `socialPayLimit`. */
  telegramPerTxLimit?: bigint | null;
  /** Max rolling 24h USDC base units via Telegram bot /send commands (default 100 USDC). */
  telegramDailyLimit?: bigint;
  /** Telegram /send commands above this amount require 1-tap web approval (default 50 USDC). */
  telegramRequireWebApprovalAbove?: bigint;
  /** The explicit environment social automation uses when no browser request exists. */
  selectedNetworkMode?: NetworkMode;
  /** App Lock master switch (default on). Off only skips the app-entry/idle lock screen - payment verification stays mandatory. */
  appLockEnabled?: boolean;
  /** Inactivity window before App Lock re-engages, in minutes: 30, 60, 120, or 300 (default 30). */
  appLockTimeoutMinutes?: number;
  /** When false, the public X-profile endpoint reports this user's pending funds as hidden (default true). */
  showPublicPendingOnX?: boolean;
}

/** Hard ceiling on the daily limit a user may configure: 1,000,000 USDC. */
export const MAX_DAILY_LIMIT_UNITS = 1_000_000_000_000n;

/** Safe default for the global social pay limit: 20 USDC per payment. */
export const DEFAULT_SOCIAL_PAY_LIMIT_UNITS = 20_000_000n;

export const DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS = 100_000_000n; // 100 USDC
export const DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS = 50_000_000n; // 50 USDC

/** @deprecated kept for callers/tests that predate the shared social pay limit. */
export const DEFAULT_TELEGRAM_PER_TX_LIMIT_UNITS = 25_000_000n; // 25 USDC

export const DEFAULT_SETTINGS: UserSettings = {
  dailyLimit: DEFAULT_POLICY.dailyLimit,
  passkeyThreshold: DEFAULT_POLICY.passkeyThreshold,
  socialPayLimit: DEFAULT_SOCIAL_PAY_LIMIT_UNITS,
  xReplies: false,
  applyLimitsInternal: false,
  xReplyLimit: null,
  telegramBot: false,
  telegramBotFrom: null,
  telegramPerTxLimit: null,
  telegramDailyLimit: DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS,
  telegramRequireWebApprovalAbove: DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS,
  // The configured product default (NEXT_PUBLIC_DEFAULT_NETWORK_MODE), read lazily: a user who never
  // explicitly chose a network environment follows the deployment's default rather than a frozen one.
  get selectedNetworkMode() {
    return defaultNetworkMode();
  },
  appLockEnabled: true,
  appLockTimeoutMinutes: 30,
  showPublicPendingOnX: true,
};

export async function getSettings(db: Database, userId: string): Promise<UserSettings> {
  const [row] = await db.select().from(settings).where(eq(settings.userId, userId));
  // No row yet means the user never chose a network environment: they follow the runtime default,
  // which an admin can steer from /admin without a redeploy (env value when unset).
  if (!row) return { ...DEFAULT_SETTINGS, selectedNetworkMode: await resolveRuntimeDefaultNetworkMode(db) };
  return {
    dailyLimit: row.dailyLimitUnits,
    passkeyThreshold: row.passkeyThresholdUnits,
    socialPayLimit: row.socialPayLimitUnits,
    xReplies: row.xRepliesFrom !== null,
    applyLimitsInternal: row.applyLimitsInternal,
    xReplyLimit: row.xReplyLimitUnits,
    telegramBot: row.telegramBotFrom !== null,
    telegramBotFrom: row.telegramBotFrom,
    telegramPerTxLimit: row.telegramPerTxLimitUnits,
    telegramDailyLimit: row.telegramDailyLimitUnits,
    telegramRequireWebApprovalAbove: row.telegramRequireWebApprovalAboveUnits,
    // The column is notNull, so a stored value is authoritative; only a missing row (above) means
    // the user never chose and inherits the configured default.
    selectedNetworkMode: parseNetworkMode(row.selectedNetworkMode),
    appLockEnabled: row.appLockEnabled,
    appLockTimeoutMinutes: row.appLockTimeoutMinutes,
    showPublicPendingOnX: row.showPublicPendingOnX,
  };
}

/** A social payment channel whose per-payment cap resolves against the shared social pay limit. */
export type SocialChannel = "x" | "telegram";

/**
 * The one resolver every social payment path must use. Never treats null, undefined, zero, or negative
 * numbers as unlimited: `override ?? socialPayLimit`, capped at `dailyLimit`, and a channel that is off
 * (or a result at or below zero) means "cannot pay", callers reject immediately.
 */
export function getEffectiveSocialLimit(s: UserSettings, channel: SocialChannel): bigint {
  const enabled = channel === "x" ? s.xReplies : Boolean(s.telegramBot);
  if (!enabled) return 0n;
  const override = channel === "x" ? s.xReplyLimit : s.telegramPerTxLimit;
  const base =
    override === undefined || override === null ? s.socialPayLimit : typeof override === "bigint" ? override : 0n;
  const capped = base < s.dailyLimit ? base : s.dailyLimit;
  return capped > 0n ? capped : 0n;
}

const normOverride = (v: bigint | null | undefined): bigint | null => (v === undefined ? null : v);

const changed = (current: UserSettings, next: UserSettings) =>
  next.dailyLimit !== current.dailyLimit ||
  next.passkeyThreshold !== current.passkeyThreshold ||
  next.socialPayLimit !== current.socialPayLimit ||
  next.xReplies !== current.xReplies ||
  Boolean(next.applyLimitsInternal) !== Boolean(current.applyLimitsInternal) ||
  normOverride(next.xReplyLimit) !== normOverride(current.xReplyLimit) ||
  Boolean(next.telegramBot) !== Boolean(current.telegramBot) ||
  normOverride(next.telegramPerTxLimit) !== normOverride(current.telegramPerTxLimit) ||
  (next.telegramDailyLimit ?? DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS) !==
    (current.telegramDailyLimit ?? DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS) ||
  (next.telegramRequireWebApprovalAbove ?? DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS) !==
    (current.telegramRequireWebApprovalAbove ?? DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS) ||
  parseNetworkMode(next.selectedNetworkMode) !== parseNetworkMode(current.selectedNetworkMode) ||
  Boolean(next.appLockEnabled ?? true) !== Boolean(current.appLockEnabled ?? true) ||
  (next.appLockTimeoutMinutes ?? 30) !== (current.appLockTimeoutMinutes ?? 30) ||
  Boolean(next.showPublicPendingOnX ?? true) !== Boolean(current.showPublicPendingOnX ?? true);

/**
 * Whether `next` weakens protection anywhere: a higher cap, a newly-enabled spend path, internal limits
 * switched off, or a custom channel override removed when inheriting the global limit would raise that
 * channel's effective cap. The server decides this from the stored and resolved values, the client never
 * declares a change "safe".
 */
function weakensProtection(current: UserSettings, next: UserSettings): boolean {
  if (next.dailyLimit > current.dailyLimit) return true;
  if (next.passkeyThreshold > current.passkeyThreshold) return true;
  if (next.socialPayLimit > current.socialPayLimit) return true;
  if (next.xReplies && !current.xReplies) return true;
  if (Boolean(next.telegramBot) && !Boolean(current.telegramBot)) return true;
  if (Boolean(current.applyLimitsInternal) && !Boolean(next.applyLimitsInternal)) return true;
  if (getEffectiveSocialLimit(next, "x") > getEffectiveSocialLimit(current, "x")) return true;
  if (getEffectiveSocialLimit(next, "telegram") > getEffectiveSocialLimit(current, "telegram")) return true;
  if (
    (next.telegramDailyLimit ?? DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS) >
    (current.telegramDailyLimit ?? DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS)
  ) {
    return true;
  }
  if (
    (next.telegramRequireWebApprovalAbove ?? DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS) >
    (current.telegramRequireWebApprovalAbove ?? DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS)
  ) {
    return true;
  }
  // Disabling App Lock or stretching its inactivity window exposes the app-entry gate, so a stolen
  // session cannot do it silently: it always requires step-up verification.
  if (Boolean(current.appLockEnabled ?? true) && !Boolean(next.appLockEnabled ?? true)) return true;
  if ((next.appLockTimeoutMinutes ?? 30) > (current.appLockTimeoutMinutes ?? 30)) return true;
  return false;
}

export type SettingsUpdate =
  | { ok: true; settings: UserSettings }
  | { ok: false; reason: "invalid" | "x_not_linked" | "telegram_not_linked" }
  | ({ ok: false } & ApprovalFailure);

export async function updateSettings(
  db: Database,
  p: {
    userId: string;
    next: UserSettings;
    approval?: Approval;
    rp: StepUpRp;
    now?: Date;
    /**
     * True when the request already carried a consumed 2FA step-up token. A completed two-factor
     * challenge is the stronger proof of possession, so it stands in for the legacy passkey/password
     * grant, otherwise a 2FA user would be prompted twice for one save.
     */
    mfaVerified?: boolean;
  },
): Promise<SettingsUpdate> {
  const { next } = p;
  const current = await getSettings(db, p.userId);

  const xReplyLimit = next.xReplyLimit === undefined ? (current.xReplyLimit ?? null) : next.xReplyLimit;
  const telegramPerTxLimit =
    next.telegramPerTxLimit === undefined ? (current.telegramPerTxLimit ?? null) : next.telegramPerTxLimit;
  const telegramDailyLimit =
    next.telegramDailyLimit ?? current.telegramDailyLimit ?? DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS;
  const telegramRequireWebApprovalAbove =
    next.telegramRequireWebApprovalAbove ??
    current.telegramRequireWebApprovalAbove ??
    DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS;
  const resolvedNext: UserSettings = {
    ...next,
    applyLimitsInternal: Boolean(next.applyLimitsInternal),
    xReplyLimit,
    telegramBot: next.telegramBot ?? Boolean(current.telegramBot),
    telegramBotFrom: current.telegramBotFrom ?? null,
    telegramPerTxLimit,
    telegramDailyLimit,
    telegramRequireWebApprovalAbove,
    selectedNetworkMode: parseNetworkMode(next.selectedNetworkMode ?? current.selectedNetworkMode),
    appLockEnabled: next.appLockEnabled ?? Boolean(current.appLockEnabled ?? true),
    appLockTimeoutMinutes: next.appLockTimeoutMinutes ?? current.appLockTimeoutMinutes ?? 30,
    showPublicPendingOnX: next.showPublicPendingOnX ?? Boolean(current.showPublicPendingOnX ?? true),
  };

  // Bounds: every cap stays inside [0, dailyLimit] (telegram's rolling/web-approval knobs inside the
  // testnet ceiling). Zod already refused malformed input; this rejects the numeric bypass attempts,
  // negatives, absurd sizes, and caps above the daily limit. Zero is allowed: it blocks, never bypasses.
  if (
    resolvedNext.dailyLimit < 0n ||
    resolvedNext.dailyLimit > MAX_DAILY_LIMIT_UNITS ||
    resolvedNext.passkeyThreshold < 0n ||
    resolvedNext.passkeyThreshold > resolvedNext.dailyLimit ||
    resolvedNext.socialPayLimit < 0n ||
    resolvedNext.socialPayLimit > resolvedNext.dailyLimit ||
    resolvedNext.socialPayLimit > MAX_DAILY_LIMIT_UNITS ||
    (resolvedNext.xReplyLimit !== undefined &&
      resolvedNext.xReplyLimit !== null &&
      (resolvedNext.xReplyLimit < 0n || resolvedNext.xReplyLimit > resolvedNext.dailyLimit)) ||
    (telegramPerTxLimit !== null &&
      (telegramPerTxLimit < 0n ||
        telegramPerTxLimit > resolvedNext.dailyLimit ||
        telegramPerTxLimit > telegramDailyLimit)) ||
    telegramDailyLimit < 0n ||
    telegramDailyLimit > MAX_DAILY_LIMIT_UNITS ||
    telegramRequireWebApprovalAbove < 0n ||
    telegramRequireWebApprovalAbove > MAX_DAILY_LIMIT_UNITS ||
    ![30, 60, 120, 300].includes(resolvedNext.appLockTimeoutMinutes ?? 30)
  ) {
    return { ok: false, reason: "invalid" };
  }

  // X replies pay from the linked X account, so there must be one to switch them on.
  if (resolvedNext.xReplies && !current.xReplies) {
    const [linked] = await db
      .select({ id: identities.id })
      .from(identities)
      .where(and(eq(identities.userId, p.userId), eq(identities.platform, "x"), isNull(identities.unlinkedAt)));
    if (!linked) return { ok: false, reason: "x_not_linked" };
  }
  // Telegram bot payments pay from the linked Telegram account, so there must be one to switch them on.
  if (resolvedNext.telegramBot && !current.telegramBot) {
    const [linked] = await db
      .select({ id: identities.id })
      .from(identities)
      .where(and(eq(identities.userId, p.userId), eq(identities.platform, "telegram"), isNull(identities.unlinkedAt)));
    if (!linked) return { ok: false, reason: "telegram_not_linked" };
  }

  const needsApproval = weakensProtection(current, resolvedNext);
  if (needsApproval && !p.mfaVerified) {
    const approved = await verifyApproval(db, {
      userId: p.userId,
      action: {
        type: "settings",
        dailyLimitUnits: resolvedNext.dailyLimit,
        passkeyThresholdUnits: resolvedNext.passkeyThreshold,
        socialPayLimitUnits: resolvedNext.socialPayLimit,
        xReplies: resolvedNext.xReplies,
        applyLimitsInternal: Boolean(resolvedNext.applyLimitsInternal),
        xReplyLimitUnits: resolvedNext.xReplyLimit ?? null,
        telegramBot: resolvedNext.telegramBot,
        telegramPerTxLimitUnits: resolvedNext.telegramPerTxLimit ?? null,
        telegramDailyLimitUnits: resolvedNext.telegramDailyLimit,
        telegramRequireWebApprovalAboveUnits: resolvedNext.telegramRequireWebApprovalAbove,
        appLockEnabled: Boolean(resolvedNext.appLockEnabled !== false),
        appLockTimeoutMinutes: (resolvedNext.appLockTimeoutMinutes ?? 30) as 30 | 60 | 120 | 300,
      },
      approval: p.approval ?? {},
      rp: p.rp,
      now: p.now,
    });
    if (!approved.ok) return approved;
  }

  const values = {
    dailyLimitUnits: resolvedNext.dailyLimit,
    passkeyThresholdUnits: resolvedNext.passkeyThreshold,
    socialPayLimitUnits: resolvedNext.socialPayLimit,
    applyLimitsInternal: Boolean(resolvedNext.applyLimitsInternal),
    xReplyLimitUnits: resolvedNext.xReplyLimit ?? null,
    telegramPerTxLimitUnits: resolvedNext.telegramPerTxLimit ?? null,
    telegramDailyLimitUnits: resolvedNext.telegramDailyLimit,
    telegramRequireWebApprovalAboveUnits: resolvedNext.telegramRequireWebApprovalAbove,
    selectedNetworkMode: parseNetworkMode(resolvedNext.selectedNetworkMode),
    appLockEnabled: Boolean(resolvedNext.appLockEnabled ?? true),
    appLockTimeoutMinutes: resolvedNext.appLockTimeoutMinutes ?? 30,
    showPublicPendingOnX: Boolean(resolvedNext.showPublicPendingOnX ?? true),
  };
  // Switching X replies or Telegram bot on starts from now, so earlier messages never pay; staying on keeps the start.
  const xRepliesFrom = resolvedNext.xReplies ? (current.xReplies ? undefined : (p.now ?? new Date())) : null;
  const telegramBotFrom = resolvedNext.telegramBot ? (current.telegramBot ? undefined : (p.now ?? new Date())) : null;

  const auditChanges = changed(current, resolvedNext)
    ? {
        ...(resolvedNext.dailyLimit !== current.dailyLimit
          ? { dailyLimitUnits: { from: current.dailyLimit.toString(), to: resolvedNext.dailyLimit.toString() } }
          : {}),
        ...(resolvedNext.passkeyThreshold !== current.passkeyThreshold
          ? {
              passkeyThresholdUnits: {
                from: current.passkeyThreshold.toString(),
                to: resolvedNext.passkeyThreshold.toString(),
              },
            }
          : {}),
        ...(resolvedNext.socialPayLimit !== current.socialPayLimit
          ? {
              socialPayLimitUnits: {
                from: current.socialPayLimit.toString(),
                to: resolvedNext.socialPayLimit.toString(),
              },
            }
          : {}),
        ...(resolvedNext.xReplies !== current.xReplies
          ? { xReplies: { from: current.xReplies, to: resolvedNext.xReplies } }
          : {}),
        ...(Boolean(resolvedNext.applyLimitsInternal) !== Boolean(current.applyLimitsInternal)
          ? {
              applyLimitsInternal: {
                from: Boolean(current.applyLimitsInternal),
                to: Boolean(resolvedNext.applyLimitsInternal),
              },
            }
          : {}),
        ...(normOverride(resolvedNext.xReplyLimit) !== normOverride(current.xReplyLimit)
          ? {
              xReplyLimitUnits: {
                from: normOverride(current.xReplyLimit)?.toString() ?? null,
                to: normOverride(resolvedNext.xReplyLimit)?.toString() ?? null,
              },
            }
          : {}),
        ...(Boolean(resolvedNext.telegramBot) !== Boolean(current.telegramBot)
          ? { telegramBot: { from: Boolean(current.telegramBot), to: Boolean(resolvedNext.telegramBot) } }
          : {}),
        ...(normOverride(resolvedNext.telegramPerTxLimit) !== normOverride(current.telegramPerTxLimit)
          ? {
              telegramPerTxLimitUnits: {
                from: normOverride(current.telegramPerTxLimit)?.toString() ?? null,
                to: normOverride(resolvedNext.telegramPerTxLimit)?.toString() ?? null,
              },
            }
          : {}),
        ...((resolvedNext.telegramDailyLimit ?? DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS) !==
        (current.telegramDailyLimit ?? DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS)
          ? {
              telegramDailyLimitUnits: {
                from: (current.telegramDailyLimit ?? DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS).toString(),
                to: (resolvedNext.telegramDailyLimit ?? DEFAULT_TELEGRAM_DAILY_LIMIT_UNITS).toString(),
              },
            }
          : {}),
        ...((resolvedNext.telegramRequireWebApprovalAbove ?? DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS) !==
        (current.telegramRequireWebApprovalAbove ?? DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS)
          ? {
              telegramRequireWebApprovalAboveUnits: {
                from: (current.telegramRequireWebApprovalAbove ?? DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS).toString(),
                to: (resolvedNext.telegramRequireWebApprovalAbove ?? DEFAULT_TELEGRAM_WEB_APPROVAL_UNITS).toString(),
              },
            }
          : {}),
        ...(Boolean(resolvedNext.appLockEnabled ?? true) !== Boolean(current.appLockEnabled ?? true)
          ? {
              appLockEnabled: {
                from: Boolean(current.appLockEnabled ?? true),
                to: Boolean(resolvedNext.appLockEnabled ?? true),
              },
            }
          : {}),
        ...((resolvedNext.appLockTimeoutMinutes ?? 30) !== (current.appLockTimeoutMinutes ?? 30)
          ? {
              appLockTimeoutMinutes: {
                from: String(current.appLockTimeoutMinutes ?? 30),
                to: String(resolvedNext.appLockTimeoutMinutes ?? 30),
              },
            }
          : {}),
      }
    : null;

  await db.transaction(async (tx) => {
    await tx
      .insert(settings)
      .values({
        userId: p.userId,
        ...values,
        xRepliesFrom: xRepliesFrom ?? null,
        telegramBotFrom: telegramBotFrom ?? null,
      })
      .onConflictDoUpdate({
        target: settings.userId,
        set: {
          ...values,
          ...(xRepliesFrom === undefined ? {} : { xRepliesFrom }),
          ...(telegramBotFrom === undefined ? {} : { telegramBotFrom }),
        },
      });
    if (auditChanges) {
      await tx.insert(settingsAudit).values({ userId: p.userId, changes: auditChanges, approved: needsApproval });
    }
  });

  return {
    ok: true,
    settings: {
      ...resolvedNext,
      telegramBotFrom: telegramBotFrom === undefined ? current.telegramBotFrom ?? null : telegramBotFrom,
    },
  };
}
