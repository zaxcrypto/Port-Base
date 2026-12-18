import { and, eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { chatParticipants, chatSettings } from "@/db/schema";
import { buildChatLockClearCookieHeader, buildChatLockSetCookieHeader } from "@/lib/chat-lock-cookie";
import { publishChatEvent } from "@/lib/chat-events";
import { getOrDefaultChatSettings, hashLockPin, verifyLockPin } from "@/lib/chat-server";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest, peekRateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const lockPinSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set"),
    pin: z.string().regex(/^\d{4,8}$/, "PIN must be 4 to 8 digits"),
    currentPin: z.string().regex(/^\d{4,8}$/).optional(),
  }).strict(),
  z.object({
    action: z.literal("verify"),
    pin: z.string().regex(/^\d{4,8}$/, "PIN must be 4 to 8 digits"),
  }).strict(),
  z.object({
    action: z.literal("remove"),
    pin: z.string().regex(/^\d{4,8}$/, "PIN must be 4 to 8 digits"),
  }).strict(),
  z.object({ action: z.literal("lock") }).strict(),
]);

/**
 * POST /api/chat/settings/lock-pin
 * Sets, verifies, or removes the scrypt-hashed Chat Lock PIN used to unlock the Locked Chats folder.
 */
export async function POST(request: Request) {
  return guarded("chat/lock-pin:post", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;

    const raw = await request.json().catch(() => null);
    const parsed = lockPinSchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    // "lock" only seals the folder - it never guesses a PIN, so it stays outside the
    // brute-force budget that verify/set/remove consume.
    if (parsed.data.action === "lock") {
      return Response.json(
        { ok: true },
        { headers: { "Set-Cookie": buildChatLockClearCookieHeader() } },
      );
    }

    // Generous request flood cap; the strict 5-guess brute-force window below only counts
    // FAILED PIN attempts, so legitimate unlock traffic never locks itself out.
    const limited = await limitRequest(`chat-lock-pin-req:${user.id}`, 60, 15 * 60_000);
    if (limited) return limited;

    const database = db();
    const [existing] = await database
      .select({ chatLockPinHash: chatSettings.chatLockPinHash })
      .from(chatSettings)
      .where(eq(chatSettings.userId, user.id))
      .limit(1);

    // Already past the wrong-guess window: stop before doing any PIN work at all.
    if (existing?.chatLockPinHash) {
      const failBlocked = await peekRateLimit(`chat-lock-pin-fail:${user.id}`, 5, 15 * 60_000);
      if (failBlocked) return failBlocked;
    }
    const countFailedAttempt = async (): Promise<Response | null> =>
      limitRequest(`chat-lock-pin-fail:${user.id}`, 5, 15 * 60_000);

    if (parsed.data.action === "verify") {
      if (!existing?.chatLockPinHash) {
        return Response.json({ ok: true, valid: true });
      }
      const valid = verifyLockPin(parsed.data.pin, existing.chatLockPinHash);
      if (!valid) {
        const failLimit = await countFailedAttempt();
        if (failLimit) return failLimit;
        return apiError(403, "PASSWORD_INVALID", "Incorrect Chat Lock PIN");
      }
      return Response.json(
        { ok: true, valid: true },
        { headers: { "Set-Cookie": buildChatLockSetCookieHeader(user.id) } },
      );
    }

    if (parsed.data.action === "remove") {
      if (existing?.chatLockPinHash && !verifyLockPin(parsed.data.pin, existing.chatLockPinHash)) {
        const failLimit = await countFailedAttempt();
        if (failLimit) return failLimit;
        return apiError(403, "PASSWORD_INVALID", "Incorrect Chat Lock PIN");
      }
      await database
        .insert(chatSettings)
        .values({ userId: user.id, chatLockPinHash: null, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: chatSettings.userId,
          set: { chatLockPinHash: null, updatedAt: new Date() },
        });
      // Removing the PIN means there is nothing left to unlock with: release every locked chat.
      await database
        .update(chatParticipants)
        .set({ isLocked: false, updatedAt: new Date() })
        .where(and(eq(chatParticipants.userId, user.id), eq(chatParticipants.isLocked, true)));
      const settings = await getOrDefaultChatSettings(database, user.id);
      await publishChatEvent(database, [user.id], { type: "settings:updated", userId: user.id, data: { settings } });
      return Response.json(
        { ok: true, settings },
        { headers: { "Set-Cookie": buildChatLockClearCookieHeader() } },
      );
    }

    // Set or update PIN. Replacing an existing lock always proves the current PIN: omitting it is
    // not a bypass, and guessing is bounded by the small per-user window above.
    if (existing?.chatLockPinHash) {
      if (!parsed.data.currentPin) {
        const failLimit = await countFailedAttempt();
        if (failLimit) return failLimit;
        return apiError(403, "PASSWORD_INVALID", "Current PIN is required");
      }
      if (!verifyLockPin(parsed.data.currentPin, existing.chatLockPinHash)) {
        const failLimit = await countFailedAttempt();
        if (failLimit) return failLimit;
        return apiError(403, "PASSWORD_INVALID", "Current PIN is incorrect");
      }
    }
    const hash = hashLockPin(parsed.data.pin);
    await database
      .insert(chatSettings)
      .values({ userId: user.id, chatLockPinHash: hash, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: chatSettings.userId,
        set: { chatLockPinHash: hash, updatedAt: new Date() },
      });

    const settings = await getOrDefaultChatSettings(database, user.id);
    await publishChatEvent(database, [user.id], { type: "settings:updated", userId: user.id, data: { settings } });
    // A fresh PIN invalidates any earlier unlock cookie so the folder re-seals immediately.
    return Response.json(
      { ok: true, settings },
      { headers: { "Set-Cookie": buildChatLockClearCookieHeader() } },
    );
  });
}
