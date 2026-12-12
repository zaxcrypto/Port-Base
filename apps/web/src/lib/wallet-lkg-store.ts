import { sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import type { NetworkMode } from "./network-mode";
import { getWalletBalanceSnapshot, setWalletBalanceSnapshot } from "./wallet-balance-cache";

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
  },
): Promise<void> {
  const readAt = input.readAt ?? Date.now();
  const existing = getWalletBalanceSnapshot(input.userId, input.mode);
  const multichain = input.multichain ?? existing?.multichain ?? {};
  setWalletBalanceSnapshot(input.userId, input.mode, {
    balance: input.balance,
    multichain,
    balanceReadAt: readAt,
    solanaAddress: existing?.solanaAddress,
    evmChainAddress: existing?.evmChainAddress,
  });

  try {
    if (!(await ensureLkgTable(database))) return;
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
      multichain: mem.multichain ?? {},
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
    const multichain =
      row.multichain_json && typeof row.multichain_json === "object"
        ? (row.multichain_json as Record<string, { usdc: number; gas: number }>)
        : {};
    const readAtNum = Number(row.synced_at_ms);
    const readAt = Number.isFinite(readAtNum) && readAtNum > 0 ? Math.floor(readAtNum) : Date.now();
    setWalletBalanceSnapshot(userId, mode, { balance: row.balance, multichain, balanceReadAt: readAt });
    return { balance: row.balance, multichain, readAt, source: "cache" };
  } catch {
    return null;
  }
}

export function resetWalletLkgTableReadyForTests(): void {
  globalForLkg.__fazerWalletLkgTableReady = null;
}
