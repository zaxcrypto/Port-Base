import { connection, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { oauthCallbackPath } from "@/lib/oauth-paths";
import { callback } from "@/lib/oauth-routes";
import { isPlatform } from "@/lib/platforms";

/** Where OAuth platforms after X send people back. X keeps its own address, /api/x/callback. */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/oauth/[platform]/callback">) {
  await connection();
  const { platform } = await ctx.params;
  if (!isPlatform(platform) || oauthCallbackPath(platform) !== request.nextUrl.pathname) {
    return apiError(404, "NOT_FOUND", "Fazer doesn't know that platform");
  }
  return callback(request, platform);
}
