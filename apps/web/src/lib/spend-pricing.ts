import { getCachedEthUsdPrice } from "./tokenized-stock-feed";
import { tokenizedStockSeed } from "./tokenized-stocks";

/** Thrown when a spend-envelope price cannot be produced; call sites answer 503 and reserve nothing. */
export class PriceUnavailableError extends Error {
  constructor(symbol: string) {
    super(`Price unavailable for ${symbol}`);
    this.name = "PriceUnavailableError";
  }
}

/**
 * The USDC value of one unit of a spendable asset for the daily spend envelope. Fails closed: an ETH
 * price read that cannot complete throws instead of guessing, and stocks without a live price use a
 * conservative ceiling (2x the reference price, rounded up) so the envelope can never be understated.
 */
export async function envelopeUnitPriceUsd(symbol: string): Promise<number> {
  const sym = symbol.trim().toUpperCase();
  if (sym === "ETH") {
    try {
      const price = await getCachedEthUsdPrice();
      if (!Number.isFinite(price) || price <= 0) throw new Error("bad price");
      return price;
    } catch {
      throw new PriceUnavailableError(sym);
    }
  }
  const seed = tokenizedStockSeed(sym);
  if (!seed || !Number.isFinite(seed.fallbackPrice) || seed.fallbackPrice <= 0) {
    throw new PriceUnavailableError(sym);
  }
  return Math.ceil(seed.fallbackPrice * 2 * 1e6) / 1e6;
}
