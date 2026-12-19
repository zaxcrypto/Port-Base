export const maxDuration = 10;

import { and, eq, isNull } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "@/db/client";
import { identities } from "@/db/schema";
import { settingsUpdateRequest, type SettingsResponse } from "@/lib/api/contract";
import { MOCK, mockMode, mockUpdateSettings } from "@/lib/api/mocks";
import { approvalErrorResponse } from "@/lib/approval-errors";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { authEnv } from "@/lib/auth";
import { formatUsdc, parseUsdc } from "@/lib/chain";
import { apiError, badRequest, mockResponse, guarded } from "@/lib/http";
import { linkedIdentity } from "@/lib/identities";
import { getTwoFactorPolicy, requireTwoFactorStepUp } from "@/lib/mfa";
import { defaultNetworkMode, networkModeFromRequest } from "@/lib/network-mode";
import { invalidateXProfilePublicCacheSafe } from "@/lib/x-profile-cache";
import { getTodaySpentUnits } from "@/lib/outbound-spend";
import { requireUser } from "@/lib/session";
import { getSettings, updateSettings, type UserSettings } from "@/lib/settings";
import { stepUpRp } from "@/lib/step-up";
import { limitRequest } from "@/lib/rate-limit";
import { telegramBotUsername } from "@/lib/telegram";
import { xBotEnv } from "@/lib/x-bot";

/** The bot's X username when pay from X replies is set up here. A half-finished setup counts as none. */
function xBot(): string | null {
  try {
    return xBotEnv()?.X_BOT_USERNAME ?? null;
  } catch {
    return null;
  }
}

async function linkedPlatforms(userId: string): Promise<{ xLinked: boolean; telegramLinked: boolean }> {
  const rows = await db()
    .select({ platform: identities.platform })
    .from(identities)
    .where(and(eq(identities.userId, userId), isNull(identities.unlinkedAt)));
  return {
    xLinked: rows.some((r) => r.platform === "x"),
    telegramLinked: rows.some((r) => r.platform === "telegram"),
  };
}

const toBody = (
  s: UserSettings,
  spentUnits = 0n,
  links?: { xLinked: boolean; telegramLinked: boolean },
  twoFactorEnabled = false,
): SettingsResponse => ({
  settings: {
    selectedNetworkMode: s.selectedNetworkMode ?? defaultNetworkMode(),
    dailyLimit: formatUsdc(s.dailyLimit),
    passkeyThreshold: formatUsdc(s.passkeyThreshold),
    socialPayLimit: formatUsdc(s.socialPayLimit),
    xReplies: s.xReplies,
    applyLimitsInternal: Boolean(s.applyLimitsInternal),
    ...(s.xReplyLimit !== undefined && s.xReplyLimit !== null ? { xReplyLimit: formatUsdc(s.xReplyLimit) } : {}),
    telegramBot: Boolean(s.telegramBot),
    ...(s.telegramPerTxLimit !== undefined && s.telegramPerTxLimit !== null
      ? { telegramPerTxLimit: formatUsdc(s.telegramPerTxLimit) }
      : {}),
    ...(s.telegramDailyLimit !== undefined ? { telegramDailyLimit: formatUsdc(s.telegramDailyLimit) } : {}),
    ...(s.telegramRequireWebApprovalAbove !== undefined
      ? { telegramRequireWebApprovalAbove: formatUsdc(s.telegramRequireWebApprovalAbove) }
      : {}),
    appLockEnabled: s.appLockEnabled !== false,
    showPublicPendingOnX: s.showPublicPendingOnX !== false,
    appLockTimeoutMinutes: (s.appLockTimeoutMinutes === 60 || s.appLockTimeoutMinutes === 120 || s.appLockTimeoutMinutes === 300
      ? s.appLockTimeoutMinutes
      : 30) as 30 | 60 | 120 | 300,
  },
  xBot: xBot(),
  telegramBotUsername: telegramBotUsername(),
  ...(links ? { xLinked: links.xLinked, telegramLinked: links.telegramLinked } : {}),
  twoFactorEnabled,
  spentToday: formatUsdc(spentUnits),
});

/** The signed-in user's security settings. Response: `settingsResponse`. */
async function handleGet(request: Request) {
  await connection();
  if (mockMode()) {
    return mockResponse({ status: 200, body: { ...MOCK.settings, xLinked: true, telegramLinked: true } });
  }

  const user = await requireUser();
  if (user instanceof Response) return user;
  const [lockBlock, limited] = await Promise.all([
    requireAppLockReadAccess(db(), request, user.id),
    limitRequest(`settings-read:${user.id}`, 60),
  ]);
  if (lockBlock) return lockBlock;
  if (limited) return limited;
  const [current, spentUnits, links, twoFactor] = await Promise.all([
    getSettings(db(), user.id),
    getTodaySpentUnits(db(), user.id, new Date(), networkModeFromRequest(request)),
    linkedPlatforms(user.id),
    getTwoFactorPolicy(db(), user.id),
  ]);
  return Response.json(toBody(current, spentUnits, links, twoFactor.enabled));
}

