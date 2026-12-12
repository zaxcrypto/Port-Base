import { connection } from "next/server";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { mintSessionCookie } from "@/lib/session";
import { miniAppTelegramUserId } from "@/lib/telegram";
import { consumeHandoff, TMA_EXCHANGE_CODE_PATTERN } from "@/lib/tma-handoffs";

/**
 * The Mini App's side of the Google handoff: the app relaunched with `startapp=auth_<code>` trades the
 * exchange code /complete minted for a session, sending `{ code, initData }`. Single use, and only for the
 * Telegram user who started the handoff: a code from someone else's sign-in is refused without being
 * used up. The handoff token from the Google link is never accepted. The session is a genuine Google
 * sign-in (not viaTelegram).
 */
export async function POST(request: Request) {
  return guarded("auth/tma/exchange", async () => {
    await connection();
    const limited = await limitRequest(`tma-exchange:${clientIp(request.headers)}`, 10);
    if (limited) return limited;

    const body = (await request.json().catch(() => null)) as { code?: unknown; initData?: unknown } | null;
    const telegramUserId = miniAppTelegramUserId(body?.initData);
    const code = typeof body?.code === "string" && TMA_EXCHANGE_CODE_PATTERN.test(body.code) ? body.code : null;
    if (!telegramUserId || !code) return apiError(401, "UNAUTHORIZED", "That sign-in expired. Start again.");

    const result = await consumeHandoff(db(), code, telegramUserId);
    if (!result.ok) return apiError(401, "UNAUTHORIZED", "That sign-in expired. Start again.");

    const res = Response.json({ ok: true });
    res.headers.append("set-cookie", await mintSessionCookie(result.userId));
    return res;
  });
}
