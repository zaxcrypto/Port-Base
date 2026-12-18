import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { profiles } from "@/db/schema";
import { formatUnits } from "viem";
import { primaryChainIdForMode } from "@/lib/chain";
import { txUrl } from "@/lib/explorer";
import { apiError, badRequest, guarded } from "@/lib/http";
import { paymentAsset } from "@/lib/payment-asset";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { findDotsRecipient } from "@/lib/recipients";
import { currentUser } from "@/lib/session";
import { resolveTelegramClaimRequest, senderHandle } from "@/lib/telegram-claim";
import { telegramBotToken } from "@/lib/telegram";

const bodySchema = z.object({
  token: z.string().max(128),
  initData: z.string().min(1).max(8192),
});

/**
 * POST /api/claim/telegram/preview: the Mini App claim page's first call. Signed initData proves which
 * Telegram user is looking; anyone but the recipient gets a generic 403. The verified owner's summary is
 * returned in full (including private-payment details, since the recipient lock already passed).
 */
async function handlePost(request: NextRequest) {
  const byIp = await limitRequest(`tg-claim-preview:${clientIp(request.headers)}`, 30);
  if (byIp) return byIp;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);

  const resolved = await resolveTelegramClaimRequest(db(), {
    token: parsed.data.token,
    initData: parsed.data.initData,
    botToken: telegramBotToken(),
  });
  if (!resolved.ok) return apiError(resolved.status, resolved.code, resolved.message);

  const byAccount = await limitRequest(`tg-claim-preview:${resolved.telegramUserId}`, 30);
  if (byAccount) return byAccount;

  const { row } = resolved;
  const [linked, user] = await Promise.all([findDotsRecipient(db(), "telegram", resolved.telegramUserId), currentUser()]);
  const [sender, [senderProfile]] = await Promise.all([
    senderHandle(db(), row),
    db().select({ avatarUrl: profiles.avatarUrl, displayName: profiles.displayName }).from(profiles).where(eq(profiles.userId, row.senderUserId)).limit(1),
  ]);

  const asset = paymentAsset(row);
  const fmt = (units: bigint) => formatUnits(units, asset.decimals);
  // Settlement proof for already-claimed payments so the Mini App renders the Claimed receipt
  // with a real tx link instead of spinning.
  const txHash = row.claimBridgeTxHash ?? row.claimTxHash;
  return Response.json({
    ok: true,
    payment: {
      id: row.id,
      networkMode: row.networkMode,
      status: row.status,
      amount: fmt(row.amountUnits),
      fee: fmt(row.feeUnits),
      receive: fmt(row.amountUnits - row.feeUnits),
      ...(asset.symbol !== "USDC" ? { token: asset.symbol } : {}),
      senderHandle: sender,
      senderDisplayName: senderProfile?.displayName ?? sender,
      senderAvatarUrl: senderProfile?.avatarUrl ?? null,
      recipientHandle: row.recipientHandle,
      claimedTo: row.claimExternalAddress ?? row.claimedTo ?? null,
      txHash: txHash ?? null,
      explorerUrl: txHash ? txUrl(txHash, primaryChainIdForMode(row.networkMode), row.networkMode) : null,
      requiresPassword: Boolean(row.claimPasswordHash),
      isPrivate: row.isPrivate,
      claimCode: row.claimCode,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      expiryHours: row.expiresAt ? Math.max(1, Math.round((row.expiresAt.getTime() - row.createdAt.getTime()) / 3_600_000)) : null,
      expiresInHours: row.expiresAt ? Math.max(0, Math.round((row.expiresAt.getTime() - Date.now()) / 3_600_000)) : null,
    },
    canClaimToFazer: Boolean(linked) || Boolean(user),
    signedIn: Boolean(user),
  });
}

export async function POST(request: NextRequest) {
  return guarded("claim/telegram/preview", () => handlePost(request));
}
