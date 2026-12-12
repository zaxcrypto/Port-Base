import { connection } from "next/server";
import { db } from "@/db/client";
import { guarded, mockResponse } from "@/lib/http";
import { getPublicProfileByUsername } from "@/lib/profiles";
import { mockMode, mockPublicProfile } from "@/lib/api/mocks";
import { clientIp, limitRequest } from "@/lib/rate-limit";

/**
 * GET /api/public-profile/<username>
 * The unauthenticated read behind `/@<fazer_id>` and `/u/<fazer_id>` public profile pages.
 * The payload is sanitized server-side: private profiles collapse to `{ exists, visibility,
 * username }` only - name, avatar, bio and wallet data never leave the server for visitors.
 * No session is required; a tight IP rate limit bounds handle enumeration.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ username: string }> },
) {
  return guarded("public-profile", async () => {
    await connection();

    const ip = clientIp(request.headers);
    const limited = await limitRequest(`public-profile:${ip}`, 30, 60 * 1000);
    if (limited) return limited;

    const { username } = await context.params;
    if (mockMode()) return mockResponse(mockPublicProfile(username));
    const profile = await getPublicProfileByUsername(db(), username);
    if (!profile) {
      return Response.json({ exists: false as const });
    }
    if (profile.isPrivate) {
      return Response.json({
        exists: true as const,
        visibility: "private" as const,
        username: profile.username,
      });
    }
    return Response.json({
      exists: true as const,
      visibility: "public" as const,
      username: profile.username,
      handle: profile.handle,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      bio: profile.bio,
      verified: profile.verified,
    });
  });
}
