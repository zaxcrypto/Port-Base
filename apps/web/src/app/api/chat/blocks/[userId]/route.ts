import { and, eq } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "@/db/client";
import { chatBlocks } from "@/db/schema";
import { publishChatEvent } from "@/lib/chat-events";
import { guarded } from "@/lib/http";
import { requireUser } from "@/lib/session";
import { limitRequest } from "@/lib/rate-limit";

/** DELETE /api/chat/blocks/[userId], unblocks a Fazer user in real time. */
export async function DELETE(_request: Request, context: { params: Promise<{ userId: string }> }) {
  return guarded("chat/blocks:delete", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const rateLimitedUser = await limitRequest(`chat-block:${user.id}`, 30);
    if (rateLimitedUser) return rateLimitedUser;

    const { userId: targetUserId } = await context.params;
    const database = db();

    await database
      .delete(chatBlocks)
      .where(and(eq(chatBlocks.blockerId, user.id), eq(chatBlocks.blockedId, targetUserId)));

    await publishChatEvent(database, [user.id], {
      type: "block:updated",
      userId: targetUserId,
      data: { blocked: false, targetUserId },
    });

    return Response.json({ ok: true });
  });
}
