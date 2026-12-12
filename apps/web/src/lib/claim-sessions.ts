import { randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import type { Database } from "@/db/client";
import { claimSessions } from "@/db/schema";
import { sha256 } from "./hash";
import type { Platform } from "./platforms";
import { telegramUsernameAccountId, verifiedTelegramUsername } from "./telegram";

/**
 * Claim sessions: proof that this browser controls an account, from signing in with X (x-claim.ts),
 * so it can claim what's held for that account. They last 30 minutes,
 * and only the cookie's hash is stored.
 */

export const CLAIM_SESSION_TTL_MS = 30 * 60 * 1000;

/** The account a claim session proves. */
export interface ClaimAccount {
  platform: Platform;
  /** The X user ID, or the Farcaster FID. */
  accountId: string;
  username: string;
  /** When the account was created, as its platform tells it; null if it didn't say. */
  accountCreatedAt: Date | null;
}


/**
 * The accounts this proof may claim as: itself, plus, for a Telegram sign-in that showed a real
 * @username, the pseudo account ID payments to that unlinked username escrow to. The session proves
 * the username is current (Telegram just signed it), so it's the only proof allowed near pseudo IDs.
 */
export function claimAccountsFor<T extends { platform: Platform; accountId: string; username: string }>(account: T): T[] {
  if (account.platform !== "telegram") return [account];
  const username = verifiedTelegramUsername(account.username, account.accountId);
  if (!username) return [account];
  return [account, { ...account, accountId: telegramUsernameAccountId(username) }];
}

/** Opens a claim session for an account the browser just proved. Returns the cookie's value. */
export async function openClaimSession(db: Database, account: ClaimAccount, now: Date = new Date()): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.insert(claimSessions).values({
    tokenHash: sha256(token),
    platform: account.platform,
    accountId: account.accountId,
    username: account.username,
    accountCreatedAt: account.accountCreatedAt,
    createdAt: now,
    expiresAt: new Date(now.getTime() + CLAIM_SESSION_TTL_MS),
  });
  return token;
}

/** The account this browser proved, or null. */
export async function claimSession(db: Database, token: string | undefined, now: Date = new Date()): Promise<ClaimAccount | null> {
  if (!token) return null;
  const [row] = await db
    .select({
      platform: claimSessions.platform,
      accountId: claimSessions.accountId,
      username: claimSessions.username,
      accountCreatedAt: claimSessions.accountCreatedAt,
    })
    .from(claimSessions)
    .where(and(eq(claimSessions.tokenHash, sha256(token)), gt(claimSessions.expiresAt, now)));
  return row ?? null;
}

/** Revokes a temporary claim session from the database when the user finishes claiming or switches accounts. */
export async function closeClaimSession(db: Database, token: string | undefined): Promise<void> {
  if (!token) return;
  await db.delete(claimSessions).where(eq(claimSessions.tokenHash, sha256(token)));
}
