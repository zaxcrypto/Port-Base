import { connection } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { profiles, settings } from "@/db/schema";
import {
  evaluateAppLockAccess,
  getAppLockMethods,
  getAppLockPreferences,
  getAppLockServerState,
  isAppLockArmed,
  readAppLockCookie,
  verifyAppLockCookie,
} from "@/lib/app-lock";
import { lazyCircleWalletProvider } from "@/lib/circle-lazy";
import { respondWithEtag } from "@/lib/etag";
import { NETWORK_MODE_HEADER, networkModeFromRequest, parseNetworkMode } from "@/lib/network-mode";
import { resolveRuntimeDefaultNetworkMode } from "@/lib/runtime-config";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import { usdcReader } from "@/lib/services";
import { walletResponseFor } from "@/lib/wallets";

export const maxDuration = 10;

export interface ExtensionSyncWalletSnapshot {
  address: string;
  blockchain: string;
  totalUsdc: string;
  defaultChain: string;
  balancesByChain: Record<string, number>;
}

export interface ExtensionSyncResponse {
  auth: {
    authenticated: boolean;
    userId: string | null;
    handle: string | null;
    email: string | null;
  };
  appLock: {
    locked: boolean;
  };
  networkMode: "mainnet" | "testnet";
  wallet: ExtensionSyncWalletSnapshot | null;
  vapidPublicKey: string | null;
}

/**
 * GET /api/extension/sync
 * Consolidated single-round-trip sync snapshot (auth, App Lock status, persisted networkMode, and
 * active mode wallet balance) with weak ETag / 304 Not Modified support for extension scaling.
 */
export async function GET(request: Request) {
  await connection();

  const authSession = await requireAuthSessionAllowUnverifiedMfa();
  if (authSession instanceof Response) {
    const anonLimited = await limitRequest(`ext-sync-anon:${clientIp(request.headers)}`, 60);
    if (anonLimited) return anonLimited;
    const signedOut: ExtensionSyncResponse = {
      auth: { authenticated: false, userId: null, handle: null, email: null },
      appLock: { locked: false },
      networkMode: "mainnet",
      wallet: null,
      vapidPublicKey: null,
    };
    return respondWithEtag(request, signedOut);
  }

  const user = authSession.user;
  const limited = await limitRequest(`ext-sync:${user.id}`, 120);
  if (limited) return limited;

  const authGateLocked =
    (authSession.session as { mfaVerified?: boolean }).mfaVerified === false ||
    (authSession.session as { twoStepVerified?: boolean }).twoStepVerified === false;

  const database = db();
  const [[profileRow], [settingsRow], prefs, lockState, lockMethods] = await Promise.all([
    database.select({ username: profiles.username }).from(profiles).where(eq(profiles.userId, user.id)).limit(1),
    database
      .select({ selectedNetworkMode: settings.selectedNetworkMode })
      .from(settings)
      .where(eq(settings.userId, user.id))
      .limit(1),
    getAppLockPreferences(database, user.id),
    getAppLockServerState(database, user.id),
    getAppLockMethods(database, user.id),
  ]);

  // App Lock is server-authoritative here exactly as in /api/security/app-lock/status: engaged only
  // when the feature is on and the account holds any unlock credential, and unlocked only with a valid cookie
  // minted after the last force-lock. While locked the sync snapshot carries no wallet data at all.
  const lockArmed = isAppLockArmed(prefs.enabled, lockMethods);
  const proof = verifyAppLockCookie(readAppLockCookie(request), user.id);
  const verdict = evaluateAppLockAccess({
    proof,
    lockedAt: lockState?.lockedAt ?? null,
    lastActivityAt: lockState?.lastActivityAt ?? null,
    timeoutMinutes: prefs.timeoutMinutes,
    nowMs: Date.now(),
  });
  const locked = authGateLocked || (lockArmed && !verdict.unlocked);

  // A missing settings row means the user never chose a network environment: they follow the
  // runtime default an admin can steer from /admin, exactly as /api/me and getSettings resolve it.
  const effectiveMode = request.headers.has(NETWORK_MODE_HEADER)
    ? networkModeFromRequest(request)
    : settingsRow?.selectedNetworkMode
      ? parseNetworkMode(settingsRow.selectedNetworkMode)
      : await resolveRuntimeDefaultNetworkMode(database);

  let wallet: ExtensionSyncWalletSnapshot | null = null;
  if (!locked) {
    try {
      const walletData = await walletResponseFor(db(), user.id, lazyCircleWalletProvider, usdcReader(effectiveMode), {
        networkMode: effectiveMode,
      });
      const totalNumeric = Number(walletData.wallet.balance);
      wallet = {
        address: walletData.wallet.address,
        blockchain: walletData.wallet.blockchain,
        totalUsdc: walletData.wallet.balance,
        defaultChain: "arc",
        balancesByChain: {
          arc: Number.isFinite(totalNumeric) ? totalNumeric : 0,
        },
      };
    } catch {
      wallet = null;
    }
  }

  const payload: ExtensionSyncResponse = {
    auth: {
      authenticated: true,
      userId: user.id,
      handle: profileRow?.username ?? null,
      email: user.email ?? null,
    },
    appLock: { locked },
    networkMode: effectiveMode,
    wallet,
    vapidPublicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null,
  };

  return respondWithEtag(request, payload);
}
