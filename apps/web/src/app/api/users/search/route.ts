import { connection } from "next/server";
import { db } from "@/db/client";
import { guarded } from "@/lib/http";
import { listRecentContacts, searchPublicProfiles } from "@/lib/profiles";
import { limitRequest } from "@/lib/rate-limit";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";

/**
 * GET /api/users/search?q=<query>
 * Searches registered Fazer users by `@username` or display name. Returns public-safe fields only.
 * With no query it returns the caller's recent contacts (chat peers + transfer
 * counterparties) instead of browsing the whole user base.
 */
export async function GET(request: Request) {
  return guarded("users/search", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const limited = await limitRequest(`users-search:${user.id}`, 60);
    if (limited) return limited;

    const q = (new URL(request.url).searchParams.get("q") ?? "").slice(0, 40);
    const users = q.trim()
      ? await searchPublicProfiles(db(), { query: q, excludeUserId: user.id, limit: 12 })
      : await listRecentContacts(db(), { userId: user.id, limit: 20 });

    return Response.json({ users });
  });
}
