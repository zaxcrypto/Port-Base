/** Cryptographic network isolation modes. Mainnet is always the safe default. */
export type NetworkMode = "mainnet" | "testnet";

export const NETWORK_MODES = ["mainnet", "testnet"] as const satisfies readonly NetworkMode[];
export const NETWORK_MODE_HEADER = "x-fazer-network-mode";

/**
 * The product-wide default network mode, from `NEXT_PUBLIC_DEFAULT_NETWORK_MODE`. Only the exact
 * value "testnet" opts into a testnet default; unset, malformed, or mixed-case input fails safe to
 * mainnet. NEXT_PUBLIC variables are inlined at build time, so this helper is the single source of
 * truth on server and client alike - never read the env variable anywhere else.
 */
export function defaultNetworkMode(): NetworkMode {
  return process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE === "testnet" ? "testnet" : "mainnet";
}

/**
 * Exact lowercase input wins: "testnet" selects testnet, "mainnet" selects mainnet. Only missing,
 * malformed, or mixed-case input falls back to the configured product default.
 */
export function parseNetworkMode(value: unknown): NetworkMode {
  if (value === "testnet") return "testnet";
  if (value === "mainnet") return "mainnet";
  return defaultNetworkMode();
}

export function networkModeFromHeaders(headers: Headers): NetworkMode {
  return parseNetworkMode(headers.get(NETWORK_MODE_HEADER));
}

export function networkModeFromRequest(request: Request): NetworkMode {
  const header = request.headers.get(NETWORK_MODE_HEADER);
  if (header !== null) return parseNetworkMode(header);
  // EventSource cannot send custom headers. Money-bearing SSE routes therefore carry the same
  // value as an exact lowercase query parameter; malformed or missing input still falls back to
  // the product default.
  try {
    return parseNetworkMode(new URL(request.url).searchParams.get("networkMode"));
  } catch {
    return defaultNetworkMode();
  }
}

/** Circle blockchain identifiers valid in each isolated Circle environment. */
export const MAINNET_CIRCLE_BLOCKCHAINS = new Set([
  "ARC",
  "BASE",
  "ETH",
  "ARB",
  "OP",
  "AVAX",
  "MATIC",
  "UNI",
  "MONAD",
  "SOL",
]);

export const TESTNET_CIRCLE_BLOCKCHAINS = new Set([
  "ARC-TESTNET",
  "BASE-SEPOLIA",
  "ETH-SEPOLIA",
  "ARB-SEPOLIA",
  "OP-SEPOLIA",
  "AVAX-FUJI",
  "MATIC-AMOY",
  "UNI-SEPOLIA",
  "MONAD-TESTNET",
  "SOL-DEVNET",
]);

export function circleBlockchainsForMode(mode: NetworkMode): ReadonlySet<string> {
  return mode === "testnet" ? TESTNET_CIRCLE_BLOCKCHAINS : MAINNET_CIRCLE_BLOCKCHAINS;
}

export function isCircleBlockchainAllowed(mode: NetworkMode, blockchain: unknown): blockchain is string {
  return typeof blockchain === "string" && circleBlockchainsForMode(mode).has(blockchain);
}

export function assertCircleBlockchainAllowed(mode: NetworkMode, blockchain: unknown): asserts blockchain is string {
  if (!isCircleBlockchainAllowed(mode, blockchain)) {
    throw new Error(`Circle blockchain ${String(blockchain)} is not valid for ${mode}`);
  }
}
