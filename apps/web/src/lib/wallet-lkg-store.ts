import { sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import type { NetworkMode } from "./network-mode";
import { getWalletBalanceSnapshot, setWalletBalanceSnapshot } from "./wallet-balance-cache";
import { sanitizeMultichainForMode } from "./wallet-display-state";

/**
 * Persistent Last-Known-Good (LKG) wallet balance snapshot store backed by Postgres with an
 * in-memory L1 cache (`wallet-balance-cache`). Self-provisions `wallet_balance_snapshots` lazily
 * with `CREATE TABLE IF NOT EXISTS` so deploys never require a manual migration step, and every
 * DB call is best-effort so read-only/mock databases degrade cleanly to the in-memory L1 cache.
 */
export interface WalletLkgSnapshot {
  balance: string;
  multichain: Record<string, { usdc: number; gas: number }>;
  readAt: number;
  source: "cache";
}

const globalForLkg = globalThis as unknown as {
  __fazerWalletLkgTableReady?: Promise<void> | null;
};

async function ensureLkgTable(database: Database): Promise<boolean> {
  if (typeof (database as { execute?: unknown }).execute !== "function") return false;
  if (!globalForLkg.__fazerWalletLkgTableReady) {
    globalForLkg.__fazerWalletLkgTableReady = database
      .execute(sql`
        CREATE TABLE IF NOT EXISTS wallet_balance_snapshots (
          user_id TEXT NOT NULL,
          network_mode TEXT NOT NULL,
          wallet_address TEXT NOT NULL,
          balance TEXT NOT NULL,
          multichain_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (user_id, network_mode)
        )
      `)
      .then(() => undefined)
      .catch(() => {
        globalForLkg.__fazerWalletLkgTableReady = null;
      });
  }
  await globalForLkg.__fazerWalletLkgTableReady;
  return globalForLkg.__fazerWalletLkgTableReady !== null;
}

export async function writeWalletLkgSnapshot(
  database: Database,
  input: {
    userId: string;
    mode: NetworkMode;
    walletAddress: string;
    balance: string;
    multichain?: Record<string, { usdc: number; gas: number }>;
    readAt?: number;
    /** Memory-only pass-throughs (no DB columns): carried so a write never regresses them. */
    solanaAddress?: string;
    evmChainAddress?: string;
  },
): Promise<void> {
  const readAt = input.readAt ?? Date.now();
  const existing = getWalletBalanceSnapshot(input.userId, input.mode);
  const existingMultichain = sanitizeMultichainForMode(input.mode, existing?.multichain);
  const incomingMultichain = sanitizeMultichainForMode(input.mode, input.multichain);
  const hasIncomingMultichain = Object.keys(incomingMultichain).length > 0;
  const multichain = hasIncomingMultichain
    ? (input.mode === "mainnet" ? incomingMultichain : { ...existingMultichain, ...incomingMultichain })
    : existingMultichain;
  setWalletBalanceSnapshot(input.userId, input.mode, {
    balance: input.balance,
    multichain,
    balanceReadAt: readAt,
    solanaAddress: input.solanaAddress ?? existing?.solanaAddress,
    evmChainAddress: input.evmChainAddress ?? existing?.evmChainAddress,
  });

  try {
    if (!(await ensureLkgTable(database))) return;
    // multichain_json never regresses to empty: every real fan-out keys at least the primary
    // chain, so an empty incoming map is always a balance-only write (the REST read on a cold
    // instance) that must not wipe the chain rows the stream fan-out persisted. On mainnet, a
    // non-empty write replaces outright so any previously poisoned non-Base key self-heals.
    if (input.mode === "mainnet" && hasIncomingMultichain) {
      await database.execute(sql`
        INSERT INTO wallet_balance_snapshots (user_id, network_mode, wallet_address, balance, multichain_json, synced_at)
        VALUES (${input.userId}, ${input.mode}, ${input.walletAddress.toLowerCase()}, ${input.balance}, ${JSON.stringify(multichain)}::jsonb, to_timestamp(${Math.floor(readAt / 1000)}))
        ON CONFLICT (user_id, network_mode)
        DO UPDATE SET
          wallet_address = EXCLUDED.wallet_address,
          balance = EXCLUDED.balance,
          multichain_json = EXCLUDED.multichain_json,
          synced_at = EXCLUDED.synced_at
      `);
    } else {
      await database.execute(sql`
        INSERT INTO wallet_balance_snapshots (user_id, network_mode, wallet_address, balance, multichain_json, synced_at)
        VALUES (${input.userId}, ${input.mode}, ${input.walletAddress.toLowerCase()}, ${input.balance}, ${JSON.stringify(multichain)}::jsonb, to_timestamp(${Math.floor(readAt / 1000)}))
        ON CONFLICT (user_id, network_mode)
        DO UPDATE SET
          wallet_address = EXCLUDED.wallet_address,
          balance = EXCLUDED.balance,
          multichain_json = CASE
            WHEN EXCLUDED.multichain_json = '{}'::jsonb THEN wallet_balance_snapshots.multichain_json
            ELSE wallet_balance_snapshots.multichain_json || EXCLUDED.multichain_json
          END,
          synced_at = EXCLUDED.synced_at
      `);
    }
  } catch {
    // Best-effort persistence: in-memory L1 snapshot is already updated.
  }
}

export async function readWalletLkgSnapshot(
  database: Database,
  userId: string,
  mode: NetworkMode,
  expectedAddress?: string,
): Promise<WalletLkgSnapshot | null> {
  const mem = getWalletBalanceSnapshot(userId, mode);
  if (mem) {
    return {
      balance: mem.balance,
      multichain: sanitizeMultichainForMode(mode, mem.multichain),
      readAt: mem.balanceReadAt ?? mem.updatedAt,
      source: "cache",
    };
  }

  try {
    if (!(await ensureLkgTable(database))) return null;
    const raw = (await database.execute(sql`
      SELECT wallet_address, balance, multichain_json, EXTRACT(EPOCH FROM synced_at) * 1000 AS synced_at_ms
      FROM wallet_balance_snapshots
      WHERE user_id = ${userId} AND network_mode = ${mode}
      LIMIT 1
    `)) as unknown;
    const rows = Array.isArray(raw)
      ? raw
      : raw && typeof raw === "object" && "rows" in raw && Array.isArray((raw as { rows?: unknown }).rows)
        ? (raw as { rows: unknown[] }).rows
        : [];
    const row = rows[0] as
      | { wallet_address?: unknown; balance?: unknown; multichain_json?: unknown; synced_at_ms?: unknown }
      | undefined;
    if (!row || typeof row.balance !== "string" || typeof row.wallet_address !== "string") return null;
    if (expectedAddress && row.wallet_address.toLowerCase() !== expectedAddress.toLowerCase()) return null;
    const rawMultichain =
      row.multichain_json && typeof row.multichain_json === "object"
        ? (row.multichain_json as Record<string, { usdc: number; gas: number }>)
        : {};
    const multichain = sanitizeMultichainForMode(mode, rawMultichain);
    const readAtNum = Number(row.synced_at_ms);
    const readAt = Number.isFinite(readAtNum) && readAtNum > 0 ? Math.floor(readAtNum) : Date.now();
    setWalletBalanceSnapshot(userId, mode, { balance: row.balance, multichain, balanceReadAt: readAt });
    return { balance: row.balance, multichain, readAt, source: "cache" };
  } catch {
    return null;
  }
}

/**
 * Drops the persisted LKG rows for a user (all network modes). Called when a balance-changing
 * event arrives, mirroring the in-memory invalidation in `deleteWalletBalanceSnapshotsForUser`:
 * without it a cold connect could replay a pre-event Postgres snapshot and reintroduce the
 * deposit-revert race the memory drop exists to prevent. Best-effort like every write here.
 */
export async function deleteWalletLkgSnapshotsForUser(database: Database, userId: string): Promise<void> {
  try {
    if (!(await ensureLkgTable(database))) return;
    await database.execute(sql`
      DELETE FROM wallet_balance_snapshots WHERE user_id = ${userId}
    `);
  } catch {
    // Best-effort: the in-memory drop already ran, and the next fan-out rewrites the row.
  }
}

export function resetWalletLkgTableReadyForTests(): void {
  globalForLkg.__fazerWalletLkgTableReady = null;
}
