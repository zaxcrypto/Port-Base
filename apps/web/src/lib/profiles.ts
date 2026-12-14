import { and, asc, eq, ilike, inArray, max, ne, or, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { chainWallets, chatConversations, chatParticipants, fazerTransfers, profiles, users } from "@/db/schema";
import type { CctpChainId } from "@/lib/cctp";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { ensureWallet } from "@/lib/wallets";
import { normalizeUsername, validateUsername } from "./username";

export {
  FAZER_CONSECUTIVE_PUNCT_REGEX,
  FAZER_USERNAME_REGEX,
  normalizeUsername,
  RESERVED_USERNAMES,
  validateUsername,
} from "./username";

export const FAZER_PET_AVATARS = [
  "/ai-avatars/nova-ai.svg",
  "/ai-avatars/pixel-bot.svg",
  "/ai-avatars/cyber-agent.svg",
  "/ai-avatars/astro-bot.svg",
  "/ai-avatars/echo-bot.svg",
  "/ai-avatars/aurora-ai.svg",
  "/ai-avatars/nexus-ai.svg",
  "/ai-avatars/solis-ai.svg",
  "/ai-avatars/glitch-bot.svg",
  "/ai-avatars/zeno-bot.svg",
  "/ai-avatars/grok-bot.svg",
  "/ai-avatars/sparky-bot.svg",
] as const;

export function defaultPetAvatarFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return FAZER_PET_AVATARS[hash % FAZER_PET_AVATARS.length];
}



export async function isUsernameAvailable(db: Database, raw: string): Promise<{
  name: string;
  valid: boolean;
  available: boolean;
  reason?: string;
}> {
  const name = normalizeUsername(raw);
  const check = validateUsername(name);
  if (!check.ok) {
    return { name, valid: false, available: false, reason: check.message };
  }
  const [existing] = await db
    .select({ userId: profiles.userId })
    .from(profiles)
    .where(sql`lower(${profiles.username}) = ${check.username}`)
    .limit(1);

  return {
    name: check.username,
    valid: true,
    available: !existing,
    ...(existing ? { reason: `@${check.username} is already taken` } : {}),
  };
}

export type ClaimProfileResult =
  | { ok: true; profile: { username: string; displayName: string; avatarUrl: string; bio: string | null; discoverable: boolean } }
  | { ok: false; reason: "invalid" | "already_claimed" | "taken"; message: string };

export async function claimProfile(
  db: Database,
  params: { userId: string; username: string; displayName: string; avatarUrl?: string | null },
): Promise<ClaimProfileResult> {
  const check = validateUsername(params.username);
  if (!check.ok) {
    return { ok: false, reason: "invalid", message: check.message };
  }

  const [ownProfile] = await db
    .select({ username: profiles.username })
    .from(profiles)
    .where(eq(profiles.userId, params.userId))
    .limit(1);

  if (ownProfile) {
    return {
      ok: false,
      reason: "already_claimed",
      message: `Your account already has Fazer ID @${ownProfile.username}`,
    };
  }

  const avatarUrl = params.avatarUrl || defaultPetAvatarFor(check.username);
  const displayName = params.displayName.trim() || check.username;

  try {
    await db.insert(profiles).values({
      userId: params.userId,
      username: check.username,
      displayName,
      avatarUrl,
    });
    return { ok: true, profile: { username: check.username, displayName, avatarUrl, bio: null, discoverable: true } };
  } catch (err) {
    const pgCode = (err as { code?: string; cause?: { code?: string } })?.code ??
      (err as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === "23505") {
      // Either another user claimed the username concurrently, or this user already claimed one concurrently.
      const [recheckOwn] = await db
        .select({ username: profiles.username })
        .from(profiles)
        .where(eq(profiles.userId, params.userId))
        .limit(1);
      if (recheckOwn) {
        return {
          ok: false,
          reason: "already_claimed",
          message: `Your account already has Fazer ID @${recheckOwn.username}`,
        };
      }
      return { ok: false, reason: "taken", message: `@${check.username} is already taken` };
    }
    throw err;
  }
}

export async function getOwnProfile(db: Database, userId: string) {
  const [row] = await db
    .select({
      username: profiles.username,
      displayName: profiles.displayName,
      avatarUrl: profiles.avatarUrl,
      bio: profiles.bio,
      discoverable: profiles.discoverable,
      isPrivate: profiles.isPrivate,
      walletPublic: profiles.walletPublic,
    })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);

  if (!row) return null;
  return {
    username: row.username,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl || defaultPetAvatarFor(row.username),
    bio: row.bio ?? null,
    discoverable: row.discoverable,
    isPrivate: row.isPrivate,
    walletPublic: row.walletPublic,
  };
}

