import { and, eq } from "drizzle-orm";
import { after, connection, NextResponse, type NextRequest } from "next/server";
import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import { db } from "@/db/client";
import { payments } from "@/db/schema";
import { claimRequest, type ClaimableResponse, type ClaimChain, type ClaimResponse } from "@/lib/api/contract";
import { mockClaim, mockClaimable, mockMode } from "@/lib/api/mocks";
import { authEnv } from "@/lib/auth";
import { primaryChainIdForMode, USDC_ADDRESS, usdcAddressForMode } from "@/lib/chain";
import { circleBlockchainForCctp } from "@/lib/cctp";
import { nudgeClaimSettlement, nudgePendingDeposits, submitAndSettleClaim } from "@/lib/claim-bridge";
import { claimErrorResponse } from "@/lib/claim-errors";
import { claimAccountsFor, claimSession, closeClaimSession } from "@/lib/claim-sessions";
import { circleWalletProvider, ensureCircleChainWallet, getRelayerArcAddress } from "@/lib/circle";
import { isBlockedClaimDestination, listClaimableEnriched, requestClaim } from "@/lib/claims";
import { claimCookieName, clearClaimCookie } from "@/lib/cookies";
import { claimSignerAccount } from "@/lib/hot-keys";
import { claimPolicy, getEscrowEnvironmentConfig } from "@/lib/env";
import { networkModeFromRequest } from "@/lib/network-mode";
import { apiError, badRequest, guarded, mockResponse } from "@/lib/http";
import type { Platform } from "@/lib/platforms";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireUserAllowingSetup } from "@/lib/session";
import { isValidSolanaAddress } from "@/lib/solana-cctp";
import { ensureWallet } from "@/lib/wallets";

const session = (request: NextRequest) => claimSession(db(), request.cookies.get(claimCookieName(authEnv().BETTER_AUTH_URL))?.value);

/** The account this browser proved via OAuth, and all public + private payments waiting for it. Response: `claimableResponse`. */
async function handleGet(request: NextRequest) {
  await connection();
  if (mockMode()) {
    const pCookie = request.cookies.get("fazer_mock_claim_platform")?.value as Platform | undefined;
    const hCookie = request.cookies.get("fazer_mock_claim_handle")?.value;
    return mockResponse(mockClaimable(pCookie, hCookie));
  }
  const mode = networkModeFromRequest(request);
  const limited = await limitRequest(`claim-read:${clientIp(request.headers)}`, 60);
  if (limited) return limited;
  const account = await session(request);
  if (!account) return Response.json({ account: null, payments: [] } satisfies ClaimableResponse);

  const database = db();
  await Promise.all([
    nudgePendingDeposits(database, { account, networkMode: mode }),
    nudgeClaimSettlement(database),
  ]);

  // A Telegram sign-in also claims for the @username it just proved: payments escrowed to its pseudo ID.
  const claimAs = claimAccountsFor(account);
  const payments = (await Promise.all(claimAs.map((a) => listClaimableEnriched(database, a, { includePrivate: true, networkMode: mode }))))
    .flat()
    .filter((p, i, all) => all.findIndex((q) => q.id === p.id) === i);
  return Response.json({
    account: { platform: account.platform, accountId: account.accountId, username: account.username },
    payments,
  } satisfies ClaimableResponse);
}

/**
 * Claim a payment for the account this browser proved. Body: `claimRequest`; without a destination it
 * goes to the signed-in user's Fazer wallet; with `chain` + `destination`, it settles directly on Arc or
 * bridges via CCTP V2 to the chosen external chain & address.
 */
