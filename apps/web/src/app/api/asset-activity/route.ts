import { connection } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { db } from "@/db/client";
import { MOCK, mockMode } from "@/lib/api/mocks";
import { apiError, badRequest, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import {
  listScopedVaultHistory,
  matchesActivityFilter,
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
import { requireUser } from "@/lib/session";
import { canonicalTokenizedMarketForSymbol } from "@/lib/morpho-base";
import { getStoredAssetByAddress, getStoredAssetBySymbol } from "@/lib/tokenized-stock-catalog";
import { getTokenizedStockCatalog } from "@/lib/tokenized-stock-catalog-server";
import { getMockVaultHistory } from "@/mocks/vaults";

export const maxDuration = 15;

const querySchema = z.object({
  symbol: z.string().trim().min(1).max(64),
  page: z.coerce.number().int().min(1).default(1),
  // Strictly bounded: even 100k+ histories never fan out past one small page per request.
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
  filter: z.enum(["all", "received", "sent", "swap", "vault"]).default("all"),
});

const sortNewest = (a: ScopedActivityItem, b: ScopedActivityItem) =>
  new Date(b.date).getTime() - new Date(a.date).getTime();

/**
 * GET /api/asset-activity?symbol=NVDAc&page=1&pageSize=20&filter=all
 *
 * The paginated sibling of the 5-row preview bundled into /api/asset-detail: the nested
 * Transaction history view pages through the same scoped activity 20 rows at a time.
 */
export async function GET(request: Request) {
  return guarded("asset-activity", async () => {
    await connection();
    const limited = await limitRequest(`asset-activity:${clientIp(request.headers)}`, 90);
    if (limited) return limited;
    if (mockMode()) {
      const sessionCookie = (await cookies()).get("fazer_mock_session")?.value;
      if (!sessionCookie || sessionCookie === "signed-out") {
        return Response.json({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } }, { status: 401 });
      }
    }

    const url = new URL(request.url);
    const parsed = querySchema.safeParse({
      symbol: url.searchParams.get("symbol") ?? undefined,
      page: url.searchParams.get("page") ?? undefined,
      pageSize: url.searchParams.get("pageSize") ?? undefined,
      filter: url.searchParams.get("filter") ?? undefined,
    });
    if (!parsed.success) return badRequest(parsed.error);
    const { symbol, page, pageSize, filter } = parsed.data;

    const entries = await getTokenizedStockCatalog();
    const asset = getStoredAssetBySymbol(entries, symbol) ?? getStoredAssetByAddress(entries, symbol);
    if (!asset) {
      return apiError(404, "NOT_FOUND", "Unknown asset");
    }
    const assetFilter = resolveAssetFilter(entries, asset.symbol);
    const morpho = canonicalTokenizedMarketForSymbol(asset.symbol) != null;
    const mode = networkModeFromRequest(request);
    // Morpho vaults are Base Mainnet only: a testnet request never sees mainnet vault history.
    const withVault = mode === "mainnet" && (morpho || asset.symbol === "USDC") && (filter === "all" || filter === "vault");

    if (mockMode()) {
      const collected: ScopedActivityItem[] =
        filter === "vault"
          ? []
          : MOCK.payments.payments.filter((payment) => matchesPaymentAsset(payment, assetFilter)).flatMap((payment) =>
              paymentToScopedItems(payment, assetFilter),
            );
      if (withVault) {
        for (const tx of getMockVaultHistory({ page: 1, limit: 50, filter: "all", asset: assetFilter }).items) {
          collected.push(vaultTxToScopedItem(tx));
        }
      }
      const matching = collected.filter((item) => matchesActivityFilter(item, filter)).sort(sortNewest);
      const total = matching.length;
      return Response.json({
        items: matching.slice((page - 1) * pageSize, page * pageSize),
        page,
        pageSize,
        total,
        hasMore: page * pageSize < total,
      });
    }

    const user = await requireUser();
    if (user instanceof Response) return user;
    const database = db();
    if (!database) return apiError(503, "SERVICE_UNAVAILABLE", "Service unavailable");
    const lockBlock = await requireAppLockReadAccess(database, request, user.id);
    if (lockBlock) return lockBlock;

    const [history, vaultHistory] = await Promise.all([
      filter === "vault" ? Promise.resolve({ items: [] as Awaited<ReturnType<typeof pagedHistory>>["items"], total: 0 }) : pagedHistory(database, user.id, page, pageSize, mode, assetFilter),
      withVault
        ? listScopedVaultHistory(database, user.id, { page, limit: pageSize, filter: "all", assetFilter })
        : Promise.resolve({ items: [] as Awaited<ReturnType<typeof listScopedVaultHistory>>["items"], total: 0 }),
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

    const matching = collected.filter((item) => matchesActivityFilter(item, filter)).sort(sortNewest);
    const total = history.total + vaultHistory.total;
    return Response.json({
      items: matching.slice(0, pageSize),
      page,
      pageSize,
      total,
      hasMore: page * pageSize < total,
    });
  });
}
