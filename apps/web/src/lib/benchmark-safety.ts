/**
 * Safety guards for the local #111 benchmark harness.
 * Fails closed against production hosts, non-loopback database URLs, and outbound redirects.
 * Makes zero network calls.
 */

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const BLOCKED_HOST_PATTERNS = [
  /(^|\.)fazer\.pro$/i,
  /(^|\.)vercel\.app$/i,
  /(^|\.)supabase\.(co|com|in)$/i,
  /(^|\.)coinbase\.com$/i,
  /(^|\.)circle\.com$/i,
  /(^|\.)li\.quest$/i,
  /(^|\.)0x\.org$/i,
  /(^|\.)upstash\.io$/i,
  /(^|\.)alchemy\.com$/i,
  /(^|\.)infura\.io$/i,
  /(^|\.)quicknode\.com$/i,
];

export interface BenchmarkTargetConfig {
  baseUrl: string;
  databaseUrl?: string;
  allowEnvFile?: boolean;
}

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.trim().toLowerCase());
}

export function isBlockedProductionHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return BLOCKED_HOST_PATTERNS.some((pattern) => pattern.test(clean));
}

export function assertSafeBenchmarkUrl(rawUrl: string, label = "target URL"): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Refusing invalid ${label}: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Refusing unsupported protocol in ${label}: ${parsed.protocol}`);
  }
  if (isBlockedProductionHost(parsed.hostname)) {
    throw new Error(`Refusing production host in ${label}: ${parsed.hostname}`);
  }
  if (!isLoopbackHostname(parsed.hostname)) {
    throw new Error(`Refusing non-loopback host in ${label}: ${parsed.hostname}`);
  }
  return parsed;
}

export function assertSafeBenchmarkDatabaseUrl(rawDbUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawDbUrl);
  } catch {
    throw new Error("Refusing invalid benchmark database URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`Refusing unsupported database protocol: ${parsed.protocol}`);
  }
  if (isBlockedProductionHost(parsed.hostname)) {
    throw new Error(`Refusing production database host: ${parsed.hostname}`);
  }
  if (!isLoopbackHostname(parsed.hostname)) {
    throw new Error(`Refusing non-loopback database host: ${parsed.hostname}`);
  }
  return parsed;
}

export function assertSafeBenchmarkConfig(config: BenchmarkTargetConfig): void {
  if (config.allowEnvFile) {
    throw new Error("Refusing to load production .env.local in benchmark harness");
  }
  assertSafeBenchmarkUrl(config.baseUrl, "benchmark baseUrl");
  if (config.databaseUrl) {
    assertSafeBenchmarkDatabaseUrl(config.databaseUrl);
  }
}

export function createLoopbackOnlyFetch(inner: typeof fetch): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit) => {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    assertSafeBenchmarkUrl(raw, "outbound fetch");
    return inner(input, { ...init, redirect: "manual" });
  };
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[index]!.toFixed(3));
}
