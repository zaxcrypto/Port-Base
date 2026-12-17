import { getCachedEthUsdPrice, coinbaseTokenizedStocks, tokenizedStockMarketPriceUsd } from "./tokenized-stock-feed";
import { catalogEntryFor } from "./tokenized-stock-catalog-server";

/** Thrown when a spend-envelope price cannot be produced; call sites answer 503 and reserve nothing. */
export class PriceUnavailableError extends Error {
  constructor(symbol: string) {
    super(`Price unavailable for ${symbol}`);
    this.name = "PriceUnavailableError";
  }
}

/**
 * Deliberate over-counting ceiling for a stock whose issuer publishes no NAV at all (most of
 * the 228 secondary assets): token units map 1:1-ish to underlying shares, and essentially no
 * listed share trades anywhere near $2,000, so the envelope can never be understated even for
 * the priciest names. The alternative - fabricating a zero price - would silently strip the
 * daily-limit protection, and refusing outright would make most of the catalog unsendable.
 */
const UNPRICED_STOCK_ENVELOPE_CEILING_USD = 2_000;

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
  // Catalog-driven: any live positive-supply B20 stock. Priced conservatively - the freshest of
  // the issuer feed NAV or the stored snapshot NAV, doubled and rounded up - and when neither
  // exists, the flat per-unit ceiling that deliberately over-counts instead of ever
  // under-counting the daily envelope.
  const entry = catalogEntryFor(sym);
  if (!entry) {
    throw new PriceUnavailableError(sym);
  }
  let reference: number | null = entry.navPrice;
  try {
    const feedTokens = await coinbaseTokenizedStocks();
    const live = feedTokens.find((token) => token.symbol?.toUpperCase() === entry.symbol.toUpperCase());
    if (live && typeof live.nav_price === "number" && live.nav_price > 0) {
      reference = live.nav_price;
    }
  } catch {
    // A feed outage degrades to the stored NAV rather than blocking sends.
  }
  if (!Number.isFinite(reference) || reference === null || reference <= 0) {
    // No issuer NAV at all (most secondary stocks): the LI.FI venue price is the real market
    // reference, still doubled for envelope headroom. Only when even the venue cannot price the
    // token does the flat conservative ceiling apply.
    try {
      const venue = await tokenizedStockMarketPriceUsd(entry.contractAddress);
      if (venue != null && Number.isFinite(venue) && venue > 0) {
        return Math.ceil(venue * 2 * 1e6) / 1e6;
      }
    } catch {
      // A venue outage degrades to the flat ceiling rather than blocking sends.
    }
    return UNPRICED_STOCK_ENVELOPE_CEILING_USD;
  }
  return Math.ceil((reference ?? 0) * 2 * 1e6) / 1e6;
}
