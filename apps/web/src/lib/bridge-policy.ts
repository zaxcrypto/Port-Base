import { and, desc, eq, gte, ne, sql } from "drizzle-orm";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import { formatUnits, type Address } from "viem";
import { db, type Database } from "@/db/client";
import {
  adminAuditLogs,
  bridgeChainRules,
  bridgeDailySpend,
  bridgeSettings,
  bridgeTransfers,
  type BridgeTransferStatus,
} from "@/db/schema";
import {
  addressToBytes32,
  bridgeUsesForwarding,
  cctpChainListForMode,
  cctpChainsForMode,
  cctpForwardHookData,
  cctpPublicClient,
  fetchCctpV2Fees,
  fetchCctpV2ForwardFees,
  forwardMaxFeeUnits,
  getBridgeGasQuote,
  getBridgeRelayerAccount,
  pickForwardFeeTier,
  type BridgeForceReason,
  type CctpV2ForwardFeeTier,
  type BridgeFeeBreakdown,
  type BridgeGasQuote,
  type CctpChainId,
} from "@/lib/cctp";
import {
  computeBpsCeiling,
  getSolanaBridgeRelayerKeypair,
  solanaConnection,
  solanaUsdcMintForMode,
} from "@/lib/solana-cctp";
import { sendAlerts } from "./alerts";
import { getArcDailyQuota } from "./arc-quota";
import { formatUsdc, primaryChainIdForMode } from "./chain";
import {
  estimateEvmActionGas,
  estimateSolanaActionGas,
  signActionQuoteToken,
} from "./gas-oracle";
import { log } from "./log";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { resolveIsolatedTreasuryAddress } from "./networks";
import { notifySafe } from "./notifications";
import { checkRelayerHealth } from "./relayer-engine";
import { buildDummyGaslessBridgeCalldata } from "./usdc-auth";

export interface BridgeSettingsDTO {
  bridgeEnabled: boolean;
  autoMintEnabled: boolean;
  minAutoMintUsdcUnits: bigint;
  maxDailyUserAutoMints: number;
  sponsorSolanaAtaRent: boolean;
  gasBufferPct: number;
  treasuryEvmAddress: string | null;
  treasurySolanaAddress: string | null;
}

export interface BridgeChainRuleDTO {
  chainId: CctpChainId;
  enabled: boolean;
  autoMintEnabled: boolean;
  maxSingleMintCents: number;
  dailyCapCents: number;
  minRelayerReserveCents: number;
  platformFeeBps: number;
  recoverGasFee: boolean;
}

export interface BridgeDailySpendDTO {
  chainId: CctpChainId;
  spentCents: number;
  mintCount: number;
}

export function todayUtcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Ensures the per-mode `bridge_settings` row and all per-mode `bridge_chain_rules` rows exist with safe defaults. */
export async function ensureBridgePolicyDefaults(inputMode: unknown = "mainnet"): Promise<void> {
  const mode = parseNetworkMode(inputMode);
  const database = db();
  await database
    .insert(bridgeSettings)
    .values({ id: "default", networkMode: mode })
    .onConflictDoNothing({ target: [bridgeSettings.id, bridgeSettings.networkMode] });

  await database
    .insert(bridgeChainRules)
    .values(
      cctpChainListForMode(mode).map((chain) => ({
        chainId: chain.id,
        networkMode: mode,
        enabled: true,
        autoMintEnabled: true,
        maxSingleMintCents: 10,
        dailyCapCents: 1000,
        minRelayerReserveCents: 1000,
        platformFeeBps: chain.id === primaryChainIdForMode(mode) ? 0 : 5,
        recoverGasFee: chain.id !== primaryChainIdForMode(mode),
      })),
    )
    .onConflictDoNothing({ target: [bridgeChainRules.networkMode, bridgeChainRules.chainId] });
}

export async function getBridgePolicySnapshot(userId?: string, inputMode: unknown = "mainnet"): Promise<{
  dayUtc: string;
  settings: BridgeSettingsDTO;
  chainRules: Record<CctpChainId, BridgeChainRuleDTO>;
  todaySpend: Record<CctpChainId, BridgeDailySpendDTO>;
  userDailyAutoMints: number;
}> {
  const mode = parseNetworkMode(inputMode);
  await ensureBridgePolicyDefaults(mode);
  const database = db();
  const dayUtc = todayUtcDay();
  const dayStart = new Date(`${dayUtc}T00:00:00.000Z`);

  const [settingsRow, ruleRows, spendRows, userMintsRows] = await Promise.all([
    database
      .select()
      .from(bridgeSettings)
      .where(and(eq(bridgeSettings.id, "default"), eq(bridgeSettings.networkMode, mode)))
      .limit(1),
    database.select().from(bridgeChainRules).where(eq(bridgeChainRules.networkMode, mode)),
    database
      .select()
      .from(bridgeDailySpend)
      .where(and(eq(bridgeDailySpend.dayUtc, dayUtc), eq(bridgeDailySpend.networkMode, mode))),
    userId
      ? database
          .select({ count: sql<number>`count(*)::int` })
          .from(bridgeTransfers)
          .where(
            and(
              eq(bridgeTransfers.userId, userId),
              eq(bridgeTransfers.networkMode, mode),
              eq(bridgeTransfers.isManualClaim, false),
              eq(bridgeTransfers.status, "minted"),
              gte(bridgeTransfers.createdAt, dayStart),
            ),
          )
      : Promise.resolve([{ count: 0 }]),
  ]);

  const s = settingsRow[0];
  const settings: BridgeSettingsDTO = {
    bridgeEnabled: s?.bridgeEnabled ?? true,
    autoMintEnabled: s?.autoMintEnabled ?? true,
    minAutoMintUsdcUnits: s?.minAutoMintUsdcUnits ?? 1_000_000n,
    maxDailyUserAutoMints: s?.maxDailyUserAutoMints ?? 100,
    sponsorSolanaAtaRent: s?.sponsorSolanaAtaRent ?? true,
    gasBufferPct: s?.gasBufferPct ?? 15,
    treasuryEvmAddress: s?.treasuryEvmAddress ?? null,
    treasurySolanaAddress: s?.treasurySolanaAddress ?? null,
  };

  const chainRules = {} as Record<CctpChainId, BridgeChainRuleDTO>;
  const todaySpend = {} as Record<CctpChainId, BridgeDailySpendDTO>;

  for (const chain of cctpChainListForMode(mode)) {
    const r = ruleRows.find((row) => row.chainId === chain.id);
    chainRules[chain.id] = {
      chainId: chain.id,
      enabled: r?.enabled ?? true,
      autoMintEnabled: r?.autoMintEnabled ?? true,
      maxSingleMintCents: r?.maxSingleMintCents ?? 10,
      dailyCapCents: r?.dailyCapCents ?? 1000,
      minRelayerReserveCents: r?.minRelayerReserveCents ?? 1000,
      platformFeeBps: r?.platformFeeBps ?? (chain.id === primaryChainIdForMode(mode) ? 0 : 5),
      recoverGasFee: r?.recoverGasFee ?? chain.id !== primaryChainIdForMode(mode),
    };

    const sp = spendRows.find((row) => row.chainId === chain.id);
    todaySpend[chain.id] = {
      chainId: chain.id,
      spentCents: sp?.spentCents ?? 0,
      mintCount: sp?.mintCount ?? 0,
    };
  }

  return {
    dayUtc,
    settings,
    chainRules,
    todaySpend,
    userDailyAutoMints: userMintsRows[0]?.count ?? 0,
  };
}

