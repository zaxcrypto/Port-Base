import { connection, NextResponse, type NextRequest } from "next/server";
import { db } from "@/db/client";
import { auth, authEnv } from "@/lib/auth";
import { guarded } from "@/lib/http";
import { handoffUsable, readHandoff, TMA_HANDOFF_TOKEN_PATTERN } from "@/lib/tma-handoffs";
import { clientIp, limitRequest } from "@/lib/rate-limit";

/**
 * The Mini App Google handoff, step two, in the system browser: starts Google sign-in through Better
 * Auth exactly as the sign-in page does, but coming back to /api/auth/tma/complete so the finished
 * sign-in can be handed to the mini app that asked for it. The response is a redirect to Google
 * carrying Better Auth's own cookies (OAuth state) untouched.
 */
export async function GET(request: NextRequest) {
  await connection();
    const ip = clientIp(request.headers);
    const ipLimited = await limitRequest(`tma-google-ip:${ip}`, 30);
    if (ipLimited) return ipLimited;
  return guarded("auth/tma/google", async () => {
    const site = authEnv().BETTER_AUTH_URL;
    const failed = NextResponse.redirect(new URL("/sign-in?error=tma", site));

    const token = request.nextUrl.searchParams.get("t") ?? "";
    if (!TMA_HANDOFF_TOKEN_PATTERN.test(token)) return failed;
    const handoff = await readHandoff(db(), token);
    if (!handoff || !handoffUsable(handoff)) return failed;

    const callbackURL = new URL("/api/auth/tma/complete", site);
    callbackURL.searchParams.set("t", token);
    const { response, headers } = await auth().api.signInSocial({
      body: {
        provider: "google",
        callbackURL: callbackURL.toString(),
        errorCallbackURL: new URL("/sign-in?error=tma", site).toString(),
      },
      headers: request.headers,
      returnHeaders: true,
    });
    if (typeof response.url !== "string") return failed;

    const res = new Response(null, { status: 302 });
    res.headers.set("location", response.url);
    for (const cookie of headers?.getSetCookie?.() ?? []) res.headers.append("set-cookie", cookie);
    return res;
  });
}
