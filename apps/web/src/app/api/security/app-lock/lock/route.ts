import { headers } from "next/headers";
import { connection } from "next/server";
import { db } from "@/db/client";
import { clearAppLockCookieHeader, clearAppLockHintCookieHeader, recordAppLockLocked } from "@/lib/app-lock";
import { buildChatLockClearCookieHeader } from "@/lib/chat-lock-cookie";
import { auth } from "@/lib/auth";
import { guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { getRequestSession } from "@/lib/session";
import { emitWalletLockEvent } from "@/lib/wallet-events";

/**
 * POST /api/security/app-lock/lock
 * Immediately clears the App Lock unlock cookie (inactivity timeout, background expiry, manual
 * Lock Now, or Telegram Mini App close) and records the force-lock server-side when a session is
 * present, so cookies on every device - including one that survived a killed WebView - are treated
 * as locked. Intentionally does not require a live session so sign-out cleanup always clears it.
 */
export async function POST(request: Request) {
  return guarded("security/app-lock/lock", async () => {
    await connection();
    const hdrs = await headers();
    const ip = clientIp(hdrs);
    const ipLimited = await limitRequest(`app-lock-ip:${ip}`, 30);
    if (ipLimited) return ipLimited;

    // Best-effort session read: locking must never fail when the session cookie is absent or
    // expired, but when one is present the force-lock becomes server-authoritative across devices.
    try {
      const session = (await getRequestSession()) ?? (await auth().api.getSession({ headers: request.headers }));
      if (session?.user?.id) {
        await recordAppLockLocked(db(), session.user.id);
        // Close every live SSE stream for this user on every instance, so a locked session
        // stops receiving balance and notification pushes immediately.
        await emitWalletLockEvent(session.user.id);
      } else if (hdrs.get("cookie") || request.headers.get("cookie")) {
        log.warn("app-lock/lock called with cookies but no active session");
      }
    } catch (error) {
      log.warn("app-lock/lock failed to record server lock", {
        error: error instanceof Error ? error.message : String(error),
      });
      // Cookie clearing below still applies; the lock is never blocked by a session lookup failure.
    }

    const outHeaders = new Headers();
    outHeaders.set("Cache-Control", "private, no-store");
    outHeaders.append("set-cookie", clearAppLockCookieHeader());
    outHeaders.append("set-cookie", buildChatLockClearCookieHeader());
    outHeaders.append("set-cookie", clearAppLockHintCookieHeader());
    return Response.json({ locked: true }, { headers: outHeaders });
  });
}
