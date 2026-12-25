import { after, type NextRequest } from "next/server";
import { isAddress, zeroAddress, type Address } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { primaryChainIdForMode, USDC_ADDRESS, usdcAddressForMode } from "@/lib/chain";
import { submitAndSettleClaim } from "@/lib/claim-bridge";
import { claimErrorResponse } from "@/lib/claim-errors";
import { isBlockedClaimDestination, requestClaim } from "@/lib/claims";
import { circleWalletProvider, getRelayerArcAddress } from "@/lib/circle";
import { claimSignerAccount } from "@/lib/hot-keys";
import { claimPolicy, getEscrowEnvironmentConfig } from "@/lib/env";
import { parseNetworkMode } from "@/lib/network-mode";
import { apiError, badRequest, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { findDotsRecipient } from "@/lib/recipients";
import { resolveTelegramClaimRequest } from "@/lib/telegram-claim";
import { telegramBotToken } from "@/lib/telegram";
import { ensureWallet } from "@/lib/wallets";

const bodySchema = z.object({
  token: z.string().max(128),
  initData: z.string().min(1).max(8192),
  password: z.string().max(200).optional(),
  /** External destination on the payment's own chain; absent = the recipient's Fazer wallet. */
  destination: z.string().max(64).optional(),
});

/**
 * POST /api/claim/telegram: claims an escrow for the Telegram user its signed initData proves, inside
 * the Mini App. The recipient lock (telegram-claim.ts) already ran; `requestClaim` then signs under the
 * payment's row lock, so a double tap or a racing refund can never sign or settle twice. `to` is either
 * a strict EVM address on Arc or, with no destination, the Fazer wallet the Telegram account is linked
 * to (linked to in identities). A claim password is verified the same way, never via chat messages.
 */
async function handlePost(request: NextRequest) {
  const byIp = await limitRequest(`tg-claim:${clientIp(request.headers)}`, 20);
  if (byIp) return byIp;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);
  const { token, initData, password, destination } = parsed.data;

  const resolved = await resolveTelegramClaimRequest(db(), {
    token,
    initData,
    botToken: telegramBotToken(),
  });
  if (!resolved.ok) return apiError(resolved.status, resolved.code, resolved.message);

  const byAccount = await limitRequest(`tg-claim:${resolved.telegramUserId}`, 10);
  if (byAccount) return byAccount;

  const { row } = resolved;
  // The payment row's own network drives escrow env, signer and the wallet rail - exactly like the
  // bot's DM flow. The client's selected network never matters for claims, so there is no mode gate
  // here: a mainnet payment claims on Base mainnet, testnet on Arc, in the same Mini App.
  const mode = parseNetworkMode(row.networkMode);
  const env = getEscrowEnvironmentConfig(mode);
  const escrows = {
    escrow: env.address as Address,
    previousEscrow: env.previousAddress as Address | undefined,
  };

  let to: Address;
  if (destination !== undefined) {
    const candidate = destination.trim();
    if (!isAddress(candidate, { strict: true }) && !isAddress(candidate, { strict: false })) {
      return apiError(400, "BAD_REQUEST", "Invalid EVM wallet address, paste a public 0x… address for the recipient wallet");
    }
    const relayerArc = (await getRelayerArcAddress(mode)).toLowerCase();
    const forbidden = new Set(
      [relayerArc, escrows.escrow.toLowerCase(), escrows.previousEscrow?.toLowerCase(), USDC_ADDRESS.toLowerCase(), usdcAddressForMode(mode).toLowerCase(), row.tokenAddress?.toLowerCase(), zeroAddress].filter(
        (a): a is string => Boolean(a),
      ),
    );
    if (forbidden.has(candidate.toLowerCase()) || isBlockedClaimDestination(candidate, escrows.escrow)) {
      return apiError(400, "BAD_REQUEST", "Destination address cannot be a Fazer protocol or token contract address");
    }
    to = candidate.toLowerCase() as Address;
  } else {
    const linked = await findDotsRecipient(db(), "telegram", resolved.telegramUserId);
    if (!linked) {
      return apiError(
        403,
        "FAZER_ACCOUNT_REQUIRED",
        "This Telegram account isn't linked to a Fazer wallet yet. Link it in Fazer Settings, or claim to an external address instead.",
      );
    }
    const arcWallet = await ensureWallet(db(), linked.userId, circleWalletProvider, { networkMode: mode });
    to = arcWallet.address;
  }

  const result = await requestClaim(
    db(),
    {
      signer: await claimSignerAccount(mode),
      ...escrows,
      policy: claimPolicy(),
    },
    {
      platform: "telegram",
      accountId: row.recipientAccountId,
      paymentId: row.id,
      to,
      password,
      networkMode: mode,
    },
  );
  if (!result.ok) return claimErrorResponse(result, "telegram");

  after(() => submitAndSettleClaim(db(), result.claim.paymentId));
  return Response.json({
    paymentId: result.claim.paymentId,
    to: result.claim.to,
    deadline: new Date(Number(result.claim.deadline) * 1000).toISOString(),
    chain: primaryChainIdForMode(mode),
  });
}

export async function POST(request: NextRequest) {
  return guarded("claim/telegram", () => handlePost(request));
}
