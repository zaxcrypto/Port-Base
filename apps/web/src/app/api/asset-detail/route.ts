import { connection } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import type { Address } from "viem";
import { db } from "@/db/client";
import { MOCK, mockMode } from "@/lib/api/mocks";
import { getEscrowEnvironmentConfig } from "@/lib/env";
import { escrowTokenAllowed } from "@/lib/escrow-allowlist";
import { apiError, badRequest, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import {
  listScopedVaultHistory,
  matchesPaymentAsset,
  paymentToScopedItems,
  resolveAssetFilter,
  vaultTxToScopedItem,
  type ScopedActivityItem,
} from "@/lib/asset-activity";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { networkModeFromRequest } from "@/lib/network-mode";
import { pagedHistory, toPaymentResponse, toTransferResponse, toWalletResponse } from "@/lib/payments";
import { paymentView } from "@/lib/send-deps";
import { currentUser } from "@/lib/session";
import { canonicalTokenizedMarketForSymbol } from "@/lib/morpho-base";
import { getStoredAssetBySymbol, type StoredAssetRecord, type TokenizedStockCatalogEntry } from "@/lib/tokenized-stock-catalog";
import { getTokenizedStockCatalog, liveTransferPausedEntry } from "@/lib/tokenized-stock-catalog-server";
import { getMockVaultHistory } from "@/mocks/vaults";

export const maxDuration = 15;

const querySchema = z.object({
  symbol: z.string().trim().min(1).max(32),
});

export interface AssetDetailResponse {
  asset: StoredAssetRecord;
  /** Tier-1 default-enabled catalog asset. False for core assets - the field is stock-specific. */
  primary: boolean;
  /**
   * Live owner-allowlist read on the production multi-asset escrow, cached five minutes upstream.
   * Null for USDC/ETH (not escrow-routed stocks) and for secondary stocks (never escrowed by policy).
   */
  escrowAllowlisted: boolean | null;
  /** The display badge: escrow-routed primaries differ from strictly direct-only assets. */
  routing: "direct+escrow" | "direct" | null;
  /** Verified canonical Morpho Blue collateral market when one exists - the only Borrow entries. */
  morphoMarket: { id: string; lltv: number } | null;
  /**
   * Live issuer pause state (`paused_features` includes ordinal 0 TRANSFER) read through the
   * shared 45s feed with snapshot fallback - the sheet shows its pause banner only on true.
   */
  liveTransferPaused: boolean;
  /** The asset's own latest 5 activity rows, bundled so the sheet renders them in one roundtrip. */
  activity: ScopedActivityItem[];
  activityTotal: number;
  /** True when the nested Transaction history view has more rows to page through. */
  activityHasMore: boolean;
}

/**
 * The signed-in user's activity rows for this one asset: payments history scoped in Postgres
 * plus the vault ledger when the asset has a market surface. Unauthenticated and app-locked
 * callers still get the full metadata payload - activity simply returns empty.
 */
async function loadAssetActivity(
  request: Request,
  entries: TokenizedStockCatalogEntry[],
  asset: StoredAssetRecord,
  morpho: boolean,
): Promise<{ activity: ScopedActivityItem[]; activityTotal: number; activityHasMore: boolean }> {
  const assetFilter = resolveAssetFilter(entries, asset.symbol);

  if (mockMode()) {
    const collected = MOCK.payments.payments.filter((payment) => matchesPaymentAsset(payment, assetFilter)).flatMap((payment) =>
      paymentToScopedItems(payment, assetFilter),
    );
    const vaultPage =
      morpho || asset.symbol === "USDC"
        ? getMockVaultHistory({ page: 1, limit: 5, filter: "all", asset: assetFilter })
        : { items: [] as ReturnType<typeof getMockVaultHistory>["items"], total: 0 };
    const merged = [...collected, ...vaultPage.items.map(vaultTxToScopedItem)].sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );
    const activityTotal = collected.length + vaultPage.total;
    return { activity: merged.slice(0, 5), activityTotal, activityHasMore: activityTotal > 5 };
  }

  const user = await currentUser().catch(() => null);
  if (!user) return { activity: [], activityTotal: 0, activityHasMore: false };
  const database = db();
  if (!database) return { activity: [], activityTotal: 0, activityHasMore: false };
  const lockBlock = await requireAppLockReadAccess(database, request, user.id).catch(() => null);
  if (lockBlock) return { activity: [], activityTotal: 0, activityHasMore: false };

  const mode = networkModeFromRequest(request);
  // Morpho vaults are Base Mainnet only: testnet requests never query mainnet vault history.
  const withVault = mode === "mainnet" && (morpho || asset.symbol === "USDC");
  const [history, vaultHistory] = await Promise.all([
    pagedHistory(database, user.id, 1, 5, mode, assetFilter),
    withVault ? listScopedVaultHistory(database, user.id, { page: 1, limit: 5, filter: "all", assetFilter }) : Promise.resolve({ items: [], total: 0 }),
  ]);

  const view = paymentView(user.id);
  const collected: ScopedActivityItem[] = history.items.flatMap((item) => {
    const payment =
      item.kind === "payment"
        ? toPaymentResponse(item.row, view)
        : item.kind === "wallet"
          ? toWalletResponse(item.row)
          : toTransferResponse(item.row, user.id);
    return paymentToScopedItems(payment, assetFilter);
  });
  for (const tx of vaultHistory.items) collected.push(vaultTxToScopedItem(tx));
  collected.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  const activityTotal = history.total + vaultHistory.total;
  return { activity: collected.slice(0, 5), activityTotal, activityHasMore: activityTotal > 5 };
}

