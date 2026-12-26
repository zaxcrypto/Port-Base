import { createTransport, ExecutionRevertedError, http, RpcRequestError, type Transport } from "viem";
import type { CctpChainId } from "./cctp-chains";
import type { NetworkMode } from "./network-mode";

/**
 * One RPC failover plan for every EVM + Solana read in Fazer. Per chain, transports are tried
 * in a fixed order (never ranked/raced): Alchemy 1 -> Blockscout Pro 1 -> Alchemy 2 ->
 * Blockscout Pro 2 -> Alchemy 3 -> official public RPC. Any tier whose env key is unset is
 * omitted, so a box with only the primary key still gets the official-RPC safety net.
 *
 * Keys are read from env only, never hardcoded: the primary Alchemy key rides inside each
 * chain's `*_RPC_URL` (`https://<slug>.g.alchemy.com/v2/<key>`), Alchemy 2 & 3 come from
 * ALCHEMY_BACKUP_API_KEYS, and Blockscout Pro bearer tokens from BLOCKSCOUT_PRO_API_KEYS.
 * An Alchemy key works across every network, only the slug picks the chain.
 */

type Env = Record<string, string | undefined>;

/** Alchemy network slug per Fazer chain, derived from the configured URL when it's Alchemy. */
export const ALCHEMY_SLUG_BY_CHAIN: Record<CctpChainId, string> = {
  arc: "arc-testnet",
  base: "base-sepolia",
  arbitrum: "arb-sepolia",
  optimism: "opt-sepolia",
  avalanche: "avax-fuji",
  polygon: "polygon-amoy",
  unichain: "unichain-sepolia",
  monad: "monad-testnet",
  solana: "solana-devnet",
};

export const MAINNET_ALCHEMY_SLUG_BY_CHAIN: Record<CctpChainId, string> = {
  arc: "arc-mainnet",
  base: "base-mainnet",
  arbitrum: "arb-mainnet",
  optimism: "opt-mainnet",
  avalanche: "avax-mainnet",
  polygon: "polygon-mainnet",
  unichain: "unichain-mainnet",
  monad: "monad-mainnet",
  solana: "solana-mainnet",
};

export function alchemySlugFor(chainId: CctpChainId, mode: NetworkMode = "mainnet"): string {
  return mode === "testnet" ? ALCHEMY_SLUG_BY_CHAIN[chainId] : MAINNET_ALCHEMY_SLUG_BY_CHAIN[chainId];
}

/**
 * Chains Blockscout's JSON-RPC gateway serves (`POST https://api.blockscout.com/{chainId}/json-rpc`).
 * An unsupported entry only wastes one failed attempt before the next tier, but skipping is free.
 */
export const BLOCKSCOUT_SUPPORTED_CHAIN_IDS: ReadonlySet<number> = new Set([
  5042002, // Arc testnet, testnet.arcscan.app is Blockscout
  84532, // Base Sepolia
  421614, // Arbitrum Sepolia
  11155420, // OP Sepolia
  43113, // Avalanche Fuji
  80002, // Polygon Amoy
  1301, // Unichain Sepolia
  10143, // Monad testnet, monadexplorer is Blockscout
  11155111, // Ethereum Sepolia
  1, // Ethereum mainnet
  8453, // Base mainnet
  42161, // Arbitrum mainnet
  10, // OP mainnet
  130, // Unichain mainnet
]);

export const BLOCKSCOUT_JSON_RPC_BASE = "https://api.blockscout.com";

const ALCHEMY_URL_RE = /^https:\/\/([a-z0-9-]+)\.g\.alchemy\.com\/v2\/([A-Za-z0-9_-]+)\/?$/i;

export function parseAlchemyRpcUrl(url: string | undefined): { slug: string; key: string } | null {
  const match = url ? ALCHEMY_URL_RE.exec(url.trim()) : null;
  return match ? { slug: match[1].toLowerCase(), key: match[2] } : null;
}

function keyList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
}

/** The six keys behind the failover plan, in tier order. Any may be undefined. */
export function rpcApiKeys(env: Env = process.env) {
  const [alchemy2, alchemy3] = keyList(env.ALCHEMY_BACKUP_API_KEYS);
  const [blockscout1, blockscout2] = keyList(env.BLOCKSCOUT_PRO_API_KEYS);
  return {
    /** Optional global Alchemy 1, normally the key already inside each `*_RPC_URL` is used. */
    alchemy1: env.ALCHEMY_API_KEY?.trim() || undefined,
    alchemy2,
    alchemy3,
    blockscout1,
    blockscout2,
  };
}

