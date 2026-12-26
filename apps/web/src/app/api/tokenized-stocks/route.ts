import { connection } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/db/client";
import { mockMode } from "@/lib/mock-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { readBaseCatalogStockBalances, resolveUserBaseAddress } from "@/lib/base-balances";
import { guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { limitRequest } from "@/lib/rate-limit";
import { coalesceInFlight } from "@/lib/server-coalesce";
import { requireUser } from "@/lib/session";
import { getTokenizedStockCatalog } from "@/lib/tokenized-stock-catalog-server";
import {
  isB20ContractAddress,
  resolveCatalogEntry,
  type TokenizedStockCatalogEntry,
} from "@/lib/tokenized-stock-catalog";
import { coinbaseTokenizedStocks, hydrateCatalogStock, tokenizedStockMarketPriceUsd } from "@/lib/tokenized-stock-feed";
import { TOKENIZED_STOCK_SEEDS } from "@/lib/tokenized-stocks";

export const maxDuration = 10;

/**
 * Optional `?symbols=` filter: the portfolio's asset-visibility prefs travel with the request
 * so hidden stocks are never priced or balance-read at all - the fetch itself skips them rather
 * than filtering after the fact. Inputs accept canonical (`NFLXc`), bare (`NFLX`) or legacy
 * (`SPACEX`) forms and normalize to the canonical catalog symbol. An absent param keeps the
 * legacy all-assets response (send/swap flows still need every asset); a present-but-empty
 * param means every stock is hidden and yields an empty payload with zero external work.
 */
function requestedCanonicalSymbols(request: Request, catalog: TokenizedStockCatalogEntry[]): Set<string> | null {
  const param = new URL(request.url).searchParams.get("symbols");
  if (param === null) return null;
  const out = new Set<string>();
  for (const raw of param.split(",")) {
    const entry = resolveCatalogEntry(catalog, raw);
    if (entry) out.add(entry.symbol);
  }
  return out;
}

function filterCatalogByRequest(catalog: TokenizedStockCatalogEntry[], requested: Set<string> | null): TokenizedStockCatalogEntry[] {
  const contracted = catalog.filter((entry) => entry.contractAddress);
  if (requested === null) return contracted;
  return contracted.filter((entry) => requested.has(entry.symbol));
}

/** Static offline fallback prices keyed by lowercase contract, from the verified seed snapshot. */
const SEED_FALLBACK_PRICE_BY_CONTRACT = new Map(
  TOKENIZED_STOCK_SEEDS
    .filter((seed) => seed.contractAddress)
    .map((seed) => [seed.contractAddress!.toLowerCase(), seed.fallbackPrice] as const),
);

/** Live market prices (LI.FI) for catalog entries whose feed carries no nav, keyed canonical. */
async function catalogMarketPrices(navless: TokenizedStockCatalogEntry[]): Promise<Map<string, number>> {
  const priced = new Map<string, number>();
  await Promise.all(
    navless.map(async (entry) => {
      const price = await tokenizedStockMarketPriceUsd(entry.contractAddress);
      if (price != null) priced.set(entry.symbol, price);
    }),
  );
  return priced;
}

export async function GET(request: Request) {
  return guarded("tokenized-stocks", async () => {
    await connection();
    if (mockMode()) {
      const catalog = await getTokenizedStockCatalog();
      const symbols = requestedCanonicalSymbols(request, catalog);
      const { mockTokenizedStockBalance } = await import("@/mocks/ledger");
      // requireUser wraps the real Better Auth session, which does not exist against fixtures,
      // so the demo short-circuits here: a spread of fractional share positions across the
      // Tier 1 blue chips, priced from the catalog's live-synced nav with market fallback.
      const cookieStore = await cookies();
      const sessionCookie = cookieStore.get("fazer_mock_session")?.value;
      if (!sessionCookie || sessionCookie === "signed-out") {
        return Response.json({ error: { code: "UNAUTHORIZED", message: "Sign in to continue" } }, { status: 401 });
      }
      // Balances come from the shared mutable mock ledger, so swaps/vaults update this read
      // immediately instead of returning a fixed snapshot.
      const mockBalances: Record<string, number> = {};
      for (const entry of catalog) {
        mockBalances[entry.symbol] = mockTokenizedStockBalance(entry.symbol);
      }
      const visible = filterCatalogByRequest(catalog, symbols);
      if (visible.length === 0) {
        return Response.json({ stocks: [], totalUsdValue: 0, asOf: new Date().toISOString() });
      }
      const navless = visible.filter((entry) =>
        entry.navPrice == null &&
        !entry.zeroSupply &&
        entry.tier !== 3 &&
        !SEED_FALLBACK_PRICE_BY_CONTRACT.has(entry.contractAddress.toLowerCase()),
      );
      const marketPrices = await catalogMarketPrices(navless);
      const mockStocks = visible.map((entry) => hydrateCatalogStock(
        entry,
        undefined,
        mockBalances[entry.symbol] ?? 0,
        marketPrices.get(entry.symbol) ?? null,
        SEED_FALLBACK_PRICE_BY_CONTRACT.get(entry.contractAddress.toLowerCase()) ?? null,
      ));
      return Response.json({
        stocks: mockStocks,
        totalUsdValue: mockStocks.reduce((sum, stock) => sum + stock.usdValue, 0),
        asOf: new Date().toISOString(),
      });
    }
    const user = await requireUser();
    if (user instanceof Response) return user;
    const [limited, lockBlock] = await Promise.all([
      limitRequest(`tokenized-stocks:${user.id}`, 60),
      requireAppLockReadAccess(db(), request, user.id),
    ]);
    if (limited) return limited;
    if (lockBlock) return lockBlock;
    const catalog = await getTokenizedStockCatalog();
    const symbols = requestedCanonicalSymbols(request, catalog);
    const visible = filterCatalogByRequest(catalog, symbols);
    if (visible.length === 0) {
      // Every stock hidden: the privacy gate means zero external work - no price feed, no
      // balance batch, nothing.
      return Response.json({ stocks: [], totalUsdValue: 0, asOf: new Date().toISOString() });
    }
    const symbolsKey = symbols === null ? "*" : [...symbols].sort().join(",");
    const payload = await coalesceInFlight(`tokenized-stocks:${user.id}:${symbolsKey}`, async () => {
      const tokens = await coinbaseTokenizedStocks();
      let balances: Record<string, number> = {};
      try {
        const address = await resolveUserBaseAddress(user.id);
        // Enabled-only multicall: exactly the visible catalog contracts in one batched
        // Multicall3 read - never the seed-only subset, never per-token RPC fan-out.
        if (address) {
          balances = await readBaseCatalogStockBalances(
            address,
            visible.map((entry) => ({
              contractAddress: entry.contractAddress,
              symbol: entry.symbol,
              decimals: entry.decimals,
            })),
          );
        }
      } catch (err) {
        log.warn("live tokenized stock balances failed", {
          userId: user.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      // Impostor guard: feed rows join by canonical contract AND pinned B20 prefix - never by
      // symbol, so a look-alike ticker can never inject pricing or metadata into a real asset.
      const feedByContract = new Map(
        tokens
          .filter((token) => isB20ContractAddress(token.contract_address ?? null))
          .map((token) => [(token.contract_address as string).toLowerCase(), token] as const),
      );
      const navless = visible.filter((entry) => {
        if (entry.zeroSupply) return false;
        // Only fetch live DEX prices for held Tier 3 stocks so zero-balance long-tail rows stay free.
        if (entry.tier === 3 && !((balances[entry.symbol] ?? 0) > 0)) return false;
        const feed = feedByContract.get(entry.contractAddress.toLowerCase());
        const nav = typeof feed?.nav_price === "number" ? feed.nav_price : entry.navPrice;
        return nav == null;
      });
      const marketPrices = await catalogMarketPrices(navless);
      const stocks = visible.map((entry) => {
        const feedToken = feedByContract.get(entry.contractAddress.toLowerCase());
        return hydrateCatalogStock(
          entry,
          feedToken,
          balances[entry.symbol] ?? 0,
          marketPrices.get(entry.symbol) ?? null,
          SEED_FALLBACK_PRICE_BY_CONTRACT.get(entry.contractAddress.toLowerCase()) ?? null,
        );
      });
      return {
        stocks,
        totalUsdValue: stocks.reduce((sum, stock) => sum + stock.usdValue, 0),
        asOf: new Date().toISOString(),
      };
    });
    return Response.json(payload);
  });
}