export type UpdateProfileResult =
  | { ok: true; profile: { username: string; displayName: string; avatarUrl: string; bio: string | null; discoverable: boolean } }
  | { ok: false; reason: "invalid" | "taken" | "not_found" | "immutable"; message: string };

/**
 * Private/public account. Only the approval-gated route may call this, a private profile hides its
 * wallet address, balances and activity from everyone but the owner.
 */
export async function setWalletPublic(db: Database, p: { userId: string; walletPublic: boolean }): Promise<{ walletPublic: boolean } | null> {
  const [row] = await db
    .update(profiles)
    .set({ walletPublic: p.walletPublic })
    .where(eq(profiles.userId, p.userId))
    .returning({ walletPublic: profiles.walletPublic });
  return row ?? null;
}

export async function setProfilePrivacy(db: Database, p: { userId: string; isPrivate: boolean }): Promise<{ isPrivate: boolean } | null> {
  const [row] = await db
    .update(profiles)
    .set({ isPrivate: p.isPrivate })
    .where(eq(profiles.userId, p.userId))
    .returning({ isPrivate: profiles.isPrivate });
  return row ?? null;
}

export async function updateOwnProfile(
  db: Database,
  params: {
    userId: string;
    username?: string;
    displayName?: string;
    avatarUrl?: string | null;
    bio?: string | null;
    discoverable?: boolean;
  },
): Promise<UpdateProfileResult> {
  const [existing] = await db
    .select({
      username: profiles.username,
      displayName: profiles.displayName,
      avatarUrl: profiles.avatarUrl,
      bio: profiles.bio,
      discoverable: profiles.discoverable,
    })
    .from(profiles)
    .where(eq(profiles.userId, params.userId))
    .limit(1);

  if (!existing) {
    if (!params.username) {
      return { ok: false, reason: "not_found", message: "Profile not found. Claim your Fazer ID first." };
    }
    const claimed = await claimProfile(db, {
      userId: params.userId,
      username: params.username,
      displayName: params.displayName ?? params.username,
      avatarUrl: params.avatarUrl,
    });
    if (!claimed.ok) {
      return {
        ok: false,
        reason: claimed.reason === "invalid" ? "invalid" : "taken",
        message: claimed.message,
      };
    }
    return claimed;
  }

  if (
    params.username !== undefined &&
    normalizeUsername(params.username) !== existing.username.toLowerCase()
  ) {
    return {
      ok: false,
      reason: "immutable",
      message: "Your Fazer ID (@username) is permanent and cannot be changed",
    };
  }

  const nextUsername = existing.username;
  const nextDisplayName =
    typeof params.displayName === "string" && params.displayName.trim()
      ? params.displayName.trim().slice(0, 60)
      : existing.displayName;
  const nextAvatarUrl =
    params.avatarUrl !== undefined
      ? params.avatarUrl || defaultPetAvatarFor(nextUsername)
      : existing.avatarUrl || defaultPetAvatarFor(nextUsername);
  const nextBio = params.bio !== undefined ? params.bio : existing.bio;
  const nextDiscoverable = params.discoverable ?? existing.discoverable;

  await db
    .update(profiles)
    .set({
      displayName: nextDisplayName,
      avatarUrl: nextAvatarUrl,
      bio: nextBio,
      discoverable: nextDiscoverable,
    })
    .where(eq(profiles.userId, params.userId));

  await db
    .update(users)
    .set({ name: nextDisplayName })
    .where(eq(users.id, params.userId));

  return {
    ok: true,
    profile: {
      username: nextUsername,
      displayName: nextDisplayName,
      avatarUrl: nextAvatarUrl,
      bio: nextBio,
      discoverable: nextDiscoverable,
    },
  };
}

/**
 * A user's wallet address leaves Fazer's APIs only when they explicitly publish it: the wallet
 * toggle must be on AND the profile itself must be public. Anything else strips the address from
 * send receipts and idempotent replays (the on-chain explorer link remains, as the chain is public).
 */
export function canExposeWalletAddress(profile: { isPrivate: boolean; walletPublic?: boolean } | null | undefined): boolean {
  return Boolean(profile && profile.walletPublic === true && !profile.isPrivate);
}

export interface PublicFazerProfile {
  username: string;
  handle: string;
  displayName: string;
  avatarUrl: string;
  bio: string | null;
  isPrivate: boolean;
  walletPublic?: boolean;
  verified: boolean;
}