export interface RecordBridgeBurnInput {
  userId: string;
  networkMode?: NetworkMode;
  burnTxHash: string;
  sourceChain: CctpChainId;
  destChain: CctpChainId;
  amountUnits: bigint;
  recipient: string;
  isManualClaim: boolean;
  feeUnits?: bigint;
  gasFeeUnits?: bigint;
  sourceGasFeeUnits?: bigint;
  destGasFeeUnits?: bigint;
  platformFeeUnits?: bigint;
  feeTxHash?: string | null;
  /** Destination mint gas (wei; lamports on Solana) reserved from the relayer while status is 'burned'. */
  reservedGasWei?: bigint;
  /** Circle Forwarding Service mints on the destination for this transfer. */
  forwarded?: boolean;
  /** maxFee used for the hook burn (forward + protocol fee ceiling). */
  forwardMaxFeeUnits?: bigint;
  /** Burned through FazerBridgeRouter: the fee moved inside the same transaction. */
  viaRouter?: boolean;
  idempotencyKey?: string | null;
}

export async function recordBridgeBurn(input: RecordBridgeBurnInput): Promise<void> {
  await db()
    .insert(bridgeTransfers)
    .values({
      userId: input.userId,
      networkMode: parseNetworkMode(input.networkMode),
      burnTxHash: input.burnTxHash,
      sourceChain: input.sourceChain,
      destChain: input.destChain,
      amountUnits: input.amountUnits,
      recipient: input.recipient,
      isManualClaim: input.isManualClaim,
      feeUnits: input.feeUnits ?? 0n,
      gasFeeUnits: input.gasFeeUnits ?? 0n,
      sourceGasFeeUnits: input.sourceGasFeeUnits ?? 0n,
      destGasFeeUnits: input.destGasFeeUnits ?? 0n,
      platformFeeUnits: input.platformFeeUnits ?? 0n,
      feeTxHash: input.feeTxHash ?? null,
      reservedGasWei: input.reservedGasWei ?? 0n,
      forwarded: input.forwarded ?? false,
      forwardMaxFeeUnits: input.forwardMaxFeeUnits ?? 0n,
      viaRouter: input.viaRouter ?? false,
      idempotencyKey: input.idempotencyKey ?? null,
      status: "burned",
    })
    .onConflictDoNothing({ target: [bridgeTransfers.networkMode, bridgeTransfers.burnTxHash] });
}

export type BridgeTransferRow = typeof bridgeTransfers.$inferSelect;

