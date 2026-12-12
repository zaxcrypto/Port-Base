import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { claimErrorResponse } from "@/lib/claim-errors";
import { verifyClaimPassword } from "@/lib/claims";
import { apiError, badRequest, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { resolveTelegramClaimRequest } from "@/lib/telegram-claim";
import { telegramBotToken } from "@/lib/telegram";

const bodySchema = z.object({
  token: z.string().max(128),
  initData: z.string().min(1).max(8192),
  password: z.string().min(1).max(200),
});

/**
 * POST /api/claim/telegram/verify-password: checks a password-protected claim's password inside the
 * HTTPS Mini App, never in a Telegram chat. initData proves the recipient before a single guess is
 * counted; the scrypt check itself runs under the payment's row lock with 5-try lockout.
 */
async function handlePost(request: NextRequest) {
  const byIp = await limitRequest(`tg-claim-pwd:${clientIp(request.headers)}`, 20);
  if (byIp) return byIp;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);

  const resolved = await resolveTelegramClaimRequest(db(), {
    token: parsed.data.token,
    initData: parsed.data.initData,
    botToken: telegramBotToken(),
  });
  if (!resolved.ok) return apiError(resolved.status, resolved.code, resolved.message);

  const byAccount = await limitRequest(`tg-claim-pwd:${resolved.telegramUserId}`, 15);
  if (byAccount) return byAccount;

  const { row } = resolved;
  const result = await verifyClaimPassword(db(), {
    platform: "telegram",
    accountId: row.recipientAccountId,
    paymentId: row.id,
    password: parsed.data.password,
  });
  if (!result.ok) return claimErrorResponse(result, "telegram");
  return Response.json({ ok: true, expiresInSeconds: result.expiresInSeconds });
}

export async function POST(request: NextRequest) {
  return guarded("claim/telegram/verify-password", () => handlePost(request));
}
