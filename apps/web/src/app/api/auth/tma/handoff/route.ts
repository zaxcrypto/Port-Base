import { connection } from "next/server";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { miniAppTelegramUserId } from "@/lib/telegram";
import { createHandoff } from "@/lib/tma-handoffs";

/**
 * Starts a Mini App Google sign-in handoff: with `{ initData }` Telegram signed for this bot, returns a
 * token the app puts in /api/auth/tma/google and opens in the system browser, where Google sign-in
 * actually works (Telegram's WebView is refused). The handoff remembers the verified Telegram user, and
 * only that user can later exchange it.
 */
export async function POST(request: Request) {
  return guarded("auth/tma/handoff", async () => {
    await connection();
    const limited = await limitRequest(`tma-handoff:${clientIp(request.headers)}`, 10);
    if (limited) return limited;

    const body = (await request.json().catch(() => null)) as { initData?: unknown } | null;
    const telegramUserId = miniAppTelegramUserId(body?.initData);
    if (!telegramUserId) return apiError(401, "UNAUTHORIZED", "Open Fazer from Telegram to sign in.");

    const token = await createHandoff(db(), telegramUserId);
    return Response.json({ token });
  });
}
