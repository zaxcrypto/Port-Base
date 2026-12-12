import { after, connection, type NextRequest } from "next/server";
import type { Address } from "viem";
import { db } from "@/db/client";
import { linkedClaimRequest, type ClaimResponse, type LinkedClaimableResponse } from "@/lib/api/contract";
import { mockLinkedClaim, mockLinkedClaimable, mockMode } from "@/lib/api/mocks";
import { nudgeClaimSettlement, nudgePendingDeposits, submitAndSettleClaim } from "@/lib/claim-bridge";
import { claimErrorResponse } from "@/lib/claim-errors";
import { circleWalletProvider } from "@/lib/circle";
import { isUsernameBoundPayment, listClaimableEnriched, requestClaim } from "@/lib/claims";
import { formatUsdc, primaryChainIdForMode } from "@/lib/chain";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { claimSignerAccount } from "@/lib/hot-keys";
import { claimPolicy, getEscrowEnvironmentConfig } from "@/lib/env";
import { networkModeFromRequest } from "@/lib/network-mode";
import { ensureUserGoogleIdentity } from "@/lib/google";
import { apiError, badRequest, guarded, mockResponse } from "@/lib/http";
import { linkedIdentities } from "@/lib/identities";
import { lastDirectPayment } from "@/lib/payments";
import { PLATFORM_NAMES, PLATFORMS } from "@/lib/platforms";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireUserAllowingSetup } from "@/lib/session";
import { ensureWallet } from "@/lib/wallets";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";

/**
 * Claiming for the accounts the signed-in user has linked. Linking proved each account with its platform's
 * own sign-in, and payments to a linked account already land in the linking user's wallet, so what was held
 * for it before the link (or sent with password/private escrow protection) claims into that same wallet
 * without signing in on the platform again. A claim to any other address still needs a claim session (`/api/claim`).
 */

async function handleGet(request: NextRequest) {
  await connection();
  if (mockMode()) return mockResponse(mockLinkedClaimable());
  const mode = networkModeFromRequest(request);
  const limited = await limitRequest(`claim-read:${clientIp(request.headers)}`, 60);
  if (limited) return limited;
  const user = await requireUserAllowingSetup();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;

  const database = db();
  await ensureUserGoogleIdentity(database, user.id);
  const accounts = (await linkedIdentities(database, user.id)).sort(
    (a, b) => PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform),
  );

  await Promise.all([
    ...accounts.map((account) => nudgePendingDeposits(database, { account, networkMode: mode })),
    nudgeClaimSettlement(database),
  ]);

  const [waiting, last] = await Promise.all([
    Promise.all(accounts.map((account) => listClaimableEnriched(database, account, { includePrivate: true, networkMode: mode }))),
    Promise.all(accounts.map((account) => lastDirectPayment(database, user.id, account, mode))),
  ]);

  return Response.json({
    accounts: accounts.map((a, i) => {
      const direct = last[i];
      return {
        platform: a.platform,
        accountId: a.accountId,
        username: a.username,
        payments: waiting[i],
        lastDirect: direct
          ? { receive: formatUsdc(direct.amountUnits - direct.feeUnits), at: direct.createdAt.toISOString() }
          : null,
      };
    }),
  } satisfies LinkedClaimableResponse);
}

/** Claim one payment for the user's linked account on a platform. Body: `linkedClaimRequest`. Response: `claimResponse`. */
async function handlePost(request: NextRequest) {
  if (mockMode()) {
    const parsed = linkedClaimRequest.safeParse(await request.json().catch(() => null));
    return parsed.success ? mockResponse(mockLinkedClaim(parsed.data)) : badRequest(parsed.error);
  }
  const mode = networkModeFromRequest(request);
  const byIp = await limitRequest(`claim:${clientIp(request.headers)}`, 20);
  if (byIp) return byIp;
  const user = await requireUserAllowingSetup();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;

  const parsed = linkedClaimRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);
  const { platform, paymentId, password } = parsed.data;

  const database = db();
  // A payment escrowed to an unlinked Telegram @username's pseudo ID can only be claimed by proving the
  // current username with a fresh Telegram sign-in, a linked identity may hold a stale username.
  if (platform === "telegram" && (await isUsernameBoundPayment(database, paymentId))) {
    return apiError(404, "NOT_FOUND", "Payment not found");
  }
  if (platform === "google") {
    await ensureUserGoogleIdentity(database, user.id);
  }
  const account = (await linkedIdentities(database, user.id)).find((a) => a.platform === platform);
  if (!account) return apiError(404, "NOT_FOUND", `No ${PLATFORM_NAMES[platform]} account is linked to your Fazer account`);
  const byAccount = await limitRequest(`claim-${platform}:${account.accountId}`, 10);
  if (byAccount) return byAccount;

  // Strictly into this user's own Fazer wallet (`AGENTS.md`).
  const to = (await ensureWallet(database, user.id, circleWalletProvider, { networkMode: mode })).address;
  const env = getEscrowEnvironmentConfig(mode);
  const escrows = {
    escrow: env.address as Address,
    previousEscrow: env.previousAddress as Address | undefined,
  };
  const result = await requestClaim(
    database,
    {
      signer: await claimSignerAccount(mode),
      ...escrows,
      policy: claimPolicy(),
    },
    {
      platform,
      accountId: account.accountId,
      username: account.username,
      paymentId,
      to,
      password,
      accountCreatedAt: account.accountCreatedAt,
      networkMode: mode,
    },
  );
  if (!result.ok) return claimErrorResponse(result, platform);

  emitWalletBalanceEvent(user.id);
  after(() => submitAndSettleClaim(db(), result.claim.paymentId, user.id));

  return Response.json({
    paymentId: result.claim.paymentId,
    to: result.claim.to,
    deadline: new Date(Number(result.claim.deadline) * 1000).toISOString(),
    chain: primaryChainIdForMode(mode),
  } satisfies ClaimResponse);
}

export async function GET(request: NextRequest) {
  return guarded("claim-linked", () => handleGet(request));
}

export async function POST(request: NextRequest) {
  return guarded("claim-linked", () => handlePost(request));
}
