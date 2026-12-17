import { BASE_USDC_ADDRESS } from "@/lib/swap";
import { catalogEntryFor } from "@/lib/tokenized-stock-catalog-server";

/**
 * Server-side swap asset metadata, catalog-driven (Phase 2): every live positive-supply B20
 * stock resolves here, never just the 12 legacy seeds. Because resolution runs through the
 * validated stored catalog, an impostor contract sharing only a ticker can never resolve - the
 * catalog itself is prefix-pinned (`0xb200...`) at sync time.
 *
 * `price` is the issuer NAV and stays null when the feed omits it - it is NEVER coerced to 0,
 * because most secondary stocks carry no NAV and a fabricated zero would corrupt every
 * price-dependent check downstream. Consumers must branch on null explicitly.
 */
export interface SwapAssetMeta {
  /** Bare display ticker (`TSLA`), matching the legacy seed-era shape. */
  symbol: string;
  name: string;
  /** Canonical ERC-20 contract, or null only for an asset with no live contract (never the case for catalog stocks). */
  address: string | null;
  decimals: number;
  /** Issuer NAV in USD, or null when the feed does not publish one. */
  price: number | null;
  icon: string;
}

export function swapAssetMeta(symbol: string): SwapAssetMeta | null {
  const clean = symbol.trim().toUpperCase();
  if (clean === "USDC") {
    return { symbol: "USDC", name: "USD Coin", address: BASE_USDC_ADDRESS, decimals: 6, price: 1, icon: "/brand/usdc-token.svg" };
  }
  const entry = catalogEntryFor(clean);
  if (!entry) return null;
  return {
    symbol: entry.bareSymbol,
    name: entry.name,
    address: entry.contractAddress,
    decimals: entry.decimals,
    price: entry.navPrice,
    icon: entry.localIcon ?? "",
  };
}

export function isSwapAssetSymbol(symbol: string): boolean {
  return Boolean(swapAssetMeta(symbol));
}

/** The validated catalog entry for a swappable stock, for pause/supply-aware gates. */
export function swapCatalogEntry(symbol: string) {
  const clean = symbol.trim().toUpperCase();
  if (clean === "USDC") return null;
  return catalogEntryFor(clean);
}
