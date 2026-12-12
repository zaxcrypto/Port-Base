import { lt } from "drizzle-orm";
import type { Database } from "@/db/client";
import { claimSessions, farcasterSignIns, xOauthFlows } from "@/db/schema";
import { expireStaleCalls, purgeCallSignals } from "./chat-calls";
import { purgeExpiredChatMessages } from "./chat-server";

/** Kept this long past their expiry, for looking into a problem someone just reported, then deleted. */
export const EXPIRED_KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * Sign-ins (X's and Farcaster's) and claim sessions are only of use until they expire, and starting a
 * Farcaster sign-in needs no account, so without this the tables would grow for as long as anyone kept
 * asking. Each worker pass deletes those a day past their expiry, plus any expired disappearing chat
 * messages immediately. Links and payments are never touched.
 */
export async function pruneExpired(db: Database, now: Date = new Date()) {
  const before = new Date(now.getTime() - EXPIRED_KEPT_MS);
  const [farcaster, x, sessions, expiredChatMessages, expiredCalls, purgedSignals] = await Promise.all([
    db.delete(farcasterSignIns).where(lt(farcasterSignIns.expiresAt, before)).returning({ id: farcasterSignIns.id }),
    db.delete(xOauthFlows).where(lt(xOauthFlows.expiresAt, before)).returning({ id: xOauthFlows.id }),
    db.delete(claimSessions).where(lt(claimSessions.expiresAt, before)).returning({ id: claimSessions.id }),
    purgeExpiredChatMessages(db, now),
    expireStaleCalls(db, now),
    purgeCallSignals(db, now),
  ]);
  return {
    signIns: farcaster.length + x.length,
    claimSessions: sessions.length,
    expiredChatMessages,
    expiredCalls,
    purgedSignals,
  };
}
