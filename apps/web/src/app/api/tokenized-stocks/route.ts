import { connection } from "next/server";
import { db } from "@/db/client";
import { mockMode } from "@/lib/api/mocks";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { readBaseTokenizedStockBalances, resolveUserBaseAddress } from "@/lib/base-balances";
import { guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { coinbaseTokenizedStocks, hydrateTokenizedStock, tokenizedStockMarketPrices } from "@/lib/tokenized-stock-feed";
import { TOKENIZED_STOCK_SEEDS } from "@/lib/tokenized-stocks";

export const maxDuration = 10;

export async function GET(request: Request) {
  return guarded("tokenized-stocks", async () => {
    await connection();
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`tokenized-stocks:${user.id}`, 60);
    if (limited) return limited;
    if (!mockMode()) {
      const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
      if (lockBlock) return lockBlock;
    }
    const tokens = await coinbaseTokenizedStocks();
    let balances: Record<string, number> = {};
    if (mockMode()) {
      balances = { NVDA: 0.5, AAPL: 0.25 };
    } else {
      try {
        const address = await resolveUserBaseAddress(user.id);
        if (address) balances = await readBaseTokenizedStockBalances(address);
      } catch (err) {
        log.warn("live tokenized stock balances failed", {
          userId: user.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const visibleSeeds = mockMode()
      ? TOKENIZED_STOCK_SEEDS
      : TOKENIZED_STOCK_SEEDS.filter((seed) => seed.contractAddress);
    const marketPrices = await tokenizedStockMarketPrices(visibleSeeds, tokens);
    const stocks = visibleSeeds.map((seed) => {
      const apiToken = tokens.find(
        (token) => token.symbol?.toUpperCase() === seed.apiSymbol.toUpperCase(),
      );
      return hydrateTokenizedStock(seed, apiToken, balances[seed.symbol] ?? 0, marketPrices.get(seed.symbol) ?? null);
    });
    return Response.json({
      stocks,
      totalUsdValue: stocks.reduce((sum, stock) => sum + stock.usdValue, 0),
      asOf: new Date().toISOString(),
    });
  });
}
