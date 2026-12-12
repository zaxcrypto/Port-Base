import { connection, NextResponse, type NextRequest } from "next/server";
import { db } from "@/db/client";
import { authEnv } from "@/lib/auth";
import { guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { currentUser } from "@/lib/session";
import { telegramBotUsername } from "@/lib/telegram";
import { bindHandoff, TMA_HANDOFF_TOKEN_PATTERN } from "@/lib/tma-handoffs";
import { clientIp, limitRequest } from "@/lib/rate-limit";

/**
 * The Mini App Google handoff's landing in the system browser, where Better Auth sent the person
 * after Google. With the fresh session it binds the handoff token to them and mints a one-time
 * exchange code, then sends the browser back into Telegram (`?startapp=auth_<code>`), where the mini
 * app trades the code for a session. The handoff token itself never goes back to Telegram and is
 * never exchangeable, so whoever made the link learns nothing usable from it.
 */
export async function GET(request: NextRequest) {
  await connection();
  return guarded("auth/tma/complete", async () => {
    const byIp = await limitRequest(`tma-complete-ip:${clientIp(request.headers)}`, 30);
    if (byIp) return byIp;

    const site = authEnv().BETTER_AUTH_URL;
    const failed = NextResponse.redirect(new URL("/sign-in?error=tma", site));

    const token = request.nextUrl.searchParams.get("t") ?? "";
    if (!TMA_HANDOFF_TOKEN_PATTERN.test(token)) return failed;

    const bot = telegramBotUsername();
    if (!bot) {
      log.error("TELEGRAM_BOT_USERNAME is not set; cannot return a finished sign-in to the mini app");
      return failed;
    }

    const user = await currentUser();
    if (!user) return failed;
    const rateLimitedUser = await limitRequest(`tma-complete:${user.id}`, 30);
    if (rateLimitedUser) return rateLimitedUser;
    const code = await bindHandoff(db(), token, user.id);
    if (!code) return failed;

    const res = NextResponse.redirect(`https://t.me/${bot}?startapp=auth_${code}`);
    // The code is a bearer credential until used: keep it out of caches and referrers.
    res.headers.set("cache-control", "no-store");
    res.headers.set("referrer-policy", "no-referrer");
    return res;
  });
}
