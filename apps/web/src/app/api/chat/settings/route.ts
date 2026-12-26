import { eq, inArray } from "drizzle-orm";
import { connection } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { db } from "@/db/client";
import { chatParticipants, chatSettings, CHAT_AUTO_DELETE_OPTIONS } from "@/db/schema";
import { isAdminUser } from "@/lib/admin";
import { isUserOnline, publishChatEvent } from "@/lib/chat-events";
import { getOrDefaultChatSettings } from "@/lib/chat-server";
import { badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { getRuntimeConfig, isCallAccessAllowed } from "@/lib/runtime-config";
import { requireUser } from "@/lib/session";
import { mockMode } from "@/lib/api/mocks";

// TEMPORARY DUMMY (DOTS_API_MOCKS=1): the mock user's chat privacy settings, persisted for the process.
const mockChatSettings = {
  chatNotifications: true,
  callNotifications: true,
  paymentNotifications: true,
  receiveAudioCalls: true,
  allowedCallersOnly: false,
  allowedCallerHandles: [] as string[],
  showOnlineStatus: true,
  sendReadReceipts: true,
  newChatsFrom: "everyone" as const,
  autoDeleteTime: "off" as const,
};

async function mockSignedIn() {
  const stage = (await cookies()).get("fazer_mock_session")?.value;
  return stage === "setup" || stage === "profile" || stage === "ready";
}

const patchSettingsSchema = z.object({
  chatNotifications: z.boolean().optional(),
  callNotifications: z.boolean().optional(),
  paymentNotifications: z.boolean().optional(),
  receiveAudioCalls: z.boolean().optional(),
  allowedCallersOnly: z.boolean().optional(),
  allowedCallerHandles: z.array(z.string().trim().min(1).max(40)).max(100).optional(),
  showOnlineStatus: z.boolean().optional(),
  sendReadReceipts: z.boolean().optional(),
  newChatsFrom: z.enum(["everyone", "nobody"]).optional(),
  autoDeleteTime: z.enum(CHAT_AUTO_DELETE_OPTIONS).optional(),
});

/** GET /api/chat/settings */
export async function GET() {
  return guarded("chat/settings:get", async () => {
    await connection();
    if (mockMode()) {
      if (!(await mockSignedIn())) {
        return Response.json(
          { error: { code: "UNAUTHORIZED", message: "Sign in to continue" } },
          { status: 401 },
        );
      }
      return Response.json({ settings: mockChatSettings, callsEnabled: true });
    }
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`chat-settings-read:${user.id}`, 60);
    if (limited) return limited;

    const database = db();
    const [settings, runtimeConfig] = await Promise.all([
      getOrDefaultChatSettings(database, user.id),
      getRuntimeConfig(database),
    ]);
    const callsEnabled = isCallAccessAllowed(runtimeConfig, isAdminUser(user));
    return Response.json({ settings, callsEnabled });
  });
}

/** PATCH /api/chat/settings, persists settings and syncs live across tabs/peers. */
export async function PATCH(request: Request) {
  return guarded("chat/settings:patch", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const limited = await limitRequest(`chat-settings:${user.id}`, 60);
    if (limited) return limited;

    const raw = await request.json().catch(() => null);
    const parsed = patchSettingsSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    if (mockMode()) {
      if (!(await mockSignedIn())) {
        return Response.json(
          { error: { code: "UNAUTHORIZED", message: "Sign in to continue" } },
          { status: 401 },
        );
      }
      Object.assign(mockChatSettings, parsed.data);
      return Response.json({ settings: mockChatSettings });
    }

    const database = db();
    const now = new Date();
    const updateValues: Partial<typeof chatSettings.$inferInsert> = { updatedAt: now };

    if (parsed.data.chatNotifications !== undefined) updateValues.chatNotifications = parsed.data.chatNotifications;
    if (parsed.data.callNotifications !== undefined) updateValues.callNotifications = parsed.data.callNotifications;
    if (parsed.data.paymentNotifications !== undefined) updateValues.paymentNotifications = parsed.data.paymentNotifications;
    if (parsed.data.receiveAudioCalls !== undefined) updateValues.receiveAudioCalls = parsed.data.receiveAudioCalls;
    if (parsed.data.allowedCallersOnly !== undefined) updateValues.allowedCallersOnly = parsed.data.allowedCallersOnly;
    if (parsed.data.allowedCallerHandles !== undefined) {
      updateValues.allowedCallerHandles = [...new Set(parsed.data.allowedCallerHandles.map((h) => (h.startsWith("@") ? h.toLowerCase() : `@${h.toLowerCase()}`)))];
    }
    if (parsed.data.showOnlineStatus !== undefined) updateValues.showOnlineStatus = parsed.data.showOnlineStatus;
    if (parsed.data.sendReadReceipts !== undefined) updateValues.sendReadReceipts = parsed.data.sendReadReceipts;
    if (parsed.data.newChatsFrom !== undefined) updateValues.newChatsFrom = parsed.data.newChatsFrom;
    if (parsed.data.autoDeleteTime !== undefined) updateValues.autoDeleteTime = parsed.data.autoDeleteTime;

    await database
      .insert(chatSettings)
      .values({ userId: user.id, ...updateValues })
      .onConflictDoUpdate({
        target: chatSettings.userId,
        set: updateValues,
      });

    const settings = await getOrDefaultChatSettings(database, user.id);

    await publishChatEvent(database, [user.id], {
      type: "settings:updated",
      userId: user.id,
      data: { settings },
    });

    // If online visibility changed, notify active conversation peers immediately
    if (parsed.data.showOnlineStatus !== undefined) {
      const myConvs = await database
        .select({ conversationId: chatParticipants.conversationId })
        .from(chatParticipants)
        .where(eq(chatParticipants.userId, user.id));
      if (myConvs.length > 0) {
        const peerParts = await database
          .select({ userId: chatParticipants.userId })
          .from(chatParticipants)
          .where(inArray(chatParticipants.conversationId, myConvs.map((c) => c.conversationId)));
        const peerIds = [...new Set(peerParts.map((p) => p.userId).filter((id) => id !== user.id))];
        if (peerIds.length > 0) {
          await publishChatEvent(database, peerIds, {
            type: "presence:status",
            userId: user.id,
            data: { isOnline: parsed.data.showOnlineStatus ? isUserOnline(user.id) : false },
          });
        }
      }
    }

    return Response.json({ settings });
  });
}