export interface RpcEndpoint {
  url: string;
  headers?: Record<string, string>;
  /** Tier label for tests/debugging, never carries a key. */
  tier: "alchemy-1" | "primary" | "blockscout-1" | "alchemy-2" | "blockscout-2" | "alchemy-3" | "extra" | "official";
}

function dedupe(endpoints: readonly (RpcEndpoint | undefined)[]): RpcEndpoint[] {
  // Two tiers can share a URL (both Blockscout keys hit the same {chainId}/json-rpc path),
  // what distinguishes them is the header, so the dedupe key includes it.
  const seen = new Set<string>();
  const out: RpcEndpoint[] = [];
  for (const e of endpoints) {
    if (!e) continue;
    const key = `${e.url}${e.headers?.authorization ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

/**
 * Ordered EVM endpoint list for one chain. `paidUrl` (a paid plan endpoint like
 * ARC_PAID_RPC_URL) leads when set; `primaryUrl` (the chain's `*_RPC_URL`) follows as the
 * first free fallback. When the leading URL is an Alchemy URL it's "Alchemy 1"; backup keys
 * rebuild the same URL on the same slug (the configured slug wins over the static map, so a
 * custom slug can't strand backups).
 */
export function evmRpcEndpoints(opts: {
  chainId: number;
  alchemySlug?: string;
  paidUrl?: string;
  primaryUrl?: string;
  extraUrls?: readonly string[];
  officialUrls?: readonly string[];
  env?: Env;
}): RpcEndpoint[] {
  const keys = rpcApiKeys(opts.env ?? process.env);
  const parsedPaid = parseAlchemyRpcUrl(opts.paidUrl);
  const parsed = parsedPaid ?? parseAlchemyRpcUrl(opts.primaryUrl);
  const slug = parsed?.slug ?? opts.alchemySlug;
  const primaryKey = parsed?.key ?? keys.alchemy1;

  const alchemy = (key: string | undefined, tier: "alchemy-2" | "alchemy-3"): RpcEndpoint | undefined =>
    key && slug ? { url: `https://${slug}.g.alchemy.com/v2/${key}`, tier } : undefined;
  const blockscout = (key: string | undefined, tier: "blockscout-1" | "blockscout-2"): RpcEndpoint | undefined =>
    key && BLOCKSCOUT_SUPPORTED_CHAIN_IDS.has(opts.chainId)
      ? {
          url: `${BLOCKSCOUT_JSON_RPC_BASE}/${opts.chainId}/json-rpc`,
          headers: { authorization: `Bearer ${key}` },
          tier,
        }
      : undefined;

  return dedupe([
    opts.paidUrl ? { url: opts.paidUrl, tier: parsedPaid ? "alchemy-1" : "primary" } : undefined,
    opts.primaryUrl
      ? { url: opts.primaryUrl, tier: parseAlchemyRpcUrl(opts.primaryUrl) ? "alchemy-1" : "primary" }
      : primaryKey && slug
        ? { url: `https://${slug}.g.alchemy.com/v2/${primaryKey}`, tier: "alchemy-1" }
        : undefined,
    blockscout(keys.blockscout1, "blockscout-1"),
    alchemy(keys.alchemy2, "alchemy-2"),
    blockscout(keys.blockscout2, "blockscout-2"),
    alchemy(keys.alchemy3, "alchemy-3"),
    ...(opts.extraUrls ?? []).map((url): RpcEndpoint => ({ url, tier: "extra" })),
    ...(opts.officialUrls ?? []).map((url): RpcEndpoint => ({ url, tier: "official" })),
  ]);
}

/** Default per-RPC timeout (4.5s) so slow endpoints fail over quickly instead of stalling quotes. */
export const DEFAULT_RPC_TIMEOUT_MS = 4_500;

/**
 * Transport-level failures (timeout/429/5xx/network drop) before an endpoint is deprioritized
 * behind healthy fallbacks. One failure is enough: sequential bridge reads (dest gas, source gas,
 * relayer health) can't afford another 4.5s stall on a primary that just timed out. The endpoint
 * is only moved to the back, never removed, and recovers automatically on the next success.
 */
const RPC_CIRCUIT_FAILURE_THRESHOLD = 1;
/** Cooldown window (30s) during which an unhealthy endpoint moves to the back of the failover list. */
const RPC_CIRCUIT_COOLDOWN_MS = 30_000;

/**
 * Verified public fallback RPCs for every supported chain, guaranteeing >= 2 distinct endpoints
 * per chain even when optional env keys are absent.
 */
export const PUBLIC_FALLBACK_RPCS_BY_CHAIN: Record<CctpChainId, readonly string[]> = {
  arc: [
    "https://rpc.testnet.arc.network",
    "https://rpc.quicknode.testnet.arc.network",
    "https://rpc.blockdaemon.testnet.arc.network",
  ],
  base: [
    "https://sepolia.base.org",
    "https://base-sepolia-rpc.publicnode.com",
  ],
  arbitrum: [
    "https://sepolia-rollup.arbitrum.io/rpc",
    "https://arbitrum-sepolia-rpc.publicnode.com",
  ],
  optimism: [
    "https://sepolia.optimism.io",
    "https://optimism-sepolia-rpc.publicnode.com",
  ],
  avalanche: [
    "https://api.avax-test.network/ext/bc/C/rpc",
    "https://avalanche-fuji-c-chain-rpc.publicnode.com",
  ],
  polygon: [
    "https://polygon-amoy-bor-rpc.publicnode.com",
    "https://rpc-amoy.polygon.technology",
  ],
  unichain: [
    "https://sepolia.unichain.org",
    "https://unichain-sepolia-rpc.publicnode.com",
  ],
  monad: [
    "https://testnet-rpc.monad.xyz",
    "https://monad-testnet.drpc.org",
    "https://rpc.ankr.com/monad_testnet",
  ],
  solana: [
    "https://api.devnet.solana.com",
    "https://solana-devnet.api.onfinality.io/public",
  ],
};

export const MAINNET_PUBLIC_FALLBACK_RPCS_BY_CHAIN: Record<CctpChainId, readonly string[]> = {
  arc: ["https://rpc.mainnet.arc.io", "https://rpc.quicknode.mainnet.arc.network"],
  base: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"],
  arbitrum: ["https://arb1.arbitrum.io/rpc", "https://arbitrum-one-rpc.publicnode.com"],
  optimism: ["https://mainnet.optimism.io", "https://optimism-rpc.publicnode.com"],
  avalanche: ["https://api.avax.network/ext/bc/C/rpc", "https://avalanche-c-chain-rpc.publicnode.com"],
  polygon: ["https://polygon-rpc.com", "https://polygon-bor-rpc.publicnode.com"],
  unichain: ["https://mainnet.unichain.org", "https://unichain-rpc.publicnode.com"],
  monad: ["https://rpc.monad.xyz", "https://monad-mainnet.drpc.org"],
  solana: ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"],
};

export function publicFallbackRpcsFor(chainId: CctpChainId, mode: NetworkMode = "mainnet"): readonly string[] {
  return mode === "testnet" ? PUBLIC_FALLBACK_RPCS_BY_CHAIN[chainId] : MAINNET_PUBLIC_FALLBACK_RPCS_BY_CHAIN[chainId];
}

interface EndpointHealth {
  failures: number;
  unhealthyUntil: number;
}

const endpointHealth = new Map<string, EndpointHealth>();

function endpointKey(e: RpcEndpoint): string {
  return `${e.url}${e.headers?.authorization ?? ""}`;
}

export function recordRpcFailure(endpoint: RpcEndpoint, now = Date.now()): void {
  const key = endpointKey(endpoint);
  const current = endpointHealth.get(key) ?? { failures: 0, unhealthyUntil: 0 };
  const failures = current.failures + 1;
  endpointHealth.set(key, {
    failures,
    unhealthyUntil: failures >= RPC_CIRCUIT_FAILURE_THRESHOLD ? now + RPC_CIRCUIT_COOLDOWN_MS : current.unhealthyUntil,
  });
}

export function recordRpcSuccess(endpoint: RpcEndpoint): void {
  endpointHealth.delete(endpointKey(endpoint));
}

export function orderRpcEndpointsByHealth(endpoints: readonly RpcEndpoint[], now = Date.now()): RpcEndpoint[] {
  const healthy: RpcEndpoint[] = [];
  const degraded: RpcEndpoint[] = [];
  for (const ep of endpoints) {
    const h = endpointHealth.get(endpointKey(ep));
    if (h && h.unhealthyUntil > now) degraded.push(ep);
    else healthy.push(ep);
  }
  return [...healthy, ...degraded];
}

export function resetRpcHealthForTest(): void {
  endpointHealth.clear();
}

/**
 * JSON-RPC error codes that are a valid answer, not a provider failure - matching viem's
 * `fallback` transport `shouldThrow`: tx rejected (-32003), user rejected (4001 + CAIP 5000),
 * WalletConnect session settlement (7000). These surface unchanged, never failing over and
 * never deprioritizing an endpoint.
 */
const EVM_NO_FAILOVER_CODES: ReadonlySet<number> = new Set([-32003, 4001, 5000, 7000]);

/**
 * True when an error is a legitimate chain answer rather than a dead endpoint: contract reverts
 * ("execution reverted", "gas required exceeds allowance") and user/tx rejections. `RpcRequestError`
 * bodies that don't match still fail over (like viem's `fallback`) but are never recorded as a
 * provider failure - the endpoint answered, so it is alive.
 */
function isValidChainAnswerError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code === "number" && EVM_NO_FAILOVER_CODES.has(code)) return true;
  const message = err instanceof Error ? err.message : String(err);
  return ExecutionRevertedError.nodeMessage.test(message);
}

