import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import { pgCode, pgConstraint } from "@/db/errors";
import { identities } from "@/db/schema";
import type { LinkedAccount } from "./api/contract";
import type { Platform } from "./platforms";
import { invalidateXProfilePublicCacheSafe } from "./x-profile-cache";

/**
 * Accounts on any platform linked to Fazer users (`identities` in schema.ts). Whoever links an account
 * receives the payments sent to it, straight to their wallet, so callers link only after that platform's
 * own proof, made by the signed-in user in the same browser (x-link.ts). Every query
 * names the platform as well as the account ID.
 */

export type LinkResult = { ok: true; account: LinkedAccount } | { ok: false; reason: "already_linked" | "linked_elsewhere" };

/**
 * Links the account to the user. Linking the same account again refreshes its username and age; another
 * account on the same platform has to be unlinked first, and an account linked to someone else can't be.
 */
export async function linkIdentity(
  db: Database,
  userId: string,
  platform: Platform,
  account: LinkedAccount & { accountCreatedAt: Date | null },
): Promise<LinkResult> {
  try {
    const result = await db.transaction(async (tx) => {
      const [active] = await tx
        .select()
        .from(identities)
        .where(and(eq(identities.userId, userId), eq(identities.platform, platform), isNull(identities.unlinkedAt)))
        .for("update");

      if (active) {
        if (active.accountId !== account.accountId) return { ok: false, reason: "already_linked" } as const;
        await tx
          .update(identities)
          .set({ username: account.username, accountCreatedAt: account.accountCreatedAt ?? active.accountCreatedAt })
          .where(eq(identities.id, active.id));
      } else {
        await tx.insert(identities).values({ userId, platform, ...account });
      }
      return { ok: true, account: { accountId: account.accountId, username: account.username } } as const;
    });
    // A fresh or renamed X link flips the public profile's connected flag and addresses.
    if (result.ok && platform === "x") {
      invalidateXProfilePublicCacheSafe({ handle: result.account.username, xUserId: result.account.accountId });
    }
    return result;
  } catch (error) {
    // The partial unique indexes are the final word when two links race.
    if (pgCode(error) === "23505") {
      return pgConstraint(error) === "identities_active_user" ? { ok: false, reason: "already_linked" } : { ok: false, reason: "linked_elsewhere" };
    }
    throw error;
  }
}

/** The user's linked account on the platform, or null. */
export async function linkedIdentity(db: Database, userId: string, platform: Platform): Promise<LinkedAccount | null> {
  const [row] = await db
    .select({ accountId: identities.accountId, username: identities.username })
    .from(identities)
    .where(and(eq(identities.userId, userId), eq(identities.platform, platform), isNull(identities.unlinkedAt)));
  return row ?? null;
}

/**
 * Every account the user has linked, at most one per platform, with each account's age as its platform
 * reported it at link time: claims into the user's wallet go by that age (claims.ts).
 */
export async function linkedIdentities(db: Database, userId: string) {
  return db
    .select({
      platform: identities.platform,
      accountId: identities.accountId,
      username: identities.username,
      accountCreatedAt: identities.accountCreatedAt,
    })
    .from(identities)
    .where(and(eq(identities.userId, userId), isNull(identities.unlinkedAt)));
}

/** Unlinks the user's account on the platform, keeping the row for the audit trail. False when there was none. */
export async function unlinkIdentity(db: Database, userId: string, platform: Platform, now: Date = new Date()): Promise<boolean> {
  const rows = await db
    .update(identities)
    .set({ unlinkedAt: now })
    .where(and(eq(identities.userId, userId), eq(identities.platform, platform), isNull(identities.unlinkedAt)))
    .returning({ accountId: identities.accountId, username: identities.username });
  // An unlinked X account must drop its connected flag and addresses everywhere at once.
  if (rows.length > 0 && platform === "x") {
    for (const row of rows) {
      invalidateXProfilePublicCacheSafe({ handle: row.username, xUserId: row.accountId });
    }
  }
  return rows.length > 0;
}
