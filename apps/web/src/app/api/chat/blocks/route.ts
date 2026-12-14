import { eq, inArray } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { chatBlocks, profiles, users } from "@/db/schema";
import { publishChatEvent } from "@/lib/chat-events";
import { hydrateChatPeers } from "@/lib/chat-server";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const blockSchema = z.object({ userId: z.string().min(1).max(128) });

/** GET /api/chat/blocks, lists blocked Fazer accounts with hydrated profile details. */
export async function GET() {
  return guarded("chat/blocks:get", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`chat-blocks-list:${user.id}`, 60);
    if (limited) return limited;

    const database = db();
    const rows = await database
      .select({ blockedId: chatBlocks.blockedId, createdAt: chatBlocks.createdAt })
      .from(chatBlocks)
      .where(eq(chatBlocks.blockerId, user.id));

    const [peerMap, privacyRows] = await Promise.all([
      hydrateChatPeers(
        database,
        rows.map((r) => r.blockedId),
        false,
      ),
      rows.length > 0
        ? database
            .select({ userId: profiles.userId, isPrivate: profiles.isPrivate })
            .from(profiles)
            .where(inArray(profiles.userId, rows.map((r) => r.blockedId)))
        : Promise.resolve([]),
    ]);
    const privacyByUser = new Map(privacyRows.map((r) => [r.userId, r.isPrivate]));

    const blocked = rows
      .map((r) => {
        const p = peerMap.get(r.blockedId);
        if (!p) return null;
        // Private accounts expose only the minimum needed to recognize and unblock the entry:
        // their display name, avatar and bio stay hidden even from the user who blocked them.
        if (privacyByUser.get(r.blockedId) === true) {
          return {
            id: p.userId,
            name: null,
            handle: p.handle,
            avatar: null,
            blockedAt: r.createdAt.toISOString(),
          };
        }
        return {
          id: p.userId,
          name: p.name,
          handle: p.handle,
          avatar: p.avatar,
          blockedAt: r.createdAt.toISOString(),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return Response.json({ blocked });
  });
}

/** POST /api/chat/blocks, blocks a Fazer user in real time. */
export async function POST(request: Request) {
  return guarded("chat/blocks:post", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-block:${user.id}`, 30);
    if (limited) return limited;

    const raw = await request.json().catch(() => null);
    const parsed = blockSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    if (parsed.data.userId === user.id) {
      return apiError(400, "BAD_REQUEST", "Cannot block yourself");
    }

    const database = db();
    const [target] = await database.select({ id: users.id }).from(users).where(eq(users.id, parsed.data.userId)).limit(1);
    if (!target) return apiError(404, "NOT_FOUND", "User not found");

    await database
      .insert(chatBlocks)
      .values({ blockerId: user.id, blockedId: parsed.data.userId })
      .onConflictDoNothing();

    await publishChatEvent(database, [user.id], {
      type: "block:updated",
      userId: parsed.data.userId,
      data: { blocked: true, targetUserId: parsed.data.userId },
    });

    return Response.json({ ok: true });
  });
}