/**
 * GET /api/asset-detail?symbol=NFLXc
 *
 * The full stored metadata record behind the classic wallet asset detail sheet: description,
 * ISINs, prospectus, first mint, contract, tier/routing classification and canonical Morpho
 * market linkage for ONE asset at a time, so the slim catalog list payload stays light. Reads
 * only the synced snapshot plus the five-minute-cached escrow allowlist bit - zero upstream
 * fan-out, zero Coinbase calls.
 */
export async function GET(request: Request) {
  return guarded("asset-detail", async () => {
    await connection();
    const limited = await limitRequest(`asset-detail:${clientIp(request.headers)}`, 60);
    if (limited) return limited;
    if (mockMode()) {
      const sessionCookie = (await cookies()).get("fazer_mock_session")?.value;
      if (!sessionCookie || sessionCookie === "signed-out") {
        return Response.json({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } }, { status: 401 });
      }
    }

    const url = new URL(request.url);
    const parsed = querySchema.safeParse({ symbol: url.searchParams.get("symbol") ?? undefined });
    if (!parsed.success) return badRequest(parsed.error);

    const entries = await getTokenizedStockCatalog();
    const asset = getStoredAssetBySymbol(entries, parsed.data.symbol);
    if (!asset) {
      return apiError(404, "NOT_FOUND", "Unknown asset");
    }

    // USDC and ETH are chain constants, not catalog stocks: no tier badge, no escrow bit, no
    // Morpho market. The rows they do render (type, decimals, contract or native-ness) all come
    // straight from the stored core record.
    const isCore = asset.assetType === "stablecoin" || asset.assetType === "native";
    if (isCore) {
      const { activity, activityTotal, activityHasMore } = await loadAssetActivity(request, entries, asset, asset.symbol === "USDC");
      const body: AssetDetailResponse = {
        asset,
        primary: false,
        escrowAllowlisted: null,
        routing: "direct+escrow",
        morphoMarket: null,
        liveTransferPaused: false,
        activity,
        activityTotal,
        activityHasMore,
      };
      return Response.json(body);
    }

    const entry = entries.find((e) => e.symbol === asset.symbol);
    const primary = entry?.defaultEnabled === true;
    const morpho = canonicalTokenizedMarketForSymbol(asset.symbol);

    // Secondary stocks are direct-only by policy without even asking the chain; primaries read
    // the live owner allowlist (cached), because the seven pending primaries flip to escrow-capable
    // the moment the owner transaction lands - never a hardcoded list.
    let escrowAllowlisted: boolean | null = null;
    if (primary) {
      try {
        const escrow = getEscrowEnvironmentConfig("mainnet").address as Address;
        escrowAllowlisted = await escrowTokenAllowed(escrow, asset.contractAddress as Address);
      } catch {
        // A chain-read failure must never blank the sheet: report the unknown as not-yet-escrowed
        // (direct-only), which is the safe direction - sends that would reverts stay blocked.
        escrowAllowlisted = null;
      }
    }

    // Live issuer pause read through the shared single-flight feed (45s TTL) with snapshot
    // fallback: the sheet banner and the Send action both trust exactly this bit.
    const pausedEntry = await liveTransferPausedEntry(asset.symbol).catch(() => null);
    const liveTransferPaused = pausedEntry != null;

    const routing = primary && escrowAllowlisted === true ? "direct+escrow" : "direct";
    const { activity, activityTotal, activityHasMore } = await loadAssetActivity(request, entries, asset, morpho != null);
    const body: AssetDetailResponse = {
      asset,
      primary,
      escrowAllowlisted,
      routing,
      morphoMarket: morpho ? { id: morpho.marketId.toLowerCase(), lltv: Number(morpho.lltv) / 1e18 } : null,
      liveTransferPaused,
      activity,
      activityTotal,
      activityHasMore,
    };
    return Response.json(body);
  });
}
