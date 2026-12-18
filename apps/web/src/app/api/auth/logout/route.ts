import { connection } from "next/server";
import { headers as requestHeaders } from "next/headers";
import { clearAppLockCookieHeader, clearAppLockHintCookieHeader } from "@/lib/app-lock";
import { buildChatLockClearCookieHeader } from "@/lib/chat-lock-cookie";
import { auth } from "@/lib/auth";
import { guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";

/**
 * POST /api/auth/logout
 * Terminates the active session, always allowed even while `mfa_verified === false`.
 */
export async function POST(request: Request) {
  return guarded("auth/logout", async () => {
    await connection();
    const ipLimited = await limitRequest(`auth-logout-ip:${clientIp(request.headers)}`, 30);
    if (ipLimited) return ipLimited;
    const hdrs = await requestHeaders();
    const res = await auth().api.signOut({ headers: hdrs, asResponse: true });
    res.headers.append("set-cookie", clearAppLockCookieHeader());
    res.headers.append("set-cookie", buildChatLockClearCookieHeader());
    res.headers.append("set-cookie", clearAppLockHintCookieHeader());
    return res;
  });
}
