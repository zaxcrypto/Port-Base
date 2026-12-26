import { and, eq, gt, lte, sql } from "drizzle-orm";
import { createWalletClient, formatUnits, type Address, type Hex } from "viem";
import { db, type Database } from "@/db/client";
import {
  bridgeChainRules,
  bridgeTransfers,
  relayerGasReservations,
} from "@/db/schema";
import { sendAlerts } from "./alerts";
import { withBuilderCode } from "./builder-code";
import {
  cctpChainsForMode,
  cctpPublicClient,
  getBridgeRelayerAccount,
  getGasUsdPrices,
  rpcTransportFor,
  type CctpChainId,
} from "./cctp";
import { CDP_SPONSORED_RESERVATION, isCdpSponsoredReservation } from "./cdp-sponsored-send";
import { log } from "./log";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import {
  getSolanaBridgeRelayerKeypair,
  solanaConnection,
} from "./solana-cctp";

/** Stale active reservations older than 15 minutes are ignored and lazily expired so crashed workers never lock capacity. */
export const RELAYER_RESERVATION_TTL_MS = 15 * 60_000;

/** Minimum tx runway (in multiples of required gas) considered healthy when USD spot value is small on testnets. */
export const MIN_RELAYER_TX_RUNWAY = 25n;

const chainLocks = new Map<string, Promise<void>>();

/** In-process mutex keyed by `(chainId:relayerAddress)` to prevent local concurrency spikes before hitting Postgres. */
export async function withRelayerChainLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chainLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  chainLocks.set(key, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (chainLocks.get(key) === next) {
      chainLocks.delete(key);
    }
  }
}

/** Sums all non-expired active relayer gas reservations + in-flight non-forwarded bridge mint reservations on `chainId`. */
export async function getActiveReservedRelayerWei(
  chainId: CctpChainId,
  database: Database = db(),
  now: Date = new Date(),
  inputMode: NetworkMode = "mainnet",
): Promise<bigint> {
  const mode = parseNetworkMode(inputMode);
  const [[resRow], [bridgeRow]] = await Promise.all([
    database
      .select({
        reserved: sql<string>`coalesce(sum(${relayerGasReservations.reservedWei}), 0)::text`,
      })
      .from(relayerGasReservations)
      .where(
        and(
          eq(relayerGasReservations.chainId, chainId),
          eq(relayerGasReservations.networkMode, mode),
          eq(relayerGasReservations.status, "active"),
          gt(relayerGasReservations.expiresAt, now),
        ),
      ),
    database
      .select({
        reserved: sql<string>`coalesce(sum(${bridgeTransfers.reservedGasWei}), 0)::text`,
      })
      .from(bridgeTransfers)
      .where(
        and(
          eq(bridgeTransfers.destChain, chainId),
          eq(bridgeTransfers.networkMode, mode),
          eq(bridgeTransfers.status, "burned"),
          eq(bridgeTransfers.isManualClaim, false),
        ),
      ),
  ]);

  if (Math.random() < 0.05) {
    void database
      .update(relayerGasReservations)
      .set({ status: "released", updatedAt: now })
      .where(
        and(
          eq(relayerGasReservations.status, "active"),
          lte(relayerGasReservations.expiresAt, now),
        ),
      )
      .catch(() => {});
  }

  return BigInt(resRow?.reserved ?? "0") + BigInt(bridgeRow?.reserved ?? "0");
}

export interface RelayerHealthStatus {
  chainId: CctpChainId;
  healthy: boolean;
  relayerAddress: string | null;
  balanceWei: bigint;
  reservedWei: bigint;
  availableWei: bigint;
  requiredWithBufferWei: bigint;
  balanceUsd: number;
  reason?: string;
}

/**
 * Verifies Fazer's relayer wallet on `chainId` (EVM or Solana) holds enough unreserved native gas
 * to execute `requiredWei` (wei on EVM, lamports on Solana) safely while keeping reserve runway.
 */
