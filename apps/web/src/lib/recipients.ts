import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { identities, wallets } from "@/db/schema";
import type { AccountProfile } from "./account-lookup";
import type { Platform } from "./platforms";

/**
 * An account as a Fazer user linked it, for one its platform won't describe: Telegram's bot only knows
 * people who started it or share a group with it, while the link was proven by the platform's own
 * sign-in. Shown by the username it had then, with no photo. Null unless an active link has that ID.
 */
export async function linkedAccountProfile(db: Database, platform: Platform, accountId: string): Promise<AccountProfile | null> {
  const [row] = await db
    .select({ username: identities.username })
    .from(identities)
    .where(and(eq(identities.platform, platform), eq(identities.accountId, accountId), isNull(identities.unlinkedAt)));
  return row ? { handle: row.username, userId: accountId, name: row.username, avatarUrl: null } : null;
}

/**
 * The active Telegram identities with this (already lowercased) username, for paying someone by
 * @username: the Bot API can't resolve usernames, so the only verified mapping is a Telegram sign-in
 * someone did on Fazer. More than one row means the username changed hands and is ambiguous, pay it
 * as unlinked instead.
 */
export async function telegramIdentitiesByUsername(
  db: Database,
  username: string,
): Promise<Array<{ accountId: string; username: string }>> {
  return db
    .select({ accountId: identities.accountId, username: identities.username })
    .from(identities)
    .where(
      and(
        eq(identities.platform, "telegram"),
        isNull(identities.unlinkedAt),
        eq(sql`lower(${identities.username})`, username),
      ),
    );
}

/**
 * The Fazer account behind an account on a platform, if there is one that can receive a direct payment:
 * an active link and a wallet ("profile set up, X linked" in the PRD). Otherwise the payment goes to
 * escrow, and its owner claims it by signing in with that platform. The lookup matches the platform as
 * well as the ID, so an X user ID is only ever found among X links and an FID among Farcaster links.
 */
export async function findDotsRecipient(
  db: Database,
  platform: Platform,
  accountId: string,
): Promise<{ userId: string; walletAddress: string } | null> {
  const [row] = await db
    .select({ userId: identities.userId, walletAddress: wallets.address })
    .from(identities)
    .innerJoin(wallets, eq(wallets.userId, identities.userId))
    .where(and(eq(identities.platform, platform), eq(identities.accountId, accountId), isNull(identities.unlinkedAt)));
  return row ?? null;
}
