import type { Platform } from "./platforms";

/**
 * Looking up a recipient on their platform. A payment goes to the numeric ID this returns, read fresh
 * when the money moves, never to the handle and never from a preview cache.
 */

/** An account as its platform describes it now. */
export interface AccountProfile {
  handle: string;
  /** The account's numeric ID on its platform: an X or GitHub user ID, a Farcaster FID. */
  userId: string;
  name: string;
  avatarUrl: string | null;
  /** When the account was made, where the platform says (X, GitHub), as an ISO date. */
  accountCreatedAt?: string;
  /** True when the platform couldn't describe the account, Telegram's bot hasn't met them, so only
   *  the ID itself is known, not a verified name/handle/avatar. */
  unverifiedProfile?: boolean;
  /**
   * True when the escrow is bound to an unlinked Telegram @username via a reserved pseudo account ID:
   * the anti-squatting rules apply (private, claim password required, refundable after 1 day) and the
   * recipient claims by proving the current @username plus the password.
   */
  usernameBound?: boolean;
}

export type AccountLookup =
  | { ok: true; user: AccountProfile }
  | { ok: false; reason: "not_found"; /** The platform confirmed the ID is a user it simply can't see. */ unseen?: boolean }
  | { ok: false; reason: "unavailable" };

export type LookupAccount = (platform: Platform, handle: string, opts?: { fresh?: boolean }) => Promise<AccountLookup>;

/**
 * A lookup that falls back to an account a Fazer user linked, when the platform says it doesn't know the
 * ID. For Telegram, whose bot only knows people it has met, in a chat with it or in a group: Telegram's
 * signed sign-in proved the linked ID, and payments to it land in the linking user's wallet. Only where
 * people are typed by a permanent ID; a username elsewhere can change hands. An outage is never papered over.
 */
export async function orLinked(result: AccountLookup, linked: () => Promise<AccountProfile | null>): Promise<AccountLookup> {
  if (result.ok || result.reason !== "not_found") return result;
  const user = await linked();
  return user ? { ok: true, user } : result;
}
