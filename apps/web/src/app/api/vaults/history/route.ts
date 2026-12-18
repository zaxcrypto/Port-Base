import { connection } from "next/server";
import { db } from "@/db/client";
import { guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { networkModeFromRequest } from "@/lib/network-mode";
import { mockMode } from "@/lib/api/mocks";
import { listScopedVaultHistory, resolveAssetFilter } from "@/lib/asset-activity";
import { getMockVaultHistory, type VaultHistoryFilter } from "@/mocks/vaults";
import { getTokenizedStockCatalog } from "@/lib/tokenized-stock-catalog-server";

export const maxDuration = 15;

const FILTERS: VaultHistoryFilter[] = ["all", "earn", "borrow", "rewards"];
const PAGE_LIMIT_MAX = 50;

/**
 * Vault history has no indexer and no table of its own: every live vault action already records a
 * notification with dedupeKey `vault:<action>:<txHash>` (see emitVaultActionNotification in
 * ../action/route.ts). History is the read side of that ledger (listScopedVaultHistory), so a
 * vault action can never be missing here while its notification exists. `?asset=` narrows it to
 * one asset's market rows inside Postgres.
 */
export { FILTER_ACTIONS, parseVaultDedupeKey, toVaultTransaction, vaultNameForAddress } from "@/lib/asset-activity";
export type { VaultAction } from "@/lib/asset-activity";

export async function GET(request: Request) {
  return guarded("vaults/history", async () => {
    await connection();
    const url = new URL(request.url);
    const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
    const rawAsset = url.searchParams.get("asset")?.trim().slice(0, 64) ?? "";
    const rawLimit = url.searchParams.get("limit");
    const limit = Math.min(PAGE_LIMIT_MAX, Math.max(1, Number(rawLimit ?? (rawAsset ? "20" : "10")) || 10));
    const rawFilter = url.searchParams.get("filter") ?? "all";
    const filter = (FILTERS.includes(rawFilter as VaultHistoryFilter) ? rawFilter : "all") as VaultHistoryFilter;
    const assetFilter = rawAsset ? resolveAssetFilter(await getTokenizedStockCatalog(), rawAsset) : undefined;

    if (mockMode()) {
      return Response.json(getMockVaultHistory({ page, limit, filter, asset: assetFilter }));
    }

    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`vault-history:${user.id}`, 60);
    if (limited) return limited;

    // Morpho vaults are Base Mainnet only: testnet reads are an empty ledger, never mainnet rows.
    if (networkModeFromRequest(request) === "testnet") {
      return Response.json({ items: [], page, limit, total: 0, hasMore: false });
    }

    const database = db();
    if (!database) return Response.json({ items: [], page, limit, total: 0, hasMore: false });

    return Response.json(await listScopedVaultHistory(database, user.id, { page, limit, filter, assetFilter }));
  });
}