type EndpointRequest = (args: { method: string; params?: unknown }) => Promise<unknown>;

/**
 * Runs one JSON-RPC call across the endpoint plan, choosing order at request time from the shared
 * health tracker (unhealthy endpoints sit at the back until their cooldown lapses). Provider-level
 * failures are recorded so the next call starts on a healthy endpoint; valid chain answers
 * (reverts, rejections) propagate unchanged, exactly like viem's `fallback` transport.
 */
export async function requestAcrossEvmEndpoints<T = unknown>(
  entries: readonly { endpoint: RpcEndpoint; request: EndpointRequest }[],
  args: { method: string; params?: unknown },
): Promise<T> {
  const byKey = new Map(entries.map((e) => [endpointKey(e.endpoint), e]));
  let lastError: unknown;
  for (const ep of orderRpcEndpointsByHealth(entries.map((e) => e.endpoint))) {
    const entry = byKey.get(endpointKey(ep));
    if (!entry) continue;
    try {
      const result = (await entry.request(args)) as T;
      recordRpcSuccess(ep);
      return result;
    } catch (err) {
      if (isValidChainAnswerError(err)) throw err;
      if (!(err instanceof RpcRequestError)) recordRpcFailure(ep);
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("All RPC endpoints failed");
}

/**
 * Viem transport over the endpoint plan with per-request health ordering: every call re-sorts the
 * endpoints from the circuit-breaker tracker instead of fixing the order when the client is built,
 * so an existing client stops paying a dead primary's timeout on every request.
 */
export function evmFallbackTransport(
  endpoints: readonly RpcEndpoint[],
  timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
): Transport {
  if (endpoints.length === 0) throw new Error("No RPC endpoints configured");
  const transports = endpoints.map((endpoint) => ({
    endpoint,
    transport: http(endpoint.url, {
      timeout: timeoutMs,
      retryCount: 0,
      ...(endpoint.headers ? { fetchOptions: { headers: endpoint.headers } } : {}),
    }),
  }));
  return ({ chain }) => {
    const entries = transports.map((t) => ({
      endpoint: t.endpoint,
      request: (args: { method: string; params?: unknown }) =>
        t.transport({ chain, retryCount: 0, timeout: timeoutMs }).request(args),
    }));
    return createTransport({
      key: "evmRpcFallback",
      name: "EVM RPC Fallback",
      type: "evmRpcFallback",
      retryCount: 0,
      request: <T>(args: { method: string; params?: unknown }) => requestAcrossEvmEndpoints<T>(entries, args),
    });
  };
}

/**
 * Solana devnet endpoints in failover order: Alchemy 1 -> Alchemy 2 -> Alchemy 3 ->
 * public fallbacks (Blockscout is EVM-only). `primaryUrl` = SOLANA_DEVNET_RPC_URL.
 */
export function solanaRpcEndpoints(opts: { primaryUrl?: string; officialUrl?: string; officialUrls?: readonly string[]; alchemySlug?: string; networkMode?: NetworkMode; env?: Env } = {}): RpcEndpoint[] {
  const keys = rpcApiKeys(opts.env ?? process.env);
  const parsed = parseAlchemyRpcUrl(opts.primaryUrl);
  const mode = opts.networkMode;
  const fallbackList = mode ? publicFallbackRpcsFor("solana", mode) : PUBLIC_FALLBACK_RPCS_BY_CHAIN.solana;
  const slug = parsed?.slug ?? opts.alchemySlug ?? (mode ? alchemySlugFor("solana", mode) : ALCHEMY_SLUG_BY_CHAIN.solana);
  const primaryKey = parsed?.key ?? keys.alchemy1;
  const alchemy = (key: string, tier: "alchemy-2" | "alchemy-3"): RpcEndpoint => ({
    url: `https://${slug}.g.alchemy.com/v2/${key}`,
    tier,
  });
  const officialList = opts.officialUrls
    ? opts.officialUrls
    : opts.officialUrl
      ? [opts.officialUrl, ...fallbackList]
      : fallbackList;

  return dedupe([
    opts.primaryUrl
      ? { url: opts.primaryUrl, tier: parsed ? "alchemy-1" : "primary" }
      : primaryKey
        ? { url: `https://${slug}.g.alchemy.com/v2/${primaryKey}`, tier: "alchemy-1" }
        : undefined,
    keys.alchemy2 ? alchemy(keys.alchemy2, "alchemy-2") : undefined,
    keys.alchemy3 ? alchemy(keys.alchemy3, "alchemy-3") : undefined,
    ...officialList.map((url): RpcEndpoint => ({ url, tier: "official" })),
  ]);
}

/**
 * Shared JSON-RPC failover fetch with strict per-endpoint timeout (`4.5s` default) and brief
 * circuit-breaker deprioritization. Replays each call against the next endpoint on 429 / 5xx /
 * timeout / network error; 4xx and JSON-RPC error bodies come straight back.
 */
export function rpcFailoverFetch(
  endpoints: readonly RpcEndpoint[],
  timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
  baseFetch: typeof fetch = fetch,
): typeof fetch {
  return async (_input, init) => {
    const ordered = orderRpcEndpointsByHealth(endpoints);
    let lastError: unknown;
    for (const ep of ordered) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const headers = new Headers(init?.headers);
        if (ep.headers) {
          for (const [k, v] of Object.entries(ep.headers)) {
            if (!headers.has(k)) headers.set(k, v);
          }
        }
        const options: RequestInit = { ...(init ?? {}), headers };
        if (!options.signal) options.signal = controller.signal;
        const res = await baseFetch(ep.url, options);
        if (res.status === 429 || res.status >= 500) {
          recordRpcFailure(ep);
          lastError = new Error(`HTTP ${res.status} from RPC`);
          continue;
        }
        recordRpcSuccess(ep);
        return res;
      } catch (err) {
        recordRpcFailure(ep);
        lastError = err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError instanceof Error ? lastError : new Error("All RPC endpoints failed");
  };
}

/**
 * Custom `fetch` implementation for `@solana/web3.js` `Connection` that replays each JSON-RPC call
 * against the next endpoint on 429 / 5xx / timeout / network error.
 */
export function solanaRpcFailover(
  endpoints: readonly RpcEndpoint[],
  timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
  baseFetch: typeof fetch = fetch,
): typeof fetch {
  return rpcFailoverFetch(endpoints, timeoutMs, baseFetch);
}

/**
 * eth_getLogs over [fromBlock, toBlock] that survives per-provider range caps. Alchemy's free tier
 * refuses more than a 10-block span, which pushes big ranges down the tier list to the flaky public
 * RPC; when that one flakes the thrown error is its network failure, not the range error, so ANY
 * failure halves the range and retries each half. Leaves at <= 10 blocks fit every provider's cap
 * (Alchemy 1 answers them first, so degraded scans never reach the flaky tail). A throw at the
 * floor is real and propagates.
 */
const LOG_MIN_SPAN = 10n;

export async function getLogsChunked<T>(
  fetchLogs: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<T[]> {
  try {
    return await fetchLogs(fromBlock, toBlock);
  } catch (error) {
    if (toBlock - fromBlock + 1n <= LOG_MIN_SPAN) throw error;
    const mid = (fromBlock + toBlock) / 2n;
    // Traverse split halves sequentially so a range-cap error never fans out 64+ concurrent
    // eth_getLogs calls in 1ms and trips per-second 429 limits on Alchemy or public Base RPCs.
    const first = await getLogsChunked(fetchLogs, fromBlock, mid);
    const second = await getLogsChunked(fetchLogs, mid + 1n, toBlock);
    return [...first, ...second];
  }
}

const ALCHEMY_KEY_IN_URL_RE = /(\.g\.alchemy\.com\/v2\/)[A-Za-z0-9_-]+/gi;
const RPC_API_KEY_RE = /\b(?:alch_|proapi_)[A-Za-z0-9_-]{6,}\b/g;

/** Strips Alchemy `/v2/<key>` tails and bare `alch_`/`proapi_` keys, for log lines and error text. */
export function redactRpcSecrets(text: string): string {
  return text.replace(ALCHEMY_KEY_IN_URL_RE, "$1[redacted]").replace(RPC_API_KEY_RE, "[redacted-api-key]");
}