async function handlePost(request: NextRequest) {
  if (mockMode()) {
    const parsed = claimRequest.safeParse(await request.json().catch(() => null));
    return parsed.success ? mockResponse(mockClaim(parsed.data)) : badRequest(parsed.error);
  }
  const mode = networkModeFromRequest(request);
  const byIp = await limitRequest(`claim:${clientIp(request.headers)}`, 20);
  if (byIp) return byIp;
  const account = await session(request);
  if (!account) return apiError(401, "CLAIM_SESSION_REQUIRED", "Sign in to claim");
  const byAccount = await limitRequest(`claim-${account.platform}:${account.accountId}`, 10);
  if (byAccount) return byAccount;

  const parsed = claimRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);

  const targetChain: ClaimChain = parsed.data.chain ?? primaryChainIdForMode(mode);
  if (mode === "mainnet" && targetChain !== "base") {
    return apiError(400, "BAD_REQUEST", "Cross-chain bridging is not enabled on mainnet yet");
  }
  let to: Address;
  let externalAddress: string | undefined;

  const env = getEscrowEnvironmentConfig(mode);
  const escrows = {
    escrow: env.address as Address,
    previousEscrow: env.previousAddress as Address | undefined,
  };

  if (!parsed.data.destination) {
    const user = await requireUserAllowingSetup();
    if (user instanceof Response) return user;
    const arcWallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode: mode });
    if (targetChain === primaryChainIdForMode(mode)) {
      to = arcWallet.address;
    } else {
      const chainWallet = await ensureCircleChainWallet(
        user.id,
        arcWallet.address,
        circleBlockchainForCctp(targetChain, mode) as Parameters<typeof ensureCircleChainWallet>[2],
        mode,
      );
      if (!chainWallet) return apiError(400, "BAD_REQUEST", "That chain is not available on this network");
      to = await getRelayerArcAddress(mode);
      externalAddress = chainWallet.address;
    }
  } else if (targetChain === primaryChainIdForMode(mode)) {
    if (!isAddress(parsed.data.destination, { strict: false })) {
      return apiError(400, "BAD_REQUEST", "Invalid EVM wallet address");
    }
    const candidate = parsed.data.destination.toLowerCase();
    const relayerArc = (await getRelayerArcAddress(mode)).toLowerCase();
    const forbidden = new Set(
      [
        relayerArc,
        escrows.escrow.toLowerCase(),
        escrows.previousEscrow?.toLowerCase(),
        USDC_ADDRESS.toLowerCase(),
        usdcAddressForMode(mode).toLowerCase(),
        zeroAddress,
      ].filter((a): a is string => Boolean(a)),
    );
    if (forbidden.has(candidate) || isBlockedClaimDestination(candidate, escrows.escrow)) {
      return apiError(400, "BAD_REQUEST", "Destination address cannot be a Fazer protocol or token contract address");
    }
    to = candidate as Address;
  } else if (targetChain === "solana") {
    const trimmed = parsed.data.destination.trim();
    if (!isValidSolanaAddress(trimmed)) {
      return apiError(400, "BAD_REQUEST", "Invalid Solana wallet address");
    }
    to = await getRelayerArcAddress(mode);
    externalAddress = trimmed;
  } else {
    if (!isAddress(parsed.data.destination, { strict: false })) {
      return apiError(400, "BAD_REQUEST", "Invalid EVM wallet address");
    }
    const checksummed = getAddress(parsed.data.destination);
    if (checksummed === zeroAddress) {
      return apiError(400, "BAD_REQUEST", "Destination cannot be the zero address");
    }
    to = await getRelayerArcAddress(mode);
    externalAddress = checksummed;
  }

  // The proof claims for the account it named, or, a Telegram @username, for that username's pseudo
  // account ID. Claiming as any other account never reaches requestClaim.
  const database = db();
  const [target] = await database
    .select({ recipientPlatform: payments.recipientPlatform, recipientAccountId: payments.recipientAccountId, networkMode: payments.networkMode })
    .from(payments)
    .where(and(eq(payments.id, parsed.data.paymentId), eq(payments.route, "escrow")))
    .limit(1);
  if (target && target.networkMode !== mode) {
    return apiError(409, "NETWORK_MODE_MISMATCH", "Payment belongs to a different network mode");
  }
  const claimAccount =
    claimAccountsFor(account).find(
      (a) => a.platform === target?.recipientPlatform && a.accountId === target?.recipientAccountId,
    ) ?? account;

  const result = await requestClaim(
    database,
    {
      signer: await claimSignerAccount(mode),
      ...escrows,
      policy: claimPolicy(),
    },
    {
      platform: account.platform,
      accountId: claimAccount.accountId,
      username: account.username,
      paymentId: parsed.data.paymentId,
      to,
      password: parsed.data.password,
      chain: targetChain,
      externalAddress,
      accountCreatedAt: account.accountCreatedAt,
      networkMode: mode,
    },
  );
  if (!result.ok) return claimErrorResponse(result, account.platform);

  const paymentId = result.claim.paymentId;
  after(() => submitAndSettleClaim(db(), paymentId));

  return Response.json({
    paymentId: result.claim.paymentId,
    to: result.claim.to,
    deadline: new Date(Number(result.claim.deadline) * 1000).toISOString(),
    chain: targetChain,
    ...(externalAddress ? { externalAddress } : {}),
  } satisfies ClaimResponse);
}

async function handleDelete(request: NextRequest) {
  const site = authEnv().BETTER_AUTH_URL;
  const token = request.cookies.get(claimCookieName(site))?.value;
  if (!mockMode()) {
    await closeClaimSession(db(), token);
  }
  const res = NextResponse.json({ ok: true });
  clearClaimCookie(res, site);
  return res;
}

export async function GET(request: NextRequest) {
  return guarded("claim", () => handleGet(request));
}

export async function POST(request: NextRequest) {
  return guarded("claim", () => handlePost(request));
}

export async function DELETE(request: NextRequest) {
  return guarded("claim/delete", () => handleDelete(request));
}
