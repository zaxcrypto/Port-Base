import { and, eq, gte, isNull, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { identities, wallets } from "@/db/schema";
import type { AccountProfile } from "./account-lookup";
import type { Platform } from "./platforms";

/**
 * Maximum age for a linked Telegram @username mapping to qualify for direct wallet routing (#126).
 * Stale @username links fall back to username-bound escrow, which enforces claim password +
 * private payment + 24h refund timer so a recycled Telegram username can never route to an old owner.
 */
export const TELEGRAM_USERNAME_DIRECT_FRESHNESS_MS = 24 * 60 * 60 * 1000;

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
 * as unlinked instead. When `maxAgeMs` is set, only recently refreshed links qualify for direct pay.
 */
export async function telegramIdentitiesByUsername(
  db: Database,
  username: string,
  opts?: { maxAgeMs?: number; now?: Date },
): Promise<Array<{ accountId: string; username: string }>> {
  const cutoff =
    opts?.maxAgeMs !== undefined
      ? new Date((opts.now ?? new Date()).getTime() - opts.maxAgeMs)
      : null;
  return db
    .select({ accountId: identities.accountId, username: identities.username })
    .from(identities)
    .where(
      and(
        eq(identities.platform, "telegram"),
        isNull(identities.unlinkedAt),
        eq(sql`lower(${identities.username})`, username),
        ...(cutoff ? [gte(identities.linkedAt, cutoff)] : []),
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
