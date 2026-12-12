import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { publishChatEvent } from "@/lib/chat-events";
import { getConversationParticipants, isBlockedBetween } from "@/lib/chat-server";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const uuidSchema = z.string().uuid();
const typingSchema = z.object({ isTyping: z.boolean() });

/**
 * POST /api/chat/conversations/[id]/typing
 * Ephemeral typing indicator broadcast (zero DB writes).
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return guarded("chat/typing:post", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-typing:${user.id}`, 120);
    if (limited) return limited;

    const { id: conversationId } = await context.params;
    if (!uuidSchema.safeParse(conversationId).success) {
      return apiError(400, "BAD_REQUEST", "Invalid conversation ID");
    }

    const raw = await request.json().catch(() => null);
    const parsed = typingSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    const database = db();
    const partRows = await getConversationParticipants(database, conversationId);
    if (!partRows.some((r) => r.userId === user.id)) {
      return apiError(403, "UNAUTHORIZED", "Not a participant");
    }

    const peerId = partRows.find((r) => r.userId !== user.id)?.userId ?? null;
    if (!peerId) return Response.json({ ok: true });
    if (await isBlockedBetween(database, user.id, peerId)) return Response.json({ ok: true });

    await publishChatEvent(database, [peerId], {
      type: "presence:typing",
      conversationId,
      userId: user.id,
      data: { isTyping: parsed.data.isTyping },
    });

    return Response.json({ ok: true });
  });
}
