import { connection, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { startLink } from "@/lib/oauth-routes";
import { isPlatform } from "@/lib/platforms";
import { clientIp, limitRequest } from "@/lib/rate-limit";

/** "Link <platform>" in Settings: needs a Google session, and redirects to the platform's consent screen. */
export async function GET(_request: NextRequest, ctx: RouteContext<"/api/oauth/[platform]/start">) {
  await connection();
    const ip = clientIp(_request.headers);
    const ipLimited = await limitRequest(`oauth-start-ip:${ip}`, 30);
    if (ipLimited) return ipLimited;
  const { platform } = await ctx.params;
  return isPlatform(platform) ? startLink(platform, _request.nextUrl.searchParams.get("return")) : apiError(404, "NOT_FOUND", "Fazer doesn't know that platform");
}
