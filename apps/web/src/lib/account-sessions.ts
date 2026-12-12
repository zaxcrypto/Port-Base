import { and, eq, gt, ne } from "drizzle-orm";
import type { Database } from "@/db/client";
import { sessions } from "@/db/schema";

export interface AccountSessionRow {
  id: string;
  userAgent: string | null;
  createdAt: Date;
  lastActiveAt: Date;
}

/** The user's non-expired sessions. Never exposes tokens or full IPs. */
export async function listActiveSessions(db: Database, userId: string): Promise<AccountSessionRow[]> {
  return db
    .select({
      id: sessions.id,
      userAgent: sessions.userAgent,
      createdAt: sessions.createdAt,
      lastActiveAt: sessions.updatedAt,
    })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())));
}

/** Deletes one of the user's sessions by id. Returns true when a row was removed. */
export async function deleteAccountSession(db: Database, userId: string, sessionId: string): Promise<boolean> {
  const deleted = await db
    .delete(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
    .returning({ id: sessions.id });
  return deleted.length > 0;
}

/** Deletes every session except the current one. Returns the number revoked. */
export async function revokeOtherSessions(db: Database, userId: string, currentSessionId: string): Promise<number> {
  const deleted = await db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), ne(sessions.id, currentSessionId)))
    .returning({ id: sessions.id });
  return deleted.length;
}