export async function checkRelayerHealth(
  chainId: CctpChainId,
  requiredWei: bigint,
  database: Database = db(),
  inputMode: NetworkMode = "mainnet",
): Promise<RelayerHealthStatus> {
  const mode = parseNetworkMode(inputMode);
  const cfg = cctpChainsForMode(mode)[chainId];
  const requiredWithBufferWei = (requiredWei * 125n) / 100n;

  const [prices, reservedWei, ruleRows] = await Promise.all([
    getGasUsdPrices(),
    getActiveReservedRelayerWei(chainId, database, new Date(), mode).catch(() => 0n),
    database
      .select({ minRelayerReserveCents: bridgeChainRules.minRelayerReserveCents })
      .from(bridgeChainRules)
      .where(eq(bridgeChainRules.chainId, chainId))
      .limit(1)
      .catch(() => []),
  ]);
  const minReserveCents = ruleRows[0]?.minRelayerReserveCents ?? 1000;

  if (cfg.isSolana) {
    const solRelayer = getSolanaBridgeRelayerKeypair(mode);
    if (!solRelayer) {
      return {
        chainId,
        healthy: false,
        relayerAddress: null,
        balanceWei: 0n,
        reservedWei,
        availableWei: 0n,
        requiredWithBufferWei,
        balanceUsd: 0,
        reason: "Solana relayer wallet is not configured",
      };
    }
    const lamports = BigInt(
      await solanaConnection(mode).getBalance(solRelayer.publicKey, "confirmed").catch(() => 0),
    );
    const availableWei = lamports > reservedWei ? lamports - reservedWei : 0n;
    const solPrice = prices.solana ?? cfg.fallbackUsdPrice;
    const balanceUsd = Number(((Number(lamports) / 1e9) * solPrice).toFixed(2));
    const availableCents = Math.round(((Number(availableWei) / 1e9) * solPrice) * 100);
    const hasRunway =
      requiredWei > 0n
        ? availableWei >= requiredWei * MIN_RELAYER_TX_RUNWAY
        : availableWei >= 10_000_000n;
    const healthy =
      availableWei >= requiredWithBufferWei &&
      (availableCents >= minReserveCents || hasRunway);

    if (!healthy) {
      alertLowRelayerGas(chainId, balanceUsd, reservedWei, mode);
    }
    return {
      chainId,
      healthy,
      relayerAddress: solRelayer.publicKey.toBase58(),
      balanceWei: lamports,
      reservedWei,
      availableWei,
      requiredWithBufferWei,
      balanceUsd,
      ...(healthy ? {} : { reason: `${cfg.shortName} sponsor relayer is refilling gas, try again shortly` }),
    };
  }

  const relayer = getBridgeRelayerAccount(mode);
  if (!relayer) {
    return {
      chainId,
      healthy: false,
      relayerAddress: null,
      balanceWei: 0n,
      reservedWei,
      availableWei: 0n,
      requiredWithBufferWei,
      balanceUsd: 0,
      reason: "EVM relayer wallet is not configured",
    };
  }

  const balanceWei = await cctpPublicClient(chainId, mode)
    .getBalance({ address: relayer.address })
    .catch(() => 0n);
  const availableWei = balanceWei > reservedWei ? balanceWei - reservedWei : 0n;
  const usdPrice = cfg.coingeckoId ? (prices[cfg.coingeckoId] ?? cfg.fallbackUsdPrice) : cfg.fallbackUsdPrice;
  const balanceUsd = Number((Number(formatUnits(balanceWei, 18)) * usdPrice).toFixed(2));
  const availableCents = Math.round(Number(formatUnits(availableWei, 18)) * usdPrice * 100);
  const hasRunway =
    requiredWei > 0n
      ? availableWei >= requiredWei * MIN_RELAYER_TX_RUNWAY
      : availableWei >= 1_000_000_000_000_000n;
  const healthy =
    availableWei >= requiredWithBufferWei &&
    (availableCents >= minReserveCents || hasRunway);

  if (!healthy) {
    alertLowRelayerGas(chainId, balanceUsd, reservedWei, mode);
  }
  return {
    chainId,
    healthy,
    relayerAddress: relayer.address,
    balanceWei,
    reservedWei,
    availableWei,
    requiredWithBufferWei,
    balanceUsd,
    ...(healthy ? {} : { reason: `${cfg.shortName} sponsor relayer is refilling gas, try again shortly` }),
  };
}

