import { connection, NextResponse, type NextRequest } from "next/server";
import { db } from "@/db/client";
import { authEnv } from "@/lib/auth";
import { guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { getRequestSession } from "@/lib/session";
import { telegramBotUsername } from "@/lib/telegram";
import { bindHandoff, TMA_HANDOFF_TOKEN_PATTERN } from "@/lib/tma-handoffs";
import { clientIp, limitRequest } from "@/lib/rate-limit";

/**
 * How fresh the browser session completing a handoff must be. The handoff exists to carry a Google
 * sign-in that JUST happened (the OAuth callback mints a brand-new session row seconds before this
 * runs), so anything older can only be direct navigation with a stale or Telegram-only session -
 * which must never let the exchanged Mini App session inherit fresh-Google privileges like the
 * approval-password reset.
 */
const TMA_COMPLETE_FRESH_SIGN_IN_MS = 15 * 60 * 1000;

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

    const session = await getRequestSession();
    if (!session) return failed;
    const pending =
      (session.session as { mfaVerified?: boolean }).mfaVerified === false ||
      (session.session as { twoStepVerified?: boolean }).twoStepVerified === false;
    if (pending) return failed;
    // A Telegram-minted session never proves a Google sign-in at all, and a session older than the
    // freshness window did not just complete one: both refuse to bind the handoff.
    if ((session.session as { viaTelegram?: boolean }).viaTelegram === true) return failed;
    if (Date.now() - new Date(session.session.createdAt).getTime() > TMA_COMPLETE_FRESH_SIGN_IN_MS) return failed;
    const user = session.user;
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