/** Replace the settings. Body: `settingsUpdateRequest`. Response: `settingsResponse`. */
async function handlePut(request: Request) {
  const mocked = mockMode();
  const user = mocked ? null : await requireUser();
  if (user instanceof Response) return user;
  if (user) {
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;
    const limited = await limitRequest(`settings-write:${user.id}`, 20);
    if (limited) return limited;
  }

  const raw = await request.json().catch(() => null);
  const parsed = settingsUpdateRequest.safeParse(raw);
  if (!parsed.success) return badRequest(parsed.error);
  if (mocked || !user) return mockResponse(mockUpdateSettings(parsed.data));

  // External-app send channels (X replies & Telegram bot /send) are permanently disabled:
  // all outbound payments must occur inside fazer.pro behind authenticated session + step-up auth.
  if (parsed.data.xReplies === true || parsed.data.telegramBot === true) {
    return apiError(
      403,
      "BAD_REQUEST",
      "External X reply and Telegram bot sends have been removed. Send USDC securely inside fazer.pro.",
    );
  }
  const twoFactor = await getTwoFactorPolicy(db(), user.id);

  const mfaBlocked = await requireTwoFactorStepUp(request, {
    userId: user.id,
    actionScope: "settings",
    bodyStepUpToken: typeof (raw as { stepUpToken?: unknown } | null)?.stepUpToken === "string"
      ? (raw as { stepUpToken: string }).stepUpToken
      : undefined,
  });
  if (mfaBlocked) return mfaBlocked;
  const { passkeyAssertion, password, ...rest } = parsed.data;
  const current = await getSettings(db(), user.id);

  const result = await updateSettings(db(), {
    userId: user.id,
    next: {
      selectedNetworkMode: current.selectedNetworkMode ?? defaultNetworkMode(),
      dailyLimit: parseUsdc(rest.dailyLimit),
      // Deprecated: every transfer a person initiates authenticates (no "above $X" bypass), so the
      // stored threshold is pinned to 0 and any client-sent value is ignored, never re-enabling it.
      passkeyThreshold: 0n,
      socialPayLimit: rest.socialPayLimit !== undefined ? parseUsdc(rest.socialPayLimit) : current.socialPayLimit,
      xReplies: false,
      applyLimitsInternal: rest.applyLimitsInternal ?? Boolean(current.applyLimitsInternal),
      xReplyLimit:
        rest.xReplyLimit === undefined ? current.xReplyLimit : rest.xReplyLimit === null ? null : parseUsdc(rest.xReplyLimit),
      telegramBot: false,
      telegramPerTxLimit:
        rest.telegramPerTxLimit === undefined
          ? current.telegramPerTxLimit
          : rest.telegramPerTxLimit === null
            ? null
            : parseUsdc(rest.telegramPerTxLimit),
      telegramDailyLimit:
        rest.telegramDailyLimit !== undefined ? parseUsdc(rest.telegramDailyLimit) : current.telegramDailyLimit,
      telegramRequireWebApprovalAbove:
        rest.telegramRequireWebApprovalAbove !== undefined
          ? parseUsdc(rest.telegramRequireWebApprovalAbove)
          : current.telegramRequireWebApprovalAbove,
      appLockEnabled: rest.appLockEnabled ?? Boolean(current.appLockEnabled ?? true),
      appLockTimeoutMinutes: rest.appLockTimeoutMinutes ?? current.appLockTimeoutMinutes ?? 30,
      showPublicPendingOnX: rest.showPublicPendingOnX ?? Boolean(current.showPublicPendingOnX ?? true),
    },
    approval: { passkeyAssertion, password },
    rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    // With 2FA on, reaching here means a step-up token was consumed, that challenge is the
    // approval itself, so the legacy passkey/password grant must not prompt a second time.
    mfaVerified: twoFactor.enabled,
  });
  if (result.ok) {
    // The public-pending switch changes what the X profile widget may show: refresh its cache.
    if (rest.showPublicPendingOnX !== undefined) {
      const xIdent = await linkedIdentity(db(), user.id, "x").catch(() => null);
      if (xIdent) invalidateXProfilePublicCacheSafe({ handle: xIdent.username, xUserId: xIdent.accountId });
    }
    const [spentUnits, links] = await Promise.all([getTodaySpentUnits(db(), user.id, new Date(), networkModeFromRequest(request)),
      linkedPlatforms(user.id),
    ]);
    return Response.json(toBody(result.settings, spentUnits, links, twoFactor.enabled));
  }
  switch (result.reason) {
    case "invalid":
      return apiError(400, "BAD_REQUEST", "Invalid spending limit values (must be within 0 to 1,000,000 USDC and consistent with daily limits).");
    case "x_not_linked":
      return apiError(409, "CONFLICT", "Link your X account first: X replies pay from it.");
    case "telegram_not_linked":
      return apiError(409, "CONFLICT", "Link your Telegram account first: Telegram Bot commands pay from it.");
    default:
      return approvalErrorResponse(result, "change");
  }
}

export async function GET(request: Request) {
  return guarded("settings", () => handleGet(request));
}

export async function PUT(request: Request) {
  return guarded("settings", () => handlePut(request));
}
