import { eq } from "drizzle-orm";
import { connection } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/db/client";
import { wallets } from "@/db/schema";
import { mockMode } from "@/lib/api/mocks";
import type { WalletProvisionRail } from "@/lib/api/contract";
import { mockResponse } from "@/lib/http";
import { requireUserAllowingSetup } from "@/lib/session";
import { mainnetBetaGateRequired } from "@/lib/beta-access";
import { limitRequest } from "@/lib/rate-limit";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { circleBlockchainForMode } from "@/lib/chain";
import { circleWalletProvider } from "@/lib/circle";
import { isWalletEnvironmentConfigured } from "@/lib/env";
import { ensureWallet, LegacyScaWalletError } from "@/lib/wallets";
import { describeWalletSyncError } from "@/lib/wallet-sync-error";
import type { NetworkMode } from "@/lib/network-mode";
import { log } from "@/lib/log";

export const maxDuration = 20;

/**
 * POST /api/wallet/provision: idempotently provisions both rails at once - the testnet rail
 * (Arc Testnet via Circle) and the mainnet rail (Base via CDP). Provisioning is per-network-mode
 * idempotent: a user gets exactly one wallet row per mode however often this is called.
 * Response: `walletProvisionResponse`.
 */
export async function POST(request: Request) {
  await connection();
  if (mockMode()) {
    const cookieStore = await cookies();
    const sessionCookie = cookieStore.get("fazer_mock_session")?.value;
    if (!sessionCookie || sessionCookie === "signed-out") {
      return mockResponse({
        status: 401,
        body: { error: { code: "UNAUTHORIZED", message: "Sign in to continue" } },
      });
    }
    return mockResponse({
      status: 200,
      body: {
        ready: true,
        rails: {
          testnet: { status: "ready", blockchain: "ARC-TESTNET", alreadyExisted: false },
          mainnet: { status: "ready", blockchain: "BASE", alreadyExisted: false },
        },
      },
    });
  }

  const user = await requireUserAllowingSetup();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`wallet-provision:${user.id}`, 12);
  if (limited) return limited;

  const database = db();
  const lockBlock = await requireAppLockReadAccess(database, request, user.id);
  if (lockBlock) return lockBlock;

  const userId = user.id;
  const [existingRows, mainnetLocked] = await Promise.all([
    database
      .select({ networkMode: wallets.networkMode, blockchain: wallets.blockchain })
      .from(wallets)
      .where(eq(wallets.userId, userId)),
    // Private beta: mainnet provisioning stays locked until an invite code passes, while the
    // testnet rail provisions for everyone so onboarding works without one.
    mainnetBetaGateRequired(database, user),
  ]);
  const existingModes = new Set<NetworkMode>(existingRows.map((r) => r.networkMode));
  const existingBlockchainByMode = new Map<NetworkMode, string>(
    existingRows.map((r) => [r.networkMode, r.blockchain]),
  );

  async function provisionRail(mode: NetworkMode): Promise<WalletProvisionRail> {
    const expectedBlockchain = circleBlockchainForMode(mode);
    const alreadyExisted = existingModes.has(mode);
    if (mode === "mainnet" && mainnetLocked) {
      // Not a failure: the rail unlocks the moment the user redeems a beta code, and onboarding
      // must not treat it as broken or retry it.
      return { status: "locked", blockchain: expectedBlockchain, alreadyExisted };
    }
    if (!isWalletEnvironmentConfigured(mode)) {
      return {
        status: "failed",
        blockchain: expectedBlockchain,
        alreadyExisted,
        error:
          mode === "mainnet"
            ? "Base wallet service is not configured."
            : "Arc Testnet wallet service is not configured.",
      };
    }
    try {
      await ensureWallet(database, userId, circleWalletProvider, {
        networkMode: mode,
        failOpenValidationOnUpstreamError: true,
      });
      const stored = existingBlockchainByMode.get(mode);
      const blockchain =
        stored === "ARC" || stored === "ARC-TESTNET" || stored === "BASE" ? stored : expectedBlockchain;
      return { status: "ready", blockchain, alreadyExisted };
    } catch (err) {
      log.warn("[wallet-provision] rail failed", {
        userId,
        mode,
        ...describeWalletSyncError(err),
      });
      if (err instanceof LegacyScaWalletError) {
        return { status: "failed", blockchain: expectedBlockchain, alreadyExisted, error: err.message };
      }
      return {
        status: "failed",
        blockchain: expectedBlockchain,
        alreadyExisted,
        error:
          mode === "mainnet"
            ? "Couldn't set up your Base wallet. Try again."
            : "Couldn't set up your Arc Testnet wallet. Try again.",
      };
    }
  }

  const [testnet, mainnet] = await Promise.all([provisionRail("testnet"), provisionRail("mainnet")]);
  return Response.json({
    // A locked mainnet rail never blocks readiness: the user can use every testnet feature now
    // and unlock mainnet later from Settings.
    ready: testnet.status === "ready" && (mainnet.status === "ready" || mainnet.status === "locked"),
    rails: { testnet, mainnet },
  });
}
