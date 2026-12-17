export const maxDuration = 10;

import { connection } from "next/server";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { settings } from "@/db/schema";
import { networkModeRequest, networkModeResponse } from "@/lib/api/contract";
import { isCdpConfigured } from "@/lib/cdp";
import { circleWalletProvider } from "@/lib/circle";
import { getCircleEnvironmentConfig } from "@/lib/env";
import { apiError, badRequest, guarded } from "@/lib/http";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireMainnetBetaAccess } from "@/lib/beta-access";
import { defaultNetworkMode, parseNetworkMode } from "@/lib/network-mode";
import { mockMode } from "@/lib/mock-mode";
import { mockResponse } from "@/lib/http";
import { resolveRuntimeDefaultNetworkMode } from "@/lib/runtime-config";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { ensureWallet } from "@/lib/wallets";

/**
 * GET/PUT /api/settings/network-mode
 * The user's deliberate cryptographic environment. Server-side social automation reads this stored
 * value because webhooks and cron passes have no browser localStorage context. Testnet wallet creation
 * happens only here, when testnet is first selected.
 */
export async function GET(request: Request) {
  return guarded("settings/network-mode:get", async () => {
    await connection();
    if (mockMode()) {
      // TEMPORARY DUMMY: the mock toggle persists per browser in a cookie so local UI iteration
      // can exercise both modes, mirroring the real settings row a signed-in user would carry.
      const stored = (await cookies()).get("fazer_mock_network_mode")?.value;
      return mockResponse({
        status: 200,
        body: { networkMode: stored === "mainnet" || stored === "testnet" ? stored : defaultNetworkMode() },
      });
    }
    const user = await requireUser();
    if (user instanceof Response) return user;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;
    const limited = await limitRequest(`network-mode-read:${user.id}`, 120);
    if (limited) return limited;
    const database = db();
    const [row] = await database
      .select({ selectedNetworkMode: settings.selectedNetworkMode })
      .from(settings)
      .where(eq(settings.userId, user.id));
    // No row means the user never explicitly chose: resolve the runtime default an admin steers
    // from /admin rather than freezing the build-time env fallback here.
    const networkMode = row?.selectedNetworkMode
      ? parseNetworkMode(row.selectedNetworkMode)
      : await resolveRuntimeDefaultNetworkMode(database);
    return Response.json(networkModeResponse.parse({ networkMode }));
  });
}

export async function PUT(request: Request) {
  return guarded("settings/network-mode:put", async () => {
    await connection();
    if (mockMode()) {
      // TEMPORARY DUMMY: accept the toggle and persist it in the mock cookie; the real route's
      // beta gate, capability preflight and provisioning are backend concerns the local UI
      // fixtures intentionally skip.
      const parsed = networkModeRequest.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return badRequest(parsed.error);
      const response = mockResponse({ status: 200, body: { networkMode: parsed.data.networkMode } });
      response.headers.append(
        "Set-Cookie",
        `fazer_mock_network_mode=${parsed.data.networkMode}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`
      );
      return response;
    }
    const user = await requireUser();
    if (user instanceof Response) return user;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;
    const limited = await limitRequest(`network-mode:${user.id}`, 30);
    if (limited) return limited;
    const parsed = networkModeRequest.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);
    const mode = parsed.data.networkMode;
    const database = db();
    const [current] = await database.select().from(settings).where(eq(settings.userId, user.id)).limit(1);
    const values = current
      ? {
        dailyLimitUnits: current.dailyLimitUnits,
        passkeyThresholdUnits: current.passkeyThresholdUnits,
        socialPayLimitUnits: current.socialPayLimitUnits,
        applyLimitsInternal: current.applyLimitsInternal,
        xReplyLimitUnits: current.xReplyLimitUnits,
        telegramPerTxLimitUnits: current.telegramPerTxLimitUnits,
        telegramDailyLimitUnits: current.telegramDailyLimitUnits,
        telegramRequireWebApprovalAboveUnits: current.telegramRequireWebApprovalAboveUnits,
      }
      : {
        dailyLimitUnits: DEFAULT_SETTINGS.dailyLimit,
        passkeyThresholdUnits: DEFAULT_SETTINGS.passkeyThreshold,
        socialPayLimitUnits: DEFAULT_SETTINGS.socialPayLimit,
        applyLimitsInternal: false,
        telegramDailyLimitUnits: DEFAULT_SETTINGS.telegramDailyLimit ?? 100_000_000n,
        telegramRequireWebApprovalAboveUnits: DEFAULT_SETTINGS.telegramRequireWebApprovalAbove ?? 50_000_000n,
      };
    if (mode === "mainnet") {
      // The private beta gate hard-enforces here: testnet is open to everyone, but the mainnet
      // switch answers 403 until an invite code passes, so the client can open the code wizard.
      const betaBlock = await requireMainnetBetaAccess(database, user);
      if (betaBlock) return betaBlock;
    }
    // The capability preflight must match what provisioning actually uses per mode: testnet
    // wallets are Circle W3S, but mainnet wallets are CDP smart accounts that never touch
    // Circle. Preflighting Circle for mainnet demanded CIRCLE_LIVE_* credentials the
    // architecture no longer uses, which 503'd every mainnet switch before the working CDP
    // path was even reached.
    if (mode === "mainnet") {
      if (!isCdpConfigured()) {
        return apiError(503, "SERVICE_UNAVAILABLE", "Mainnet wallets are not configured on this deployment yet.");
      }
    } else {
      try {
        getCircleEnvironmentConfig(mode);
      } catch (error) {
        return apiError(
          503,
          "SERVICE_UNAVAILABLE",
          error instanceof Error ? error.message : `Circle ${mode} configuration is missing`,
        );
      }
    }
    // An existing wallet only revalidates against Circle here, so a transient upstream blip
    // must never wedge the mode toggle itself - validation is best-effort, while first-time
    // provisioning (no row yet) stays strictly fail-closed. Mainnet provisioning happens here
    // too: beta users never received a mainnet wallet during onboarding, so the first approved
    // switch creates it before the mode flips.
    await ensureWallet(database, user.id, circleWalletProvider, {
      networkMode: mode,
      failOpenValidationOnUpstreamError: true,
    });
    await database
      .insert(settings)
      .values({ userId: user.id, ...values, selectedNetworkMode: mode })
      .onConflictDoUpdate({ target: settings.userId, set: { selectedNetworkMode: mode } });
    return Response.json(networkModeResponse.parse({ networkMode: mode }));
  });
}

