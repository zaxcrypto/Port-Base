import { and, eq, isNull } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { identities } from "@/db/schema";
import { apiError, badRequest, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { mintSessionCookie } from "@/lib/session";
import { telegramBotToken, verifyTelegramInitData } from "@/lib/telegram";

const bodySchema = z.object({ initData: z.string().min(1).max(8192) });

/**
 * Mini App auto sign-in: the app opens with `initData` Telegram signed for this bot; when that
 * Telegram user ID is linked to a Fazer account it gets a session straight away (`linked: true`).
 * Otherwise the app shows the normal sign-in page (`linked: false`). The Telegram user ID is what
 * the signature proves, never a username.
 */
export async function POST(request: Request) {
  return guarded("auth/telegram-mini-app", async () => {
    await connection();
    const limited = await limitRequest(`tma-auth:${clientIp(request.headers)}`, 10);
    if (limited) return limited;

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error);

    let telegramUser;
    try {
      telegramUser = verifyTelegramInitData(parsed.data.initData, { botToken: telegramBotToken() });
    } catch {
      return apiError(401, "UNAUTHORIZED", "Telegram sign-in didn't check out. Reopen the app and try again.");
    }

    const [link] = await db()
      .select({ userId: identities.userId })
      .from(identities)
      .where(and(eq(identities.platform, "telegram"), eq(identities.accountId, telegramUser.id), isNull(identities.unlinkedAt)));
    if (!link) return Response.json({ ok: true, linked: false });

    const res = Response.json({ ok: true, linked: true });
    res.headers.append("set-cookie", await mintSessionCookie(link.userId, { viaTelegram: true }));
    return res;
  });
}
