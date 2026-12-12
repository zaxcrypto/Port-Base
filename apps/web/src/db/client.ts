import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "./schema";
import { log } from "@/lib/log";
import { retryTransient } from "@/lib/upstream";

/**
 * Server-only database access. The pool is created on first use, so `next build` runs without a
 * database, and a missing DATABASE_URL fails the request instead of falling back to anything.
 */

export function databaseUrl(env: Record<string, string | undefined> = process.env): string {
  const url = env.DATABASE_URL;
  if (!url || !/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL must be set to a postgres:// URL");
  return url;
}

/** Dedicated session-mode/direct Postgres URL for LISTEN; normal queries may use transaction pooling. */
export function databaseListenUrl(env: Record<string, string | undefined> = process.env): string {
  const url = env.DATABASE_LISTEN_URL ?? env.DATABASE_URL;
  if (!url || !/^postgres(ql)?:\/\//.test(url)) {
    throw new Error("DATABASE_LISTEN_URL must be set to a postgres:// URL");
  }
  return url;
}

/**
 * A pool that survives Postgres closing idle connections (restart, failover, admin kill). Without an
 * error listener, node-postgres re-emits that as an unhandled error and the whole server process exits.
 * The pool discards the dead connection and opens a new one on the next query.
 */
/**
 * Errors that can only happen while a pooled connection is still being established, before a single
 * byte of the query left the box - retrying them can never double-apply anything. Supavisor queues
 * clients when its backend pool is momentarily saturated, and a queue wait past the connection
 * timeout surfaced as bursted user-facing 500s (Better Auth session reads on every page) even though
 * a connect one hundred milliseconds later would have succeeded.
 */
const CONNECT_TIME_FAILURE_RE = /timeout exceeded when trying to connect|connection terminated due to connection timeout/i;

export function isConnectTimeFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (CONNECT_TIME_FAILURE_RE.test(message)) return true;
  const cause = (error as { cause?: unknown } | null | undefined)?.cause;
  return cause instanceof Error && CONNECT_TIME_FAILURE_RE.test(cause.message);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createPool(connectionString: string, max = 10): Pool {
  const pool = new Pool({
    connectionString,
    max,
    // Recycle idle connections quickly (Supavisor transaction mode reclaims them anyway) and fail
    // fast when the pooler refuses us, a hanging connect stalls every request that touches the DB.
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  pool.on("error", (error) => {
    log.warn("Postgres closed an idle connection", { error: error.message });
  });

  // One silent retry for connection-establishment failures, transparent to every pool.query caller
  // (Drizzle, Better Auth, migrations): the first attempt provably never reached the backend, so a
  // second attempt is always safe and almost always lands on a healthy or freshly-opened connection.
  const originalQuery = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
  pool.query = function resilientQuery(this: Pool, ...args: unknown[]) {
    const promise = originalQuery(...args);
    if (typeof args[args.length - 1] === "function") return promise; // callback style: never used here
    return promise.catch(async (error: unknown) => {
      if (!isConnectTimeFailure(error)) throw error;
      await sleep(150);
      return originalQuery(...args);
    }) as never;
  } as Pool["query"];
  return pool;
}

export type Database = NodePgDatabase<typeof schema>;

// Cache on globalThis so `next dev` HMR re-evaluation reuses ONE pool, a module-level `let` leaks a
// fresh pool (and its connections against the Supabase pooler) on every reload until it refuses.
const globalForDb = globalThis as unknown as {
  __fazerDb?: { db: Database; pool: Pool };
  __fazerDbWarmedAt?: number;
};

export function isSupabaseSessionPoolerUrl(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const port = parsed.port || "5432";
    return parsed.hostname.endsWith(".pooler.supabase.com") && port === "5432";
  } catch {
    return false;
  }
}

export function resolvePoolMax(connectionString: string, envPoolMax: string | undefined = process.env.DATABASE_POOL_MAX): number {
  if (envPoolMax !== undefined && envPoolMax !== "") {
    const parsed = Number(envPoolMax);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  return isSupabaseSessionPoolerUrl(connectionString) ? 2 : 4;
}

export function db(): Database {
  if (!globalForDb.__fazerDb) {
    // Each serverless instance opens its own pool against the Supabase transaction pooler; keep the
    // default small (overridable via DATABASE_POOL_MAX) so many concurrent instances can't exhaust
    // the pooler's connection budget, that exhaustion surfaced as wrapped "Failed query" errors.
    const url = databaseUrl();
    const max = resolvePoolMax(url);
    if (isSupabaseSessionPoolerUrl(url)) {
      log.warn("DATABASE_URL points to Supabase Session Mode pooler (port 5432); use Transaction Mode (port 6543) for DATABASE_URL and set DATABASE_LISTEN_URL for LISTEN", {
        poolMax: max,
      });
    }
    const pool = createPool(url, max);
    globalForDb.__fazerDb = { db: drizzle(pool, { schema }), pool };
  }
  return globalForDb.__fazerDb.db;
}

/**
 * The first query on a cold serverless instance can die mid-handler while the pooler finishes
 * waking, guarded() runs this before the handler so that throw happens here, where a retry is
 * free, instead of halfway through a bridge/send transaction. Throttled: one `select 1` per 30s
 * per instance. Best-effort, a failed warm lets the real query report the error as usual.
 */
export async function ensureDbWarm(run?: () => Promise<unknown>): Promise<boolean> {
  if (Date.now() - (globalForDb.__fazerDbWarmedAt ?? 0) < 30_000) return false;
  try {
    await retryTransient(run ?? (() => db().execute(sql`select 1`)), { attempts: 3, delayMs: 400 });
    globalForDb.__fazerDbWarmedAt = Date.now();
    return true;
  } catch {
    return false;
  }
}
