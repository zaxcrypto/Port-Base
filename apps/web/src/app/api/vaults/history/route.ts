import { and, desc, eq, like, type SQL } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "@/db/client";
import { notifications } from "@/db/schema";
import { guarded } from "@/lib/http";
import { FALLBACK_BASE_VAULTS } from "@/lib/morpho-base";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { mockMode } from "@/lib/api/mocks";
import { getMockVaultHistory, type VaultHistoryFilter } from "@/mocks/vaults";
import type { VaultTransaction } from "@/features/vaults/types";

export const maxDuration = 15;

const FILTERS: VaultHistoryFilter[] = ["all", "earn", "borrow", "rewards"];
const PAGE_LIMIT_MAX = 50;

/**
 * Vault history has no indexer and no table of its own: every live vault action already records a
 * notification with dedupeKey `vault:<action>:<txHash>` (see emitVaultActionNotification in
 * ../action/route.ts). History is the read side of that ledger, so a vault action can never be
 * missing here while its notification exists.
 */
const ACTIONS = ["deposit", "withdraw", "borrow", "repay", "claim"] as const;
type VaultAction = (typeof ACTIONS)[number];

export const FILTER_ACTIONS: Record<VaultHistoryFilter, readonly VaultAction[]> = {
  all: ACTIONS,
  earn: ["deposit", "withdraw"],
  borrow: ["borrow", "repay"],
  rewards: ["claim"],
};

export function parseVaultDedupeKey(key: string): { action: VaultAction; txHash: string } | null {
  const parts = key.split(":");
  if (parts.length !== 3 || parts[0] !== "vault") return null;
  const action = parts[1] as VaultAction;
  if (!ACTIONS.includes(action)) return null;
  const txHash = parts[2] ?? "";
  if (!/^0x[0-9a-fA-F]{8,}$/.test(txHash)) return null;
  return { action, txHash };
}

export function vaultNameForAddress(address: string): string | null {
  const lower = address.trim().toLowerCase();
  const hit = FALLBACK_BASE_VAULTS.find((v) => v.id.toLowerCase() === lower);
  return hit?.name ?? null;
}

export function toVaultTransaction(row: typeof notifications.$inferSelect, action: VaultAction, txHash: string): VaultTransaction {
  const meta = (row.metadata ?? {}) as Record<string, unknown>;
  const metaVaultId = typeof meta.vaultId === "string" ? meta.vaultId : "";
  const metaVaultName = typeof meta.vaultName === "string" ? meta.vaultName : "";
  const metaAmount = typeof meta.amount === "number" && Number.isFinite(meta.amount) ? meta.amount : 0;
  return {
    id: row.id,
    type: action,
    vaultId: metaVaultId || metaVaultName || "vault",
    vaultName: metaVaultName || vaultNameForAddress(metaVaultId) || "Base USDC Vault",
    amount: metaAmount,
    asset: "USDC",
    date: row.createdAt.toISOString(),
    status: "completed",
    demoRef: txHash,
    txHash,
  };
}

export async function GET(request: Request) {
  return guarded("vaults/history", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`vault-history:${user.id}`, 60);
    if (limited) return limited;

    const url = new URL(request.url);
    const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
    const limit = Math.min(PAGE_LIMIT_MAX, Math.max(1, Number(url.searchParams.get("limit") ?? "10") || 10));
    const rawFilter = url.searchParams.get("filter") ?? "all";
    const filter = (FILTERS.includes(rawFilter as VaultHistoryFilter) ? rawFilter : "all") as VaultHistoryFilter;

    if (mockMode()) {
      return Response.json(getMockVaultHistory({ page, limit, filter }));
    }

    const database = db();
    if (!database) return Response.json({ items: [], page, limit, total: 0, hasMore: false });

    // One wide page scan, then filter in memory: dedupe keys are a tiny per-user set and the
    // action filter is not expressible without splitting the key in SQL.
    const rows = await database
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, user.id), eq(notifications.networkMode, "mainnet"), like(notifications.dedupeKey, "vault:%")) as SQL)
      .orderBy(desc(notifications.createdAt))
      .limit(500);

    const parsed = rows
      .map((row) => {
        const key = parseVaultDedupeKey(row.dedupeKey);
        return key ? { row, ...key } : null;
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    const wanted = new Set<VaultAction>(FILTER_ACTIONS[filter]);
    const matching = parsed.filter((entry) => wanted.has(entry.action));
    const total = matching.length;
    const slice = matching.slice((page - 1) * limit, page * limit);
    const items = slice.map((entry) => toVaultTransaction(entry.row, entry.action, entry.txHash));
    return Response.json({ items, page, limit, total, hasMore: page * limit < total });
  });
}
