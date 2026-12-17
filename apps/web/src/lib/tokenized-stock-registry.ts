import generatedRegistry from "@/lib/generated/tokenized-stock-registry.json";

/**
 * Client-safe synchronous resolution over the slim generated registry (Phase 2): every live
 * positive-supply B20 asset with its chain identity, without the heavy catalog snapshot and
 * without server-only imports. Written by scripts/sync-tokenized-stocks.mjs; regenerated on
 * every manual sync. Server code should prefer the richer catalog entry APIs - this module is
 * for surfaces that must resolve synchronously inside the browser bundle.
 */

export interface StockRegistryEntry {
  /** Canonical B20 ticker (`TSLAc`). */
  symbol: string;
  /** Bare display ticker (`TSLA`). */
  bareTicker: string;
  name: string;
  contractAddress: string;
  decimals: number;
  /** Primary (Tier 1, default-enabled) or strictly direct-only secondary. */
  primary: boolean;
  icon: string | null;
  /** Issuer transfer pause as of the last sync - live reads re-check, this is the hint. */
  transferPaused: boolean;
}

const REGISTRY: readonly StockRegistryEntry[] = generatedRegistry as StockRegistryEntry[];

const BY_SYMBOL = new Map<string, StockRegistryEntry>();
const BY_CONTRACT = new Map<string, StockRegistryEntry>();
for (const entry of REGISTRY) {
  BY_SYMBOL.set(entry.symbol.toUpperCase(), entry);
  BY_SYMBOL.set(entry.bareTicker.toUpperCase(), entry);
  BY_CONTRACT.set(entry.contractAddress.toLowerCase(), entry);
}

export function registryEntries(): readonly StockRegistryEntry[] {
  return REGISTRY;
}

/** Resolve any user-facing symbol form (canonical `TSLAc` or bare `TSLA`), or null. */
export function registryEntryBySymbol(symbol: string | null | undefined): StockRegistryEntry | null {
  const clean = (symbol ?? "").trim().toUpperCase();
  if (!clean) return null;
  return BY_SYMBOL.get(clean) ?? null;
}

/** Resolve by contract address, case-insensitive - impostors never resolve. */
export function registryEntryByContract(address: string | null | undefined): StockRegistryEntry | null {
  const clean = (address ?? "").trim().toLowerCase();
  if (!clean) return null;
  return BY_CONTRACT.get(clean) ?? null;
}