export async function getPublicProfileByUsername(
  db: Database,
  rawUsername: string,
): Promise<(PublicFazerProfile & { userId: string }) | null> {
  const normalized = normalizeUsername(rawUsername);
  if (!normalized) return null;

  const [row] = await db
    .select({
      userId: profiles.userId,
      username: profiles.username,
      displayName: profiles.displayName,
      avatarUrl: profiles.avatarUrl,
      bio: profiles.bio,
      isPrivate: profiles.isPrivate,
      walletPublic: profiles.walletPublic,
    })
    .from(profiles)
    .where(sql`lower(${profiles.username}) = ${normalized}`)
    .limit(1);

  if (!row) return null;
  return {
    userId: row.userId,
    username: row.username,
    handle: `@${row.username}`,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl || defaultPetAvatarFor(row.username),
    bio: row.bio ?? null,
    isPrivate: row.isPrivate,
    walletPublic: row.walletPublic,
    verified: true,
  };
}

export async function searchPublicProfiles(
  db: Database,
  params: { query: string; excludeUserId: string; limit?: number },
): Promise<PublicFazerProfile[]> {
  const q = normalizeUsername(params.query);
  if (q.length < 1) return [];

  const limit = Math.min(Math.max(params.limit ?? 10, 1), 20);
  const escaped = q.replace(/[\\%_]/g, "\\$&");
  const pattern = `%${escaped}%`;

  // Open search only surfaces public, discoverable profiles: private accounts can never be
  // enumerated or discovered through search, even by exact or partial handle match.
  const whereClause = and(
    ne(profiles.userId, params.excludeUserId),
    eq(profiles.discoverable, true),
    eq(profiles.isPrivate, false),
    or(ilike(profiles.username, pattern), ilike(profiles.displayName, pattern)),
  );

  const rows = await db
    .select({
      username: profiles.username,
      displayName: profiles.displayName,
      avatarUrl: profiles.avatarUrl,
      bio: profiles.bio,
      isPrivate: profiles.isPrivate,
      walletPublic: profiles.walletPublic,
    })
    .from(profiles)
    .where(whereClause)
    .orderBy(asc(profiles.username))
    .limit(limit);

  return rows.map((row) => ({
    username: row.username,
    handle: `@${row.username}`,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl || defaultPetAvatarFor(row.username),
    bio: row.bio ?? null,
    isPrivate: row.isPrivate,
    verified: true,
  }));
}

/**
 * People a user has actually interacted with, 1:1 chat peers and Fazer transfer
 * counterparties, most recent first. Backs the send picker's browse list so it never
 * has to scan every registered profile. Only users with a claimed profile are returned,
 * since paying them needs a `@handle`.
 */
export async function listRecentContacts(
  db: Database,
  params: { userId: string; limit?: number },
): Promise<PublicFazerProfile[]> {
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 30);
  const lastTouched = new Map<string, Date>();
  const touch = (id: string | null | undefined, at: Date | null | undefined) => {
    if (!id || id === params.userId || !at) return;
    // Raw sql`coalesce`/`max()` fragments bypass drizzle's column mapping, so a timestamp can arrive
    // here as a string or number despite the `Date` annotation: coerce and drop anything unparseable
    // instead of crashing the picker sort on `.getTime is not a function`.
    const atMs = at instanceof Date ? at.getTime() : new Date(at as unknown as string | number).getTime();
    if (Number.isNaN(atMs)) return;
    const prev = lastTouched.get(id);
    if (!prev || atMs > prev.getTime()) lastTouched.set(id, new Date(atMs));
  };

  const [myChats, sentTo, receivedFrom] = await Promise.all([
    db
      .select({
        conversationId: chatParticipants.conversationId,
        hiddenAt: chatParticipants.hiddenAt,
        at: sql<Date>`coalesce(${chatConversations.lastMessageAt}, ${chatConversations.createdAt})`,
      })
      .from(chatParticipants)
      .innerJoin(chatConversations, eq(chatConversations.id, chatParticipants.conversationId))
      .where(eq(chatParticipants.userId, params.userId)),
    db
      .select({ other: fazerTransfers.recipientUserId, at: max(fazerTransfers.createdAt) })
      .from(fazerTransfers)
      .where(eq(fazerTransfers.senderUserId, params.userId))
      .groupBy(fazerTransfers.recipientUserId),
    db
      .select({ other: fazerTransfers.senderUserId, at: max(fazerTransfers.createdAt) })
      .from(fazerTransfers)
      .where(eq(fazerTransfers.recipientUserId, params.userId))
      .groupBy(fazerTransfers.senderUserId),
  ]);

  for (const t of sentTo) touch(t.other, t.at);
  for (const t of receivedFrom) touch(t.other, t.at);

  // A conversation hidden after its last activity stays out of the picker.
  const atByConversation = new Map<string, Date>();
  for (const c of myChats) {
    if (c.at && (!c.hiddenAt || c.at > c.hiddenAt)) atByConversation.set(c.conversationId, c.at);
  }
  if (atByConversation.size > 0) {
    const peers = await db
      .select({ conversationId: chatParticipants.conversationId, userId: chatParticipants.userId })
      .from(chatParticipants)
      .where(inArray(chatParticipants.conversationId, [...atByConversation.keys()]));
    for (const p of peers) touch(p.userId, atByConversation.get(p.conversationId));
  }

  const ordered = [...lastTouched.keys()]
    .sort((a, b) => (lastTouched.get(b)?.getTime() ?? 0) - (lastTouched.get(a)?.getTime() ?? 0))
    .slice(0, limit);
  if (ordered.length === 0) return [];

  const rows = await db
    .select({
      userId: profiles.userId,
      username: profiles.username,
      displayName: profiles.displayName,
      avatarUrl: profiles.avatarUrl,
      bio: profiles.bio,
      isPrivate: profiles.isPrivate,
    })
    .from(profiles)
    .where(inArray(profiles.userId, ordered));
  const byUserId = new Map(rows.map((r) => [r.userId, r]));

  return ordered.flatMap((id) => {
    const row = byUserId.get(id);
    return row
      ? [{
          username: row.username,
          handle: `@${row.username}`,
          displayName: row.displayName,
          avatarUrl: row.avatarUrl || defaultPetAvatarFor(row.username),
          bio: row.bio ?? null,
          isPrivate: row.isPrivate,
          verified: true,
        }]
      : [];
  });
}

