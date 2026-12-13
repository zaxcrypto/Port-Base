import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { bridgeRelayerClaims } from "@/db/schema";
import { log } from "@/lib/log";
import { parseNetworkMode, type NetworkMode } from "@/lib/network-mode";

/**
 * Relayered bridge-claim economics. A manual claim spends Fazer's destination gas on a transfer
 * that never paid for it, so the relayer is only ever spent on claims large enough to matter and
 * never past the daily caps - dust-transfer mining dies here, not in the relayer balance.
 * Testnet uses the same logic with looser constants so QA is never blocked by economics.
 */
export const RELAYER_CLAIM_CAPS = {
  mainnet: { perUserPerDay: 5, perChainPerDay: 200, minAmountUnits: 1_000_000n },
  testnet: { perUserPerDay: 50, perChainPerDay: 2_000, minAmountUnits: 1_000n },
} as const;

export function relayerClaimCapsFor(inputMode: unknown): {
  perUserPerDay: number;
  perChainPerDay: number;
  minAmountUnits: bigint;
} {
  return parseNetworkMode(inputMode) === "testnet" ? RELAYER_CLAIM_CAPS.testnet : RELAYER_CLAIM_CAPS.mainnet;
}

export type RelayerClaimCapVerdict =
  | { ok: true }
  | { ok: false; reason: "user_cap" | "chain_cap"; retryAfterSeconds: number };

/**
 * Reads the claim ledger for the rolling 24h window. Fails closed: when the database cannot
 * answer, the claim is treated as over-cap - an unaccountable relayer spend never happens.
 */
export async function checkRelayerClaimCaps(input: {
  userId: string;
  destChain: string;
  networkMode: NetworkMode;
}): Promise<RelayerClaimCapVerdict> {
  const caps = relayerClaimCapsFor(input.networkMode);
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  try {
    const [userRow] = await db()
      .select({ count: sql<number>`count(*)::int` })
      .from(bridgeRelayerClaims)
      .where(
        and(
          eq(bridgeRelayerClaims.userId, input.userId),
          eq(bridgeRelayerClaims.networkMode, input.networkMode),
          gte(bridgeRelayerClaims.createdAt, since),
        ),
      );
    if ((userRow?.count ?? 0) >= caps.perUserPerDay) {
      return { ok: false, reason: "user_cap", retryAfterSeconds: 3600 };
    }
    const [chainRow] = await db()
      .select({ count: sql<number>`count(*)::int` })
      .from(bridgeRelayerClaims)
      .where(
        and(
          eq(bridgeRelayerClaims.destChain, input.destChain),
          eq(bridgeRelayerClaims.networkMode, input.networkMode),
          gte(bridgeRelayerClaims.createdAt, since),
        ),
      );
    if ((chainRow?.count ?? 0) >= caps.perChainPerDay) {
      return { ok: false, reason: "chain_cap", retryAfterSeconds: 3600 };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "user_cap", retryAfterSeconds: 600 };
  }
}

/** Ledger write after a confirmed mint; failures log loudly but never block the user response. */
export async function recordRelayerClaim(input: {
  userId: string;
  destChain: string;
  networkMode: NetworkMode;
  mintTxHash: string | null;
  amountUnits: bigint;
}): Promise<void> {
  try {
    await db()
      .insert(bridgeRelayerClaims)
      .values({
        userId: input.userId,
        destChain: input.destChain,
        networkMode: input.networkMode,
        mintTxHash: input.mintTxHash,
        amountUnits: input.amountUnits.toString(),
      });
  } catch (error) {
    log.error("bridge relayer claim ledger write failed after confirmed mint", {
      destChain: input.destChain,
      error: error instanceof Error ? error.message.slice(0, 160) : String(error),
    });
  }
}

/** Decodes the burn amount out of a raw CCTP V2 message: the 32-byte word right after mintRecipient. */
export function cctpMessageAmountUnits(message: string): bigint {
  try {
    if (!message.startsWith("0x") || message.length < 498) return 0n;
    return BigInt(`0x${message.slice(434, 498)}`);
  } catch {
    return 0n;
  }
}