function alertLowRelayerGas(chainId: CctpChainId, balanceUsd: number, reservedWei: bigint, inputMode: NetworkMode = "mainnet"): void {
  const mode = parseNetworkMode(inputMode);
  const cfg = cctpChainsForMode(mode)[chainId];
  void sendAlerts(
    db(),
    [
      {
        key: `fazer-relayer-gas:${mode}:${chainId}`,
        text: `Fazer relayer gas low on ${cfg.name}: $${balanceUsd.toFixed(2)} USD left (${reservedWei} base units reserved)`,
      },
    ],
    { webhookUrl: process.env.ALERT_WEBHOOK_URL },
  ).catch((err) => log.error("relayer low-gas alert failed", { chainId, error: String(err) }));
}

export interface ReserveRelayerGasInput {
  chainId: CctpChainId;
  userId: string;
  kind: string;
  idempotencyKey: string;
  reservedWei: bigint;
  ttlMs?: number;
  networkMode?: NetworkMode;
}

/**
 * Checks relayer health and atomically records an active gas reservation keyed by `(userId, kind, idempotencyKey)`.
 * Re-calling with the same key returns the existing reservation idempotently.
 */
export async function reserveRelayerGas(
  input: ReserveRelayerGasInput,
  database: Database = db(),
): Promise<{ ok: true; reservationId: string } | { ok: false; reason: string }> {
  const mode = parseNetworkMode(input.networkMode);
  const chains = cctpChainsForMode(mode);
  if (input.reservedWei <= 0n) {
    return { ok: false, reason: "Reserved gas must be positive" };
  }
  // Base Mainnet crypto/fazer sends are paymaster-sponsored through the CDP smart account, so
  // there is no relayer capacity to reserve and the relayer wallet must not gate them.
  if (isCdpSponsoredReservation(mode, input.chainId, input.kind)) {
    return { ok: true, reservationId: CDP_SPONSORED_RESERVATION };
  }

  // Capacity accounting must be serialized across every serverless worker. The health snapshot a
  // quote produced seconds earlier is only a UI preflight, never the reservation decision: a batch
  // of concurrent requests could otherwise all observe the same unreserved balance and overbook the
  // relayer. Take one Postgres transaction-scoped lock per chain+mode, then re-read reservations and
  // chain balance inside that critical section before inserting.
  return database.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`fazer-relayer-reserve:${mode}:${input.chainId}`}))`);

    const [existing] = await tx
      .select({ id: relayerGasReservations.id, status: relayerGasReservations.status })
      .from(relayerGasReservations)
      .where(
        and(
          eq(relayerGasReservations.userId, input.userId),
          eq(relayerGasReservations.networkMode, mode),
          eq(relayerGasReservations.kind, input.kind),
          eq(relayerGasReservations.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1);

    if (existing && existing.status !== "released") {
      return { ok: true as const, reservationId: existing.id };
    }

    const health = await checkRelayerHealth(input.chainId, input.reservedWei, tx as unknown as Database, mode);
    if (!health.healthy) {
      return {
        ok: false as const,
        reason: health.reason ?? `${chains[input.chainId].shortName} relayer gas unavailable`,
      };
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + (input.ttlMs ?? RELAYER_RESERVATION_TTL_MS));
    const [row] = await tx
      .insert(relayerGasReservations)
      .values({
        chainId: input.chainId,
        userId: input.userId,
        networkMode: mode,
        kind: input.kind,
        idempotencyKey: input.idempotencyKey,
        reservedWei: input.reservedWei,
        status: "active",
        expiresAt,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          relayerGasReservations.userId,
          relayerGasReservations.networkMode,
          relayerGasReservations.kind,
          relayerGasReservations.idempotencyKey,
        ],
        set: {
          reservedWei: input.reservedWei,
          status: "active",
          expiresAt,
          updatedAt: now,
        },
      })
      .returning({ id: relayerGasReservations.id });

    return { ok: true as const, reservationId: row.id };
  });
}

export async function consumeRelayerGas(
  reservationId: string,
  actual: { actualWei?: bigint; actualCostCents?: number } = {},
  database: Database = db(),
): Promise<void> {
  if (reservationId === CDP_SPONSORED_RESERVATION) return;
  await database
    .update(relayerGasReservations)
    .set({
      status: "consumed",
      ...(actual.actualWei !== undefined ? { actualWei: actual.actualWei } : {}),
      ...(actual.actualCostCents !== undefined ? { actualCostCents: actual.actualCostCents } : {}),
      updatedAt: new Date(),
    })
    .where(eq(relayerGasReservations.id, reservationId));
}

export async function releaseRelayerGas(
  reservationId: string,
  database: Database = db(),
): Promise<void> {
  if (reservationId === CDP_SPONSORED_RESERVATION) return;
  await database
    .update(relayerGasReservations)
    .set({ status: "released", updatedAt: new Date() })
    .where(
      and(
        eq(relayerGasReservations.id, reservationId),
        eq(relayerGasReservations.status, "active"),
      ),
    );
}

/**
 * Broadcasts an EVM transaction from Fazer's relayer (`BRIDGE_RELAYER_PRIVATE_KEY`) under both
 * an in-process chain mutex and a Postgres transaction-scoped advisory lock (`fazer-relayer:<chain>:<addr>`)
 * so concurrent Vercel workers across Bridge, Send, Escrow, and Gateway can never collide on nonces.
 */
export async function executeEvmRelayerTx(params: {
  chainId: CctpChainId;
  to: Address;
  data: Hex;
  value?: bigint;
  gas?: bigint;
  onTxHash?: (txHash: Hex) => Promise<void> | void;
  receiptTimeoutMs?: number;
  database?: Database;
  networkMode?: NetworkMode;
}): Promise<{ txHash: Hex; costWei: bigint; gasUsed: bigint }> {
  const mode = parseNetworkMode(params.networkMode);
  const relayer = getBridgeRelayerAccount(mode);
  if (!relayer) {
    throw new Error("Fazer EVM relayer wallet (BRIDGE_RELAYER_PRIVATE_KEY) is not configured");
  }
  const cfg = cctpChainsForMode(mode)[params.chainId];
  if (cfg.isSolana || !cfg.chain) {
    throw new Error(`${params.chainId} does not support EVM relayer execution`);
  }
  const chain = cfg.chain;
  const database = params.database ?? db();
  const lockKey = `fazer-relayer:${params.chainId}:${relayer.address.toLowerCase()}`;

  return withRelayerChainLock(lockKey, async () => {
    const publicClient = cctpPublicClient(params.chainId, mode);
    const walletClient = createWalletClient({
      account: relayer,
      chain,
      transport: rpcTransportFor(params.chainId, mode),
    });

    for (let attempt = 0; attempt < 2; attempt++) {
      const gasPrice = await publicClient.getGasPrice();
      const effectiveGasPrice =
        params.chainId === "arc" && gasPrice < 25_000_000_000n ? 25_000_000_000n : gasPrice;

      try {
        const txHash = await database.transaction(async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
          const nonce = await publicClient.getTransactionCount({
            address: relayer.address,
            blockTag: "pending",
          });
          // Base Builder Code attribution (ERC-8021): appended only on Base mainnet calldata.
          const attribute = params.chainId === "base" && mode === "mainnet";
          const data = attribute ? withBuilderCode(params.data) : params.data;
          // An explicit gas limit gets a small buffer for the ~30 appended calldata bytes.
          const gas = params.gas && attribute && data !== params.data ? params.gas + 3_000n : params.gas;
          return walletClient.sendTransaction({
            account: relayer,
            chain,
            to: params.to,
            data,
            value: params.value ?? 0n,
            nonce,
            ...(gas ? { gas } : {}),
            ...(params.chainId === "arc" ? { gasPrice: effectiveGasPrice } : {}),
          });
        });

        // The transaction is already broadcast at this point: a failing persistence callback must
        // never abort the receipt wait or surface as a broadcast failure, or a caller retrying on
        // that error submits the same financial action a second time under a fresh nonce.
        try {
          await params.onTxHash?.(txHash);
        } catch (recordErr) {
          log.error("relayer onTxHash callback failed after broadcast; continuing to receipt", {
            txHash,
            error: recordErr instanceof Error ? recordErr.message.slice(0, 200) : String(recordErr),
          });
        }
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
          pollingInterval: 250,
          timeout: params.receiptTimeoutMs ?? 60_000,
        });
        if (receipt.status !== "success") {
          throw new Error(`Relayer transaction reverted on ${cfg.shortName} (${txHash})`);
        }
        const l1Fee =
          typeof (receipt as { l1Fee?: bigint | null }).l1Fee === "bigint"
            ? ((receipt as { l1Fee?: bigint }).l1Fee ?? 0n)
            : 0n;
        const costWei = receipt.gasUsed * (receipt.effectiveGasPrice ?? effectiveGasPrice) + l1Fee;
        return { txHash, costWei, gasUsed: receipt.gasUsed };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isNonceRace =
          msg.includes("lower than the current nonce") ||
          msg.includes("already known") ||
          msg.includes("nonce too low") ||
          msg.includes("replacement transaction underpriced");
        if (isNonceRace && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1_000));
          continue;
        }
        throw err;
      }
    }

    throw new Error(`Relayer broadcast exhausted retries on ${cfg.shortName}`);
  });
}

/**
 * Strips raw Viem `Request Arguments`, calldata dumps, and internal relayer addresses from
 * on-chain/RPC errors before returning user-facing messages, while preserving full logs server-side.
 */
export function sanitizeUserFacingTxError(err: unknown, chainName?: string): string {
  // Structured SolanaTxError already carries a clean user-facing message.
  if (
    err &&
    typeof err === "object" &&
    "name" in err &&
    (err as { name?: string }).name === "SolanaTxError" &&
    "userMessage" in err &&
    typeof (err as { userMessage?: unknown }).userMessage === "string"
  ) {
    return (err as { userMessage: string }).userMessage;
  }

  const axiosMsg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
  const raw = axiosMsg || (err instanceof Error ? err.message : String(err ?? "Transaction failed"));
  const suffix = chainName ? ` on ${chainName}` : "";

  if (/AA21|didn't pay prefund|insufficient balance to perform useroperation|prefund/i.test(raw)) {
    return `Insufficient ETH for gas${suffix}. Receive a small amount of Base ETH to continue`;
  }
  if (/transfer amount exceeds balance|ERC20InsufficientBalance|insufficient funds for transfer|Error: insufficient funds|custom program error: 0x1\b/i.test(raw)) {
    return `Insufficient USDC balance${suffix}`;
  }
  if (/InsufficientFundsForRent|insufficient lamports|Attempt to debit an account but found no record of a prior credit/i.test(raw)) {
    return `Gas sponsor is temporarily low on native balance${suffix}, please try again shortly`;
  }
  if (/Blockhash not found|BlockhashNotFound|block height exceeded/i.test(raw)) {
    return `Network blockhash expired${suffix}, please retry`;
  }
  if (/AccountNotFound|AccountNotInitialized|could not find account/i.test(raw)) {
    return `Token account not found${suffix}, please refresh balances and try again`;
  }
  if (/AuthorizationAlreadyUsed|authorization is used/i.test(raw)) {
    return "This transfer authorization was already used";
  }
  if (/AuthorizationExpired|authorization is expired/i.test(raw)) {
    return "Authorization expired, please confirm again";
  }
  if (/ECRecover: invalid signature|invalid signature/i.test(raw)) {
    return "Invalid authorization signature, please try again";
  }
  if (/ETIMEDOUT|ECONN|fetch failed|timeout|429|rate limit/i.test(raw)) {
    return `Network RPC is busy${suffix}, please try again in a moment`;
  }
  if (/UserRejected|rejected the request/i.test(raw)) {
    return "Request was cancelled";
  }

  // Never swallow a Solana SendTransactionError into a bare "Simulation failed." line.
  if (/^Simulation failed\.?/i.test(raw.trim())) {
    const msgMatch = /Message:\s*(.+)/i.exec(raw);
    if (msgMatch?.[1]) {
      const detail = msgMatch[1].trim();
      return detail.length <= 160 ? detail : `${detail.slice(0, 157)}...`;
    }
  }

  // Strip Viem multi-line diagnostic blocks (`Request Arguments:`, `Contract Call:`, `Docs:`, `Version:`)
  const firstBlock = raw
    .split(/\n\s*(?:Request Arguments|Contract Call|Raw Call Arguments|Docs|Details|Version):/i)[0] ?? raw;
  const firstLine = firstBlock.split("\n")[0]?.trim() ?? "";
  const cleaned = firstLine.replace(/0x[0-9a-fA-F]{16,}/g, (m) => `${m.slice(0, 8)}…${m.slice(-4)}`);
  if (cleaned.length > 0 && cleaned.length <= 160) {
    return cleaned;
  }
  return cleaned.slice(0, 150) || `Transaction failed${suffix}`;
}