/**
 * Resolves (and caches in `chain_wallets`) a user's Circle developer-controlled wallet on any
 * supported CCTP testnet chain (Arc, Base, Arbitrum, Optimism, Polygon, Avalanche, Unichain, Monad, Solana).
 */
export async function resolveUserChainWallet(
  db: Database,
  userId: string,
  chain: CctpChainId,
  inputMode: unknown = "mainnet",
): Promise<{ circleWalletId: string; address: string }> {
  const mode: NetworkMode = parseNetworkMode(inputMode);
  // Loaded on demand: cctp/circle pull in Solana, viem and the Circle SDK, which the profile read
  // paths (/api/me and friends) must not pay for on every cold start.
  const [{ circleBlockchainForCctp }, { circleWalletProvider, ensureCircleChainWallet }] = await Promise.all([
    import("@/lib/cctp"),
    import("@/lib/circle"),
  ]);
  const baseWallet = await ensureWallet(db, userId, circleWalletProvider, { networkMode: mode });
  if (chain === "arc") {
    return {
      circleWalletId: baseWallet.circleWalletId,
      address: baseWallet.address.toLowerCase(),
    };
  }

  const [cached] = await db
    .select({
      circleWalletId: chainWallets.circleWalletId,
      address: chainWallets.address,
    })
    .from(chainWallets)
    .where(and(eq(chainWallets.userId, userId), eq(chainWallets.networkMode, mode), eq(chainWallets.chain, chain)))
    .limit(1);

  if (cached) {
    return cached;
  }

  const blockchain = circleBlockchainForCctp(chain, mode);
  const resolved = await ensureCircleChainWallet(userId, baseWallet.address, blockchain as Parameters<typeof ensureCircleChainWallet>[2], mode);
  if (!resolved) throw new Error(`No ${chain} wallet available on ${mode}`);
  const normalizedAddress =
    chain === "solana" ? resolved.address : resolved.address.toLowerCase();

  if (chain !== "solana" && normalizedAddress !== baseWallet.address.toLowerCase()) {
    throw new Error(`Circle ${chain} address ${normalizedAddress} does not match primary EVM wallet`);
  }

  await db
    .insert(chainWallets)
    .values({
      userId,
      networkMode: mode,
      chain,
      circleWalletId: resolved.id,
      address: normalizedAddress,
    })
    .onConflictDoNothing();

  // Re-read from DB in case a concurrent request inserted first (guarantees single canonical row).
  const [canonical] = await db
    .select({
      circleWalletId: chainWallets.circleWalletId,
      address: chainWallets.address,
    })
    .from(chainWallets)
    .where(and(eq(chainWallets.userId, userId), eq(chainWallets.networkMode, mode), eq(chainWallets.chain, chain)))
    .limit(1);

  return canonical ?? {
    circleWalletId: resolved.id,
    address: normalizedAddress,
  };
}
