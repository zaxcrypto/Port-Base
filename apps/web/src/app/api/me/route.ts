import { connection } from "next/server";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { settings, userMfaSettings } from "@/db/schema";
import { mockMode } from "@/lib/mock-mode";
import { approvalStatus } from "@/lib/approval-password";
import { mockResponse } from "@/lib/http";
import { getMfaMethods, meMfaSummaryFromRow } from "@/lib/mfa";
import { parseNetworkMode } from "@/lib/network-mode";
import { getOwnProfile } from "@/lib/profiles";
import { requireAuthSessionAllowUnverifiedMfa, toMeResponse } from "@/lib/session";
import { limitRequest } from "@/lib/rate-limit";
import { isAdminUser } from "@/lib/admin";
import { mainnetBetaGateRequired } from "@/lib/beta-access";
import { getRuntimeConfig, isCallAccessAllowed, resolveRuntimeDefaultNetworkMode } from "@/lib/runtime-config";
import { getTwoStepStatus } from "@/lib/two-step";

export const maxDuration = 10;

function noStore(res: Response): Response {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

/** The signed-in user, or 401. Response: `meResponse` in src/lib/api/contract.ts. */
export async function GET() {
  await connection();

  /**
   * NOTE FOR AGENTS & CONTRIBUTORS:
   * TEMPORARY DUMMY AUTH & WALLET STATE FOR LOCAL DEVELOPMENT:
   * In mock mode, we check `fazer_mock_session`. If the user is logged out, we return 401 Unauthorized
   * so they are sent to the initial login and wallet creation flow. When signed in, we return MOCK.me.
   * This allows testing the complete sign-in -> wallet creation -> logout -> sign-in lifecycle locally.
   */
  if (mockMode()) {
    const { MOCK } = await import("@/lib/api/mocks");
    const cookieStore = await cookies();
    const sessionCookie = cookieStore.get("fazer_mock_session")?.value;
    if (sessionCookie !== "setup" && sessionCookie !== "profile" && sessionCookie !== "ready") {
      return noStore(mockResponse({
        status: 401,
        body: { error: { code: "UNAUTHORIZED", message: "Sign in to continue" } },
      }));
    }
    // "setup" = just signed in with the dummy Google step, so the existing /setup flow (wallet ->
    // password -> passkey) runs. "ready" = setup finished. The network mode rides the mock cookie
    // the settings toggle writes, so hydration converges on the demo user's actual pick.
    const modeCookie = cookieStore.get("fazer_mock_network_mode")?.value;
    const mockNetworkMode = modeCookie === "mainnet" || modeCookie === "testnet" ? modeCookie : MOCK.me.selectedNetworkMode;
    if (sessionCookie === "setup") {
      return noStore(mockResponse({ status: 200, body: { ...MOCK.me, security: { password: false, resetAfter: null }, selectedNetworkMode: mockNetworkMode } }));
    }
    if (sessionCookie === "ready") {
      return noStore(mockResponse({
        status: 200,
        body: {
          ...MOCK.me,
          selectedNetworkMode: mockNetworkMode,
          profile: {
            username: "tester",
            displayName: "Test User",
            avatarUrl: "/ai-avatars/grok-bot.svg",
            bio: null,
            discoverable: true,
            isPrivate: false,
          },
        },
      }));
    }
    return noStore(mockResponse({ status: 200, body: { ...MOCK.me, selectedNetworkMode: mockNetworkMode } }));
  }

  const authSession = await requireAuthSessionAllowUnverifiedMfa();
  if (authSession instanceof Response) return noStore(authSession);
  const user = authSession.user;
  const limited = await limitRequest(`me:${user.id}`, 120);
  if (limited) return noStore(limited);

  if ((authSession.session as { mfaVerified?: boolean }).mfaVerified === false) {
    const methods = await getMfaMethods(db(), user.id);
    return Response.json(
      {
        error: { code: "MFA_REQUIRED", message: "Two-factor authentication is required to continue" },
        mfaRequired: true,
        methods,
      },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  if ((authSession.session as { twoStepVerified?: boolean }).twoStepVerified === false) {
    const twoStep = await getTwoStepStatus(db(), user.id);
    return Response.json(
      {
        error: { code: "TWO_STEP_REQUIRED", message: "Two-Step Verification is required to continue" },
        twoStepRequired: true,
        hint: twoStep.hint,
        telegramUsername: twoStep.telegramUsername,
      },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const [betaRequired, approvals, profile, mfaRows, twoStep, modeRows, runtimeConfig] = await Promise.all([
    mainnetBetaGateRequired(db(), user),
    approvalStatus(db(), user.id),
    getOwnProfile(db(), user.id),
    // One userMfaSettings read replaces the old four-query status lookup: the passkey count and
    // PIN flag already come back inside `approvals`, and /api/me never reads recovery codes.
    db()
      .select({
        enabled: userMfaSettings.enabled,
        totpSecretEnc: userMfaSettings.totpSecretEnc,
        totpVerifiedAt: userMfaSettings.totpVerifiedAt,
        securityPasswordHash: userMfaSettings.securityPasswordHash,
        requireInternal2fa: userMfaSettings.requireInternal2fa,
      })
      .from(userMfaSettings)
      .where(eq(userMfaSettings.userId, user.id))
      .limit(1)
      .catch(() => null),
    getTwoStepStatus(db(), user.id).catch(() => null),
    // The account's effective network mode preference rides along with every session bootstrap,
    // so all authenticated surfaces hydrate it into the client store without an extra roundtrip.
    // A missing row means the user never chose: parseNetworkMode then yields the configured default.
    // A failed read omits the field instead, so boot hydration skips rather than guessing.
    db()
      .select({ selectedNetworkMode: settings.selectedNetworkMode })
      .from(settings)
      .where(eq(settings.userId, user.id))
      .limit(1)
      .catch(() => null),
    getRuntimeConfig(db()).catch(() => null),
  ]);
  const runtimeDefaultMode =
    modeRows !== null && !modeRows[0]?.selectedNetworkMode
      ? await resolveRuntimeDefaultNetworkMode(db()).catch(() => null)
      : null;
  const callsEnabled = runtimeConfig ? isCallAccessAllowed(runtimeConfig, isAdminUser(user)) : false;
  const mfaStatus =
    mfaRows === null
      ? null
      : meMfaSummaryFromRow(mfaRows[0], { hasPasskey: approvals.passkeys > 0, hasPin: approvals.pin });
  const body = toMeResponse(user, approvals, profile);
  return Response.json(
    {
      ...body,
      callsEnabled,
      ...(betaRequired ? { betaRequired: true } : {}),
      ...(modeRows !== null
        ? {
            selectedNetworkMode: modeRows[0]?.selectedNetworkMode
              ? parseNetworkMode(modeRows[0].selectedNetworkMode)
              : (runtimeDefaultMode ?? parseNetworkMode(null)),
          }
        : {}),
      security: {
        ...body.security,
        pin: approvals.pin,
        outboundCooldownUntil: approvals.outboundCooldownUntil?.toISOString() ?? null,
        twoFactorEnabled: mfaStatus?.enabled === true,
        twoStepEnabled: twoStep?.enabled === true,
        requireInternal2fa: mfaStatus?.requireInternal2fa === true,
        mfaMethods: mfaStatus
          ? {
              totp: mfaStatus.totpConfigured,
              passkey: mfaStatus.hasPasskey,
              pin: mfaStatus.hasPin,
              password: mfaStatus.hasSecurityPassword,
            }
          : { totp: false, passkey: false, pin: approvals.pin, password: false },
      },
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
