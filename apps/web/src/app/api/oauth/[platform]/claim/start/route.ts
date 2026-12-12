import { connection, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { startClaim } from "@/lib/oauth-routes";
import { isPlatform } from "@/lib/platforms";
import { clientIp, limitRequest } from "@/lib/rate-limit";

/**
 * "Sign in with <platform> to claim": no Fazer account needed. ?return=/claim/<token> (or /claim) is where
 * the user comes back to; nothing else is accepted.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/oauth/[platform]/claim/start">) {
  await connection();
    const ip = clientIp(request.headers);
    const ipLimited = await limitRequest(`oauth-claim-ip:${ip}`, 30);
    if (ipLimited) return ipLimited;
  const { platform } = await ctx.params;
  return isPlatform(platform) ? startClaim(request, platform) : apiError(404, "NOT_FOUND", "Fazer doesn't know that platform");
}
