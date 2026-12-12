import { connection } from "next/server";
import { db } from "@/db/client";
import { apiError, guarded } from "@/lib/http";
import { getPublicProfileByUsername } from "@/lib/profiles";
import { limitRequest } from "@/lib/rate-limit";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";

/**
 * GET /api/users/[username]
 * Resolves a Fazer ID (`@username`) to its public profile.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ username: string }> },
) {
  return guarded("users/profile", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const limited = await limitRequest(`users-profile:${user.id}`, 60);
    if (limited) return limited;

    const { username } = await context.params;
    const profile = await getPublicProfileByUsername(db(), username);
    if (!profile) {
      return apiError(404, "NOT_FOUND", "No Fazer user found with that ID");
    }

    // Private profiles resolve (payments still need the handle) but every personal field is
    // stripped server-side - the client never receives their name, avatar, or bio to hide.
    if (profile.isPrivate && profile.userId !== user.id) {
      return Response.json({
        user: {
          username: profile.username,
          handle: profile.handle,
          displayName: null,
          avatarUrl: null,
          bio: null,
          isPrivate: true,
          verified: profile.verified,
          isSelf: false,
        },
      });
    }

    return Response.json({
      user: {
        username: profile.username,
        handle: profile.handle,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
        bio: profile.bio,
        isPrivate: profile.isPrivate,
        verified: profile.verified,
        isSelf: profile.userId === user.id,
      },
    });
  });
}