/** A burn attempt recorded under (user, idempotencyKey), for retry dedupe before anything is sent. */
export async function findBridgeTransferByKey(
  database: Database,
  userId: string,
  idempotencyKey: string,
  inputMode?: NetworkMode,
): Promise<BridgeTransferRow | null> {
  const mode = parseNetworkMode(inputMode);
  const [row] = await database
    .select()
    .from(bridgeTransfers)
    .where(
      and(eq(bridgeTransfers.userId, userId), eq(bridgeTransfers.networkMode, mode), eq(bridgeTransfers.idempotencyKey, idempotencyKey)),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Inserts the pending burn row under (user, idempotencyKey); "duplicate" when that key is taken, so
 * a retry racing the first insert can never send two bridge transactions.
 */
export async function insertPendingBridgeBurn(
  database: Database,
  input: RecordBridgeBurnInput & { idempotencyKey: string },
): Promise<BridgeTransferRow | "duplicate"> {
  const rows = await database
    .insert(bridgeTransfers)
    .values({
      userId: input.userId,
      networkMode: parseNetworkMode(input.networkMode),
      burnTxHash: input.burnTxHash,
      sourceChain: input.sourceChain,
      destChain: input.destChain,
      amountUnits: input.amountUnits,
      recipient: input.recipient,
      isManualClaim: input.isManualClaim,
      feeUnits: input.feeUnits ?? 0n,
      gasFeeUnits: input.gasFeeUnits ?? 0n,
      sourceGasFeeUnits: input.sourceGasFeeUnits ?? 0n,
      destGasFeeUnits: input.destGasFeeUnits ?? 0n,
      platformFeeUnits: input.platformFeeUnits ?? 0n,
      feeTxHash: input.feeTxHash ?? null,
      reservedGasWei: input.reservedGasWei ?? 0n,
      forwarded: input.forwarded ?? false,
      forwardMaxFeeUnits: input.forwardMaxFeeUnits ?? 0n,
      viaRouter: input.viaRouter ?? false,
      idempotencyKey: input.idempotencyKey,
      status: "burned",
    })
    .onConflictDoNothing({
      target: [bridgeTransfers.userId, bridgeTransfers.networkMode, bridgeTransfers.idempotencyKey],
      // The unique index is partial (idempotency_key IS NOT NULL); the arbiter must match it.
      where: sql`${bridgeTransfers.idempotencyKey} is not null`,
    })
    .returning();
  return rows[0] ?? "duplicate";
}

export async function updatePendingBridgeBurnHash(
  pendingKey: string,
  realBurnTxHash: string,
  feeTxHash?: string | null,
  inputMode: unknown = "mainnet",
): Promise<void> {
  await db()
    .update(bridgeTransfers)
    .set({
      burnTxHash: realBurnTxHash,
      ...(feeTxHash ? { feeTxHash } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(bridgeTransfers.burnTxHash, pendingKey), eq(bridgeTransfers.networkMode, parseNetworkMode(inputMode))));
}

/** Records the post-burn platform-fee transfer hash; the fee transfer happens after the burn. */
export async function updateBridgeFeeTxHash(burnTxHash: string, feeTxHash: string, inputMode: unknown = "mainnet"): Promise<void> {
  await db()
    .update(bridgeTransfers)
    .set({ feeTxHash, updatedAt: new Date() })
    .where(and(eq(bridgeTransfers.burnTxHash, burnTxHash), eq(bridgeTransfers.networkMode, parseNetworkMode(inputMode))));
}

export async function deletePendingBridgeBurn(pendingKey: string, inputMode: unknown = "mainnet"): Promise<void> {
  await db()
    .delete(bridgeTransfers)
    .where(and(eq(bridgeTransfers.burnTxHash, pendingKey), eq(bridgeTransfers.networkMode, parseNetworkMode(inputMode))));
}

export async function recordSponsoredMint(input: {
  burnTxHash: string;
  destChain: CctpChainId;
  mintTxHash: string;
  estimatedFeeUsd: number;
  /** Actual on-chain cost from the mint receipt, in USD cents; falls back to the estimate. */
  actualCostCents?: number;
  networkMode?: NetworkMode;
}): Promise<void> {
  const mode = parseNetworkMode(input.networkMode);
  const chains = cctpChainsForMode(mode);
  const database = db();
  const dayUtc = todayUtcDay();
  const cents =
    input.actualCostCents !== undefined && input.actualCostCents > 0
      ? Math.round(input.actualCostCents)
      : Math.max(1, Math.round(input.estimatedFeeUsd * 100));

  await database.transaction(async (tx) => {
    await tx
      .insert(bridgeDailySpend)
      .values({
        dayUtc,
        networkMode: mode,
        chainId: input.destChain,
        spentCents: cents,
        mintCount: 1,
      })
      .onConflictDoUpdate({
        target: [bridgeDailySpend.dayUtc, bridgeDailySpend.networkMode, bridgeDailySpend.chainId],
        set: {
          spentCents: sql`${bridgeDailySpend.spentCents} + ${cents}`,
          mintCount: sql`${bridgeDailySpend.mintCount} + 1`,
          updatedAt: new Date(),
        },
      });

    const [updated] = await tx
      .update(bridgeTransfers)
      .set({
        status: "minted" satisfies BridgeTransferStatus,
        mintTxHash: input.mintTxHash,
        sponsoredGasCents: cents,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(and(eq(bridgeTransfers.burnTxHash, input.burnTxHash), eq(bridgeTransfers.networkMode, mode)))
      .returning();
    return updated;
  }).then(async (updated) => {
    if (!updated) return;
    const destName = chains[updated.destChain as CctpChainId]?.name ?? updated.destChain;
    await notifySafe(db(), {
      userId: updated.userId,
      networkMode: mode,
      type: "payment",
      title: "CCTP Bridge Completed",
      body: `Minted ${formatUsdc(updated.amountUnits)} USDC on ${destName}.`,
      dedupeKey: `bridge-mint:${input.mintTxHash.toLowerCase()}`,
      metadata: {
        category: "bridge",
        actionUrl: "/bridge?tab=history",
        actionLabel: "View Bridge",
        sourceChain: updated.sourceChain,
        destChain: updated.destChain,
        amountUsdc: formatUsdc(updated.amountUnits),
        status: "Completed",
      },
    });
  });
}

export async function markBridgeMintedByUser(
  burnTxHash: string,
  mintTxHash: string | null,
  inputMode: unknown = "mainnet",
): Promise<void> {
  const mode = parseNetworkMode(inputMode);
  const [updated] = await db()
    .update(bridgeTransfers)
    .set({
      status: "minted" satisfies BridgeTransferStatus,
      mintTxHash: mintTxHash || null,
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(and(eq(bridgeTransfers.burnTxHash, burnTxHash), eq(bridgeTransfers.networkMode, mode)))
    .returning();
  if (updated) {
    const destName = cctpChainsForMode(mode)[updated.destChain as CctpChainId]?.name ?? updated.destChain;
    await notifySafe(db(), {
      userId: updated.userId,
      networkMode: mode,
      type: "payment",
      title: "CCTP Bridge Completed",
      body: `Minted ${formatUsdc(updated.amountUnits)} USDC on ${destName}.`,
      dedupeKey: `bridge-mint:${(mintTxHash || burnTxHash).toLowerCase()}`,
      metadata: {
        category: "bridge",
        actionUrl: "/bridge?tab=history",
        actionLabel: "View Bridge",
        sourceChain: updated.sourceChain,
        destChain: updated.destChain,
        amountUsdc: formatUsdc(updated.amountUnits),
        status: "Completed",
      },
    });
  }
}

/**
 * Only short, user-safe text ever lands in bridge_transfers.error_message, raw drizzle/pg errors
 * ("Failed query: …"), RPC bodies and stack text are collapsed to a friendly string while the real
 * error is logged server-side by the caller.
 */
export function sanitizeBridgeErrorMessage(message: string, destName?: string): string {
  const first = message.split("\n", 1)[0] ?? message;
  if (/failed query|pg|sql|drizzle|ECONN|ETIMEDOUT|fetch failed|timeout|statement/i.test(first)) {
    return "Temporary error, retrying automatically";
  }
  if (/revert|execution reverted/i.test(first)) {
    return destName ? `Mint reverted on ${destName}` : "Mint reverted on the destination chain";
  }
  const trimmed = first.trim().slice(0, 140);
  return trimmed.length > 0 ? trimmed : "Temporary error, retrying automatically";
}

export async function markBridgeFailed(burnTxHash: string, errorMessage: string, inputMode: unknown = "mainnet"): Promise<void> {
  await db()
    .update(bridgeTransfers)
    .set({
      status: "failed" satisfies BridgeTransferStatus,
      errorMessage: sanitizeBridgeErrorMessage(errorMessage),
      updatedAt: new Date(),
    })
    .where(and(
      eq(bridgeTransfers.burnTxHash, burnTxHash),
      eq(bridgeTransfers.networkMode, parseNetworkMode(inputMode)),
      ne(bridgeTransfers.status, "minted"),
    ));
}

/** After this many mint attempts a stuck auto-mint is marked failed so the user self-claims. */
export const MAX_MINT_ATTEMPTS = 12;

/** Exponential backoff between sponsored mint retries: 2^attempts minutes, capped at 60. */
export function mintRetryDelayMs(attempts: number): number {
  return Math.min(2 ** Math.max(0, attempts), 60) * 60_000;
}

/**
 * A sponsored mint attempt failed: count it, store why, and schedule the retry. When attempts hit
 * MAX_MINT_ATTEMPTS the transfer is marked failed instead and the user is told to claim it themselves.
 */
export async function recordMintAttemptError(
  transfer: BridgeTransferRow,
  message: string,
  database: Database = db(),
): Promise<void> {
  const mode = parseNetworkMode(transfer.networkMode);
  const chains = cctpChainsForMode(mode);
  const attempts = transfer.mintAttempts + 1;
  if (attempts >= MAX_MINT_ATTEMPTS) {
    await database
      .update(bridgeTransfers)
      .set({
        status: "failed" satisfies BridgeTransferStatus,
        errorMessage: sanitizeBridgeErrorMessage(
          message,
          chains[transfer.destChain as CctpChainId]?.shortName,
        ),
        updatedAt: new Date(),
      })
      .where(and(
        eq(bridgeTransfers.burnTxHash, transfer.burnTxHash),
        eq(bridgeTransfers.networkMode, mode),
        ne(bridgeTransfers.status, "minted"),
      ));
    await notifySafe(database, {
      userId: transfer.userId,
      networkMode: mode,
      type: "payment",
      title: "Bridge needs your action",
      body: "We couldn't finish your bridge automatically. Claim it yourself in Bridge History.",
      dedupeKey: `bridge-failed:${transfer.burnTxHash.toLowerCase()}`,
      metadata: {
        category: "bridge",
        actionUrl: "/bridge?tab=history",
        actionLabel: "View Bridge",
        sourceChain: transfer.sourceChain,
        destChain: transfer.destChain,
        amountUsdc: formatUsdc(transfer.amountUnits),
        status: "Action needed",
      },
    });
    return;
  }
  await database
    .update(bridgeTransfers)
    .set({
      mintAttempts: attempts,
      nextAttemptAt: new Date(Date.now() + mintRetryDelayMs(attempts)),
      errorMessage: sanitizeBridgeErrorMessage(
        message,
        chains[transfer.destChain as CctpChainId]?.shortName,
      ),
      updatedAt: new Date(),
    })
    .where(and(eq(bridgeTransfers.burnTxHash, transfer.burnTxHash), eq(bridgeTransfers.networkMode, mode)));
}

/** The relayer can't cover the mint right now: keep the row retryable but push the next attempt out. */
export async function deferMintAttempt(burnTxHash: string, delayMs = 10 * 60_000, inputMode: unknown = "mainnet"): Promise<void> {
  await db()
    .update(bridgeTransfers)
    .set({ nextAttemptAt: new Date(Date.now() + delayMs), updatedAt: new Date() })
    .where(and(eq(bridgeTransfers.burnTxHash, burnTxHash), eq(bridgeTransfers.networkMode, parseNetworkMode(inputMode))));
}

export interface BridgePolicyDecision {
  forceReason: BridgeForceReason;
  policyMessage?: string;
  /** The transfer must be refused outright (below the sponsored minimum), not just made manual. */
  refuse: boolean;
}

/**
 * The admin-rule decision, pure so it is unit-testable without RPC: which sponsored mints are refused,
 * forced to manual claim, or allowed, given the snapshot and live gas facts.
 */
export function decideBridgePolicy(p: {
  bridgeDisabled: boolean;
  autoMintDisabled: boolean;
  destShortName: string;
  /** destRule.recoverGasFee === false, the relayer pays, so admin caps apply. */
  isFreeSponsoredRoute: boolean;
  /** Circle Forwarding Service mints for us: no sponsorship, no caps, no quota, no manual claim. */
  forwarded?: boolean;
  amountUnits?: bigint;
  userDailyAutoMints: number;
  todaySpentCents: number;
  estimatedCents: number;
  relayerHasGas: boolean;
  solanaAtaMissing: boolean;
  settings: Pick<BridgeSettingsDTO, "minAutoMintUsdcUnits" | "maxDailyUserAutoMints" | "bridgeEnabled">;
  destRule: Pick<BridgeChainRuleDTO, "maxSingleMintCents" | "dailyCapCents">;
}): BridgePolicyDecision {
  if (p.bridgeDisabled) {
    return {
      forceReason: "policy_disabled",
      refuse: false,
      policyMessage: !p.settings.bridgeEnabled
        ? "Bridge is temporarily paused by admin"
        : `${p.destShortName} bridge is temporarily paused`,
    };
  }
  if (p.autoMintDisabled && !p.forwarded) {
    return { forceReason: "policy_disabled", refuse: false, policyMessage: "Required: auto-mint paused by policy" };
  }
  // Forwarded transfers never need our relayer or the user's destination gas, so none of the
  // sponsored-route guards apply.
  if (p.forwarded) {
    return { forceReason: null, refuse: false };
  }
  if (p.isFreeSponsoredRoute) {
    if (p.amountUnits !== undefined && p.amountUnits > 0n && p.amountUnits < p.settings.minAutoMintUsdcUnits) {
      return {
        forceReason: "below_minimum",
        refuse: true,
        policyMessage: `Minimum bridge amount is ${formatUsdc(p.settings.minAutoMintUsdcUnits)} USDC`,
      };
    }
    if (p.estimatedCents > p.destRule.maxSingleMintCents) {
      return { forceReason: "high_gas_fee", refuse: false, policyMessage: "Required: destination gas fee is high" };
    }
    if (p.todaySpentCents + p.estimatedCents > p.destRule.dailyCapCents) {
      return { forceReason: "daily_cap_reached", refuse: false, policyMessage: "Required: daily sponsored gas budget reached" };
    }
    if (!p.relayerHasGas) {
      return { forceReason: "relayer_low_gas", refuse: false, policyMessage: "Required: backend relayer gas low on destination" };
    }
    if (p.userDailyAutoMints >= p.settings.maxDailyUserAutoMints) {
      return {
        forceReason: "user_limit_reached",
        refuse: false,
        policyMessage: `Required: daily limit (${p.settings.maxDailyUserAutoMints} free mints) reached`,
      };
    }
  } else if (!p.relayerHasGas) {
    return { forceReason: "relayer_low_gas", refuse: false, policyMessage: "Required: backend relayer gas low on destination" };
  }
  if (p.solanaAtaMissing) {
    return { forceReason: "solana_ata_rent", refuse: false, policyMessage: "Required: first-time Solana USDC ATA rent" };
  }
  return { forceReason: null, refuse: false };
}

/** Relayer gas available to one in-flight row after subtracting only the other rows' reservations. */
export function unreservedRelayerGasForRow(params: {
  relayerWei: bigint;
  reservedWei: bigint;
  rowReservedWei: bigint;
}): bigint {
  const otherReservedWei = params.reservedWei > params.rowReservedWei ? params.reservedWei - params.rowReservedWei : 0n;
  return params.relayerWei > otherReservedWei ? params.relayerWei - otherReservedWei : 0n;
}

/** The reserved destination gas (wei/lamports) still held by in-flight auto-mints on `destChain`. */
export async function reservedRelayerGasWei(destChain: CctpChainId, database: Database = db(), inputMode: unknown = "mainnet"): Promise<bigint> {
  const [row] = await database
    .select({ reserved: sql<string>`coalesce(sum(${bridgeTransfers.reservedGasWei}), 0)::text` })
    .from(bridgeTransfers)
    .where(
      and(
        eq(bridgeTransfers.destChain, destChain),
        eq(bridgeTransfers.networkMode, parseNetworkMode(inputMode)),
        eq(bridgeTransfers.status, "burned"),
        eq(bridgeTransfers.isManualClaim, false),
      ),
    );
  return BigInt(row?.reserved ?? "0");
}

export async function updateBridgeSettings(patch: Partial<BridgeSettingsDTO>, inputMode: unknown = "mainnet"): Promise<BridgeSettingsDTO> {
  const mode = parseNetworkMode(inputMode);
  await ensureBridgePolicyDefaults(mode);
  const [updated] = await db()
    .update(bridgeSettings)
    .set({
      ...patch,
      updatedAt: new Date(),
    })
    .where(and(eq(bridgeSettings.id, "default"), eq(bridgeSettings.networkMode, mode)))
    .returning();

  return {
    bridgeEnabled: updated.bridgeEnabled,
    autoMintEnabled: updated.autoMintEnabled,
    minAutoMintUsdcUnits: updated.minAutoMintUsdcUnits,
    maxDailyUserAutoMints: updated.maxDailyUserAutoMints,
    sponsorSolanaAtaRent: updated.sponsorSolanaAtaRent,
    gasBufferPct: updated.gasBufferPct,
    treasuryEvmAddress: updated.treasuryEvmAddress ?? null,
    treasurySolanaAddress: updated.treasurySolanaAddress ?? null,
  };
}

export async function updateBridgeChainRule(
  chainId: CctpChainId,
  patch: Partial<Omit<BridgeChainRuleDTO, "chainId">>,
  inputMode: unknown = "mainnet",
): Promise<BridgeChainRuleDTO> {
  const mode = parseNetworkMode(inputMode);
  await ensureBridgePolicyDefaults(mode);
  const [updated] = await db()
    .update(bridgeChainRules)
    .set({
      ...patch,
      updatedAt: new Date(),
    })
    .where(and(eq(bridgeChainRules.chainId, chainId), eq(bridgeChainRules.networkMode, mode)))
    .returning();

  return {
    chainId: updated.chainId as CctpChainId,
    enabled: updated.enabled,
    autoMintEnabled: updated.autoMintEnabled,
    maxSingleMintCents: updated.maxSingleMintCents,
    dailyCapCents: updated.dailyCapCents,
    minRelayerReserveCents: updated.minRelayerReserveCents,
    platformFeeBps: updated.platformFeeBps,
    recoverGasFee: updated.recoverGasFee,
  };
}

export async function listAdminBridgeOps(inputMode: unknown = "mainnet") {
  const database = db();
  const mode = parseNetworkMode(inputMode);
  const [transfers, audits] = await Promise.all([
    database.select().from(bridgeTransfers).where(eq(bridgeTransfers.networkMode, mode)).orderBy(desc(bridgeTransfers.createdAt)).limit(25),
    database.select().from(adminAuditLogs).orderBy(desc(adminAuditLogs.createdAt)).limit(20),
  ]);
  return { transfers, audits };
}

/** Resolves the Fazer treasury address that receives source-chain USDC fees (falls back to relayer). */
export function resolveBridgeTreasuryAddress(
  sourceChainId: CctpChainId,
  settings: Pick<BridgeSettingsDTO, "treasuryEvmAddress" | "treasurySolanaAddress">,
  inputMode: unknown = "mainnet",
): string | null {
  const mode = parseNetworkMode(inputMode);
  if (cctpChainsForMode(mode)[sourceChainId].isSolana) {
    return resolveIsolatedTreasuryAddress({
      isSolana: true,
      configuredTreasury: settings.treasurySolanaAddress,
      envTreasury: mode === "testnet" ? process.env.FAZER_TREASURY_SOLANA_TESTNET_ADDRESS : process.env.FAZER_TREASURY_SOLANA_ADDRESS,
      hotRelayerAddress: getSolanaBridgeRelayerKeypair(mode)?.publicKey.toBase58() ?? null,
    });
  }
  return resolveIsolatedTreasuryAddress({
    isSolana: false,
    configuredTreasury: settings.treasuryEvmAddress,
    envTreasury: mode === "testnet" ? process.env.FAZER_TREASURY_EVM_TESTNET_ADDRESS : process.env.FAZER_TREASURY_EVM_ADDRESS,
    hotRelayerAddress: getBridgeRelayerAccount(mode)?.address ?? null,
  });
}

export function computeBridgeFeeBreakdown(params: {
  destChainId: CctpChainId;
  sourceChainId?: CctpChainId;
  sourceGasFeeUnits?: bigint;
  estimatedFeeUsd: number;
  amountUnits: bigint;
  isManualClaim: boolean;
  fastTransferSupported?: boolean;
  fastTransferRequested?: boolean;
  fastFeeBps?: number;
  settings: BridgeSettingsDTO;
  destRule: BridgeChainRuleDTO;
  networkMode?: NetworkMode;
}): BridgeFeeBreakdown {
  const {
    destChainId,
    sourceChainId,
    sourceGasFeeUnits = 0n,
    estimatedFeeUsd,
    amountUnits,
    isManualClaim,
    fastTransferSupported = false,
    fastTransferRequested = true,
    fastFeeBps = 0,
    settings,
    destRule,
  } = params;
  const gasBufferPct = Math.max(0, settings.gasBufferPct);
  const treasuryAvailable = sourceChainId
    ? Boolean(resolveBridgeTreasuryAddress(sourceChainId, settings, params.networkMode))
    : Boolean(resolveBridgeTreasuryAddress("arc", settings, params.networkMode));

  const destGasFeeUnits =
    !isManualClaim && destRule.recoverGasFee && estimatedFeeUsd > 0
      ? BigInt(Math.ceil(estimatedFeeUsd * (1 + gasBufferPct / 100) * 1_000_000))
      : 0n;

  const gasFeeUnits = sourceGasFeeUnits + destGasFeeUnits;
  const isArcFree =
    destChainId === "arc" &&
    destRule.platformFeeBps === 0 &&
    !destRule.recoverGasFee &&
    sourceGasFeeUnits === 0n;

  const platformFeeUnits =
    amountUnits > 0n && destRule.platformFeeBps > 0
      ? (amountUnits * BigInt(destRule.platformFeeBps) + 9_999n) / 10_000n
      : 0n;

  const totalFeeUnits = gasFeeUnits + platformFeeUnits;
  const netBurnUnits = amountUnits > totalFeeUnits ? amountUnits - totalFeeUnits : 0n;

  const fastTransferEnabled = Boolean(fastTransferSupported && fastTransferRequested);
  const fastFeeUnits =
    fastTransferEnabled && netBurnUnits > 0n && fastFeeBps > 0
      ? computeBpsCeiling(netBurnUnits, fastFeeBps)
      : 0n;
  const netReceiveUnits = netBurnUnits > fastFeeUnits ? netBurnUnits - fastFeeUnits : 0n;

  return {
    isArcFree,
    recoverGasFee: destRule.recoverGasFee || sourceGasFeeUnits > 0n,
    platformFeeBps: destRule.platformFeeBps,
    gasBufferPct,
    sourceGasFeeUsdc: Number(sourceGasFeeUnits) / 1_000_000,
    sourceGasFeeUnits: sourceGasFeeUnits.toString(),
    destGasFeeUsdc: Number(destGasFeeUnits) / 1_000_000,
    destGasFeeUnits: destGasFeeUnits.toString(),
    gasFeeUsdc: Number(gasFeeUnits) / 1_000_000,
    gasFeeUnits: gasFeeUnits.toString(),
    platformFeeUsdc: Number(platformFeeUnits) / 1_000_000,
    platformFeeUnits: platformFeeUnits.toString(),
    fastTransferSupported,
    fastTransferEnabled,
    fastFeeBps,
    fastFeeUsdc: Number(fastFeeUnits) / 1_000_000,
    fastFeeUnits: fastFeeUnits.toString(),
    totalFeeUsdc: Number(totalFeeUnits) / 1_000_000,
    totalFeeUnits: totalFeeUnits.toString(),
    netReceiveUsdc: Number(netReceiveUnits) / 1_000_000,
    netReceiveUnits: netReceiveUnits.toString(),
    treasuryAvailable,
  };
}

/**
 * Combines live chain gas estimation with DB-backed admin rules (daily chain cap,
 * per-user daily limit, minimum USDC amount, relayer reserve, and Solana ATA rent policy).
 */
export async function evaluateBridgeGasQuote(
  destChainId: CctpChainId,
  userAddress?: string | null,
  options?: {
    userId?: string;
    amountUnits?: bigint;
    sourceChainId?: CctpChainId;
    isManualClaim?: boolean;
    fastTransfer?: boolean;
    networkMode?: NetworkMode;
  },
): Promise<BridgeGasQuote> {
  const mode = parseNetworkMode(options?.networkMode);
  const chains = cctpChainsForMode(mode);
  const sourceDomain = options?.sourceChainId
    ? chains[options.sourceChainId].domainId
    : null;
  const destDomain = chains[destChainId].domainId;

  const [baseQuote, snapshot, cctpFees, arcQuota] = await Promise.all([
    getBridgeGasQuote(destChainId, userAddress, mode),
    getBridgePolicySnapshot(options?.userId, mode),
    sourceDomain !== null && sourceDomain !== destDomain
      ? fetchCctpV2Fees(sourceDomain, destDomain, mode)
      : Promise.resolve({ fastTransferSupported: false, fastFeeBps: 0 }),
    options?.userId
      ? getArcDailyQuota(db(), options.userId, undefined, undefined, mode).catch(() => ({
          dayUtc: todayUtcDay(),
          used: 0,
          limit: 50,
          remaining: 50,
          isFreeAvailable: true,
        }))
      : Promise.resolve({
          dayUtc: todayUtcDay(),
          used: 0,
          limit: 50,
          remaining: 50,
          isFreeAvailable: true,
        }),
  ]);

  const { settings, chainRules, userDailyAutoMints, todaySpend } = snapshot;
  const destRule = chainRules[destChainId];
  const sourceRule = options?.sourceChainId ? chainRules[options.sourceChainId] : undefined;
  let bridgeDisabled =
    !settings.bridgeEnabled || !destRule.enabled || Boolean(sourceRule && !sourceRule.enabled);

  // Measure real source-chain gas/rent + verify source relayer liquidity BEFORE enabling the bridge:
  // - Arc source: $0 within 50/day free quota; exact Arc gas (~$0.004 USDC, 0% Fazer fee) on tx #51+.
  // - Non-Arc EVM source: exact L2 + OP Stack L1 calldata cost converted to USDC.
  // - Solana source: exact CCTP V2 MessageSent event account rent (~528 bytes) + tx fee converted to USDC.
  let sourceGasFeeUnits = 0n;
  let estimatedSourceGasWei = 0n;
  let sourceRelayerHasGas = true;
  let sourceRelayerMessage: string | undefined;

  if (options?.sourceChainId && options.sourceChainId !== destChainId) {
    const srcId = options.sourceChainId;
    const srcCfg = chains[srcId];
    if (srcCfg.isSolana) {
      const solGas = await estimateSolanaActionGas({
        kind: "bridge_burn",
        bufferPct: settings.gasBufferPct,
        networkMode: mode,
      });
      estimatedSourceGasWei = solGas.totalBufferedLamports;
      sourceGasFeeUnits = solGas.usdcFeeUnits;
      const srcHealth = await checkRelayerHealth("solana", estimatedSourceGasWei, db(), mode);
      sourceRelayerHasGas = srcHealth.healthy;
      sourceRelayerMessage = srcHealth.reason;
    } else if (srcCfg.gaslessRouter && srcCfg.chain) {
      const dummyFrom = (getBridgeRelayerAccount(mode)?.address ??
        "0x0000000000000000000000000000000000000001") as Address;
      const dummyCalldata = buildDummyGaslessBridgeCalldata({
        from: dummyFrom,
        amountUnits: options.amountUnits && options.amountUnits > 100_000n ? options.amountUnits : 10_000_000n,
        feeUnits: 10_000n,
        destinationDomain: destDomain,
        mintRecipientBytes32: addressToBytes32(dummyFrom),
        maxFeeUnits: 1_000n,
        minFinalityThreshold: 1000,
        hookData: bridgeUsesForwarding(srcId, destChainId, mode) ? cctpForwardHookData() : undefined,
      });
      const evmGas = await estimateEvmActionGas({
        chainId: srcId,
        to: srcCfg.gaslessRouter,
        data: dummyCalldata,
        fallbackGasLimit: 320_000n,
        bufferPct: settings.gasBufferPct,
        networkMode: mode,
      });
      estimatedSourceGasWei = evmGas.totalBufferedWei;
      sourceGasFeeUnits =
        srcId === "arc" && arcQuota.isFreeAvailable ? 0n : evmGas.usdcFeeUnits;
      const srcHealth = await checkRelayerHealth(srcId, estimatedSourceGasWei, db(), mode);
      sourceRelayerHasGas = srcHealth.healthy;
      sourceRelayerMessage = srcHealth.reason;
    }
  }

  if (!sourceRelayerHasGas) {
    bridgeDisabled = true;
  }

  // Solana destination ATA check, needed by the forwarding fee query (includeRecipientSetup)
  // and by the sponsored-route policy decision.
  let solanaAtaMissing = false;
  if (destChainId === "solana" && userAddress) {
    try {
      const ata = await getAssociatedTokenAddress(solanaUsdcMintForMode(mode), new PublicKey(userAddress));
      const info = await solanaConnection(mode).getAccountInfo(ata, "confirmed");
      solanaAtaMissing = info === null;
    } catch {
      solanaAtaMissing = false;
    }
  }

  // Forwarding Service route: Circle mints the destination for a USDC fee, so our relayer never
  // pays gas there. If the forward fee query has no usable tier we silently fall back to the
  // Phase 0 sponsored/manual relayer path, the user is never blocked by a quote outage.
  let forwarded =
    options?.sourceChainId !== undefined && bridgeUsesForwarding(options.sourceChainId, destChainId, mode);
  let forwardTier: CctpV2ForwardFeeTier | null = null;
  if (forwarded && sourceDomain !== null) {
    const tiers = await fetchCctpV2ForwardFees(sourceDomain, destDomain, {
      includeRecipientSetup: destChainId === "solana" && solanaAtaMissing,
      networkMode: mode,
    });
    forwardTier = tiers ? pickForwardFeeTier(tiers, options?.fastTransfer ?? true) : null;
    if (!forwardTier) {
      forwarded = false;
    }
  }

  const estimatedCents = Math.max(1, Math.round(baseQuote.estimatedFeeUsd * 100));
  const relayerCents = Math.round((baseQuote.relayerBalanceUsd ?? 0) * 100);

  // The relayer's spendable gas is what it holds minus what in-flight auto-mints on this chain
  // already reserved; the reservation frees when a row leaves 'burned'. Forwarded rows never
  // reserve, so skip the query entirely.
  const reservedWei = forwarded ? 0n : await reservedRelayerGasWei(destChainId, db(), mode);
  const baseDestGasWei = BigInt(baseQuote.estimatedGasWei ?? "0");
  const estimatedDestGasBufferedWei =
    (baseDestGasWei * BigInt(100 + Math.max(0, settings.gasBufferPct)) + 99n) / 100n;
  const relayerWei = BigInt(baseQuote.relayerBalanceWei ?? "0");
  const availableRelayerWei = relayerWei > reservedWei ? relayerWei - reservedWei : 0n;
  const hasTxRunway = baseDestGasWei > 0n && availableRelayerWei >= baseDestGasWei * 25n;
  const relayerHasGas =
    baseQuote.relayerHasGas &&
    availableRelayerWei >= estimatedDestGasBufferedWei &&
    (relayerCents >= destRule.minRelayerReserveCents || hasTxRunway);
  const isHighGasFee = estimatedCents > destRule.maxSingleMintCents;

  // Anti-bot daily free limit (e.g. 100/day) applies ONLY to free sponsored routes (Arc);
  // paid-gas routes recover gas + 0.05% in USDC so they are never blocked by free-mint quotas.
  const isFreeSponsoredRoute = !destRule.recoverGasFee;

  const decision = decideBridgePolicy({
    bridgeDisabled,
    autoMintDisabled: !settings.autoMintEnabled || !destRule.autoMintEnabled,
    destShortName: chains[destChainId].shortName,
    isFreeSponsoredRoute,
    forwarded,
    amountUnits: options?.amountUnits,
    userDailyAutoMints: options?.userId ? userDailyAutoMints : 0,
    todaySpentCents: todaySpend[destChainId]?.spentCents ?? 0,
    estimatedCents,
    relayerHasGas,
    solanaAtaMissing,
    settings,
    destRule,
  });
  const { forceReason, policyMessage, refuse } = decision;

  if (!relayerHasGas && !bridgeDisabled) {
    // Low relayer gas silently breaks every sponsored mint on this chain, alert ops once an hour.
    void sendAlerts(
      db(),
      [
        {
          key: `bridge-relayer-gas:${mode}:${destChainId}`,
          text: `bridge relayer gas low on ${chains[destChainId].name} (${mode}): ${baseQuote.relayerBalanceUsd?.toFixed(2) ?? "0"} USD left, ${reservedWei} base units reserved by in-flight mints`,
        },
      ],
      { webhookUrl: process.env.ALERT_WEBHOOK_URL },
    ).catch((err) => log.error("bridge relayer alert failed", { error: String(err) }));
  }

  const forceManualClaim = forceReason !== null && !refuse && sourceRelayerHasGas;
  let feeBreakdown = computeBridgeFeeBreakdown({
    destChainId,
    sourceChainId: options?.sourceChainId,
    sourceGasFeeUnits,
    estimatedFeeUsd: baseQuote.estimatedFeeUsd,
    amountUnits: options?.amountUnits ?? 0n,
    isManualClaim: Boolean(options?.isManualClaim || forceManualClaim),
    fastTransferSupported: cctpFees.fastTransferSupported,
    fastTransferRequested: options?.fastTransfer ?? true,
    fastFeeBps: cctpFees.fastFeeBps,
    settings,
    destRule,
    networkMode: mode,
  });

  if (forwarded && forwardTier) {
    // Forwarded routes pay no destination relayer gas: Circle takes its forward+protocol fee on mint,
    // while Fazer still recovers any non-Arc source burn gas + 0.05% platform fee on the source chain.
    const amountUnits = options?.amountUnits ?? 0n;
    const platformFeeUnits = BigInt(feeBreakdown.platformFeeUnits);
    const fazerSourceFeeUnits = sourceGasFeeUnits + platformFeeUnits;
    const burnAmountUnits =
      amountUnits > fazerSourceFeeUnits ? amountUnits - fazerSourceFeeUnits : 0n;
    const maxFeeUnits = forwardMaxFeeUnits(burnAmountUnits, forwardTier);
    const fastEnabled = forwardTier.finalityThreshold === 1000 && (options?.fastTransfer ?? true);
    const netReceiveUnits = burnAmountUnits > maxFeeUnits ? burnAmountUnits - maxFeeUnits : 0n;
    feeBreakdown = {
      ...feeBreakdown,
      forwarded: true,
      forwardMaxFeeUnits: maxFeeUnits.toString(),
      forwardFeeMedUnits: forwardTier.forwardFee.med.toString(),
      sourceGasFeeUsdc: Number(sourceGasFeeUnits) / 1_000_000,
      sourceGasFeeUnits: sourceGasFeeUnits.toString(),
      destGasFeeUsdc: 0,
      destGasFeeUnits: "0",
      gasFeeUsdc: Number(sourceGasFeeUnits) / 1_000_000,
      gasFeeUnits: sourceGasFeeUnits.toString(),
      fastTransferSupported: true,
      fastTransferEnabled: fastEnabled,
      fastFeeBps: 0,
      fastFeeUsdc: Number(maxFeeUnits) / 1_000_000,
      fastFeeUnits: maxFeeUnits.toString(),
      totalFeeUsdc: Number(fazerSourceFeeUnits) / 1_000_000,
      totalFeeUnits: fazerSourceFeeUnits.toString(),
      netReceiveUsdc: Number(netReceiveUnits) / 1_000_000,
      netReceiveUnits: netReceiveUnits.toString(),
    };
  }

  let quoteToken: string | undefined;
  if (
    options?.userId &&
    options.sourceChainId &&
    options.amountUnits &&
    options.amountUnits > 0n
  ) {
    try {
      quoteToken = signActionQuoteToken({
        userId: options.userId,
        networkMode: mode,
        action: "bridge",
        sourceChain: options.sourceChainId,
        destChain: destChainId,
        inputAmountUnits: options.amountUnits.toString(),
        walletDebitUnits: options.amountUnits.toString(),
        recipientReceiveUnits: feeBreakdown.netReceiveUnits,
        fazerTotalFeeUnits: feeBreakdown.totalFeeUnits,
        sourceGasFeeUnits: feeBreakdown.sourceGasFeeUnits ?? "0",
        destGasFeeUnits: feeBreakdown.destGasFeeUnits ?? "0",
        platformFeeUnits: feeBreakdown.platformFeeUnits,
        feeMode: BigInt(feeBreakdown.totalFeeUnits) === 0n ? "sponsored" : "deducted_from_amount",
        forwarded,
        fastTransferEnabled: feeBreakdown.fastTransferEnabled,
        fastFeeUnits: feeBreakdown.fastFeeUnits,
        fastFeeBps: feeBreakdown.fastFeeBps,
        solanaAtaMissing,
        manualClaim: Boolean(options.isManualClaim || forceManualClaim),
        ...(userAddress
          ? {
              recipient: chains[destChainId].isSolana
                ? userAddress.trim()
                : userAddress.toLowerCase(),
            }
          : {}),
        estimatedSourceGasWei: estimatedSourceGasWei.toString(),
        estimatedDestGasWei: estimatedDestGasBufferedWei.toString(),
      });
    } catch {
      quoteToken = undefined;
    }
  }

  return {
    ...baseQuote,
    estimatedGasWei: estimatedDestGasBufferedWei.toString(),
    estimatedSourceGasWei: estimatedSourceGasWei.toString(),
    sourceRelayerHasGas,
    arcQuota: {
      used: arcQuota.used,
      limit: arcQuota.limit,
      remaining: arcQuota.remaining,
      isFreeAvailable: arcQuota.isFreeAvailable,
    },
    ...(quoteToken ? { quoteToken } : {}),
    forwarded,
    solanaAtaMissing,
    isHighGasFee,
    relayerHasGas,
    forceManualClaim,
    forceReason,
    policyMessage: !sourceRelayerHasGas ? sourceRelayerMessage : policyMessage,
    bridgeDisabled,
    feeBreakdown,
  };
}

export async function getBridgeRelayerBalancesSnapshot(inputMode: unknown = "mainnet"): Promise<
  Record<CctpChainId, { nativeBalance: string; symbol: string; address: string | null }>
> {
  const mode = parseNetworkMode(inputMode);
  const evmRelayer = getBridgeRelayerAccount(mode);
  const solRelayer = getSolanaBridgeRelayerKeypair(mode);
  const entries = await Promise.all(
    cctpChainListForMode(mode).map(async (chain) => {
      if (chain.isSolana) {
        if (!solRelayer) {
          return [chain.id, { nativeBalance: "0.0000", symbol: chain.gasSymbol, address: null }] as const;
        }
        const lamports = await solanaConnection(mode)
          .getBalance(solRelayer.publicKey, "confirmed")
          .catch(() => 0);
        return [
          chain.id,
          {
            nativeBalance: (lamports / 1_000_000_000).toFixed(4),
            symbol: chain.gasSymbol,
            address: solRelayer.publicKey.toBase58(),
          },
        ] as const;
      }

      if (!evmRelayer) {
        return [chain.id, { nativeBalance: "0.0000", symbol: chain.gasSymbol, address: null }] as const;
      }

      const bal = await cctpPublicClient(chain.id, mode)
        .getBalance({ address: evmRelayer.address })
        .catch(() => 0n);
      return [
        chain.id,
        {
          nativeBalance: Number(formatUnits(bal, 18)).toFixed(4),
          symbol: chain.gasSymbol,
          address: evmRelayer.address,
        },
      ] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<
    CctpChainId,
    { nativeBalance: string; symbol: string; address: string | null }
  >;
}
