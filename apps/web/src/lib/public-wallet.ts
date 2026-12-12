import { and, desc, eq, inArray, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "@/db/client";
import { chainWallets, fazerTransfers, profiles, wallets } from "@/db/schema";
import { cctpChainListForMode, readChainBalances } from "./cctp";
import { defaultNetworkMode, type NetworkMode } from "./network-mode";
import { visiblePayments } from "./payments";
import { getPublicProfileByUsername } from "./profiles";

/**
 * What a signed-in viewer may see of another Fazer user's wallet: balances and a sanitized activity
 * list, but nothing at all once the owner switches their account private. The activity DTO is an
 * explicit allowlist, payment rows are never spread outwards (no salts, claim codes or signatures,
 * recipient keys, idempotency keys, emails, IPs).
 */
export interface PublicWalletBalance {
  chain: string;
  usdcUnits: string;
}

export type PublicActivityCounterparty =
  | { kind: "fazer"; username: string | null }
  | { kind: "google"; handle: null }
  | { kind: string; handle: string };

export interface PublicActivityItem {
  id: string;
  direction: "sent" | "received";
  amountUnits: string;
  token: "USDC";
  status: string;
  createdAt: string;
  txHash: string | null;
  counterparty: PublicActivityCounterparty;
}

export interface PublicWalletView {
  address: string | null;
  solanaAddress: string | null;
  balances: PublicWalletBalance[];
  activity: PublicActivityItem[];
}

export type PublicWalletResult =
  | { status: "not_found" }
  | { status: "private" }
  | { status: "ok"; wallet: PublicWalletView };

/** Only payments that really moved money are public, pending or failed ones never happened. */
const PUBLIC_PAYMENT_STATUSES = new Set(["completed", "held", "claimed", "refunded"]);

const transferSender = alias(profiles, "activity_transfer_sender");

export async function publicActivityFor(db: Database, ownerUserId: string, limit = 20): Promise<PublicActivityItem[]> {
  const [rows, transfers] = await Promise.all([
    // The same "what this user sees" definition /api/payments uses: sent, received directly, or
    // claimed into their wallet.
    visiblePayments(db, ownerUserId, limit),
    db
      .select({ transfer: fazerTransfers, senderUsername: transferSender.username })
      .from(fazerTransfers)
      .leftJoin(transferSender, eq(transferSender.userId, fazerTransfers.senderUserId))
      .where(or(eq(fazerTransfers.senderUserId, ownerUserId), eq(fazerTransfers.recipientUserId, ownerUserId)))
      .orderBy(desc(fazerTransfers.createdAt))
      .limit(limit),
  ]);

  // Usernames of Fazer counterparties (senders of received payments, direct recipients) in one query.
  const fazerIds = new Set<string>();
  for (const p of rows) {
    if (p.status && PUBLIC_PAYMENT_STATUSES.has(p.status)) {
      if (p.senderUserId !== ownerUserId) fazerIds.add(p.senderUserId);
      else if (p.recipientUserId) fazerIds.add(p.recipientUserId);
    }
  }
  const usernames = new Map<string, string>(
    fazerIds.size
      ? (
          await db
            .select({ userId: profiles.userId, username: profiles.username })
            .from(profiles)
            .where(inArray(profiles.userId, [...fazerIds]))
        ).map((r) => [r.userId, r.username])
      : [],
  );

  const items: PublicActivityItem[] = [];
  for (const p of rows) {
    if (!PUBLIC_PAYMENT_STATUSES.has(p.status)) continue;
    const sent = p.senderUserId === ownerUserId;
    const counterparty: PublicActivityCounterparty = !sent
      ? { kind: "fazer", username: usernames.get(p.senderUserId) ?? null }
      : p.recipientUserId
        ? { kind: "fazer", username: usernames.get(p.recipientUserId) ?? null }
        : p.recipientPlatform === "google"
          ? // Google handles hold the person's email, never expose it.
            { kind: "google", handle: null }
          : { kind: p.recipientPlatform, handle: p.recipientHandle };
    items.push({
      id: p.id,
      direction: sent ? "sent" : "received",
      amountUnits: p.amountUnits.toString(),
      token: "USDC",
      status: p.status,
      createdAt: p.createdAt.toISOString(),
      txHash: p.txHash ?? null,
      counterparty,
    });
  }
  for (const { transfer: t, senderUsername } of transfers) {
    if (t.status !== "completed") continue;
    const sent = t.senderUserId === ownerUserId;
    items.push({
      id: t.id,
      direction: sent ? "sent" : "received",
      amountUnits: t.amountUnits.toString(),
      token: "USDC",
      status: t.status,
      createdAt: t.createdAt.toISOString(),
      txHash: t.txHash ?? null,
      counterparty: { kind: "fazer", username: sent ? t.recipientUsername : (senderUsername ?? null) },
    });
  }

  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return items.slice(0, limit);
}

export async function publicWalletFor(
  db: Database,
  p: { username: string; viewerId: string; networkMode?: NetworkMode },
): Promise<PublicWalletResult> {
  const mode = p.networkMode ?? defaultNetworkMode();
  const profile = await getPublicProfileByUsername(db, p.username);
  if (!profile) return { status: "not_found" };
  // Wallet detail is opt-in only: hidden to everyone but the owner unless wallet_public is set.
  // A private account stays private regardless.
  if (profile.userId !== p.viewerId && (profile.isPrivate || !profile.walletPublic)) return { status: "private" };

  const [[wallet], [solRow], activity] = await Promise.all([
    db
      .select({ address: wallets.address })
      .from(wallets)
      .where(and(eq(wallets.userId, profile.userId), eq(wallets.networkMode, mode)))
      .limit(1),
    db
      .select({ address: chainWallets.address })
      .from(chainWallets)
      .where(and(eq(chainWallets.userId, profile.userId), eq(chainWallets.networkMode, mode), eq(chainWallets.chain, "solana")))
      .limit(1),
    publicActivityFor(db, profile.userId),
  ]);

  const address = wallet?.address ?? null;
  const solanaAddress = solRow?.address ?? null;

  const balances = await Promise.all(
    cctpChainListForMode(mode).map(async (chain): Promise<PublicWalletBalance | null> => {
      const addr = chain.isSolana ? solanaAddress : address;
      if (!addr) return null;
      try {
        const b = await readChainBalances(chain.id, addr, mode);
        return { chain: chain.id, usdcUnits: b.usdcUnits.toString() };
      } catch {
        return { chain: chain.id, usdcUnits: "0" };
      }
    }),
  );

  return {
    status: "ok",
    wallet: {
      address,
      solanaAddress,
      balances: balances.filter((b): b is PublicWalletBalance => b !== null),
      activity,
    },
  };
}
