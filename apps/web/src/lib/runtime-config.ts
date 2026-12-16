import { eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { appRuntimeConfig, type MainnetAccessMode } from "@/db/schema";
import { log } from "./log";
import { defaultNetworkMode, type NetworkMode } from "./network-mode";

export type { MainnetAccessMode };

export type RuntimeConfig = {
  /** The mode new users land in until they explicitly choose one. Null falls back to the env default. */
  defaultNetworkMode: NetworkMode | null;
  /** "private" keeps mainnet behind the invite-code gate, "public" opens it. Null falls back to PRIVATE_BETA_ENABLED. */
  mainnetAccessMode: MainnetAccessMode | null;
  updatedAt: Date | null;
};

const EMPTY_CONFIG: RuntimeConfig = { defaultNetworkMode: null, mainnetAccessMode: null, updatedAt: null };

/**
 * One row read worldwide, so a short per-instance cache keeps hot paths (/api/me, settings reads)
 * from paying a query for it every time. Writes invalidate the writer's cache synchronously; other
 * instances converge within the TTL. A read failure degrades to the env fallback (uncached), which
 * is exactly the pre-runtime-config behavior - never worse than before this table existed.
 */
const RUNTIME_CONFIG_TTL_MS = 15_000;
let cachedConfig: { config: RuntimeConfig; until: number } | null = null;

/** Drops the per-instance cache so the next read hits the database. Called after every admin write. */
export function invalidateRuntimeConfigCache(): void {
  cachedConfig = null;
}

/** Test hook: same as invalidate, named for symmetry with the other test resets. */
export function resetRuntimeConfigCacheForTests(): void {
  cachedConfig = null;
}

export async function getRuntimeConfig(database: Database): Promise<RuntimeConfig> {
  if (cachedConfig && cachedConfig.until > Date.now()) return cachedConfig.config;
  let row: typeof appRuntimeConfig.$inferSelect | undefined;
  try {
    [row] = await database.select().from(appRuntimeConfig).where(eq(appRuntimeConfig.id, "default")).limit(1);
  } catch (error) {
    log.warn("runtime config read failed; falling back to env resolution", {
      error: error instanceof Error ? error.message : String(error),
    });
    return EMPTY_CONFIG;
  }
  const config: RuntimeConfig = row
    ? { defaultNetworkMode: row.defaultNetworkMode, mainnetAccessMode: row.mainnetAccessMode, updatedAt: row.updatedAt }
    : EMPTY_CONFIG;
  cachedConfig = { config, until: Date.now() + RUNTIME_CONFIG_TTL_MS };
  return config;
}

/**
 * The default network mode for users who never explicitly chose one: the admin-set runtime value
 * when present, otherwise the build-time env default (testnet unless exact "mainnet" is configured).
 */
export async function resolveRuntimeDefaultNetworkMode(database: Database): Promise<NetworkMode> {
  const config = await getRuntimeConfig(database);
  return config.defaultNetworkMode ?? defaultNetworkMode();
}

/** Writes the runtime toggles in one upsert; null clears a value back to its env fallback. */
export async function writeRuntimeConfig(
  database: Database,
  patch: { defaultNetworkMode?: NetworkMode | null; mainnetAccessMode?: MainnetAccessMode | null },
): Promise<RuntimeConfig> {
  const set: Record<string, unknown> = {};
  if (patch.defaultNetworkMode !== undefined) set.defaultNetworkMode = patch.defaultNetworkMode;
  if (patch.mainnetAccessMode !== undefined) set.mainnetAccessMode = patch.mainnetAccessMode;
  if (Object.keys(set).length === 0) return getRuntimeConfig(database);
  await database
    .insert(appRuntimeConfig)
    .values({ id: "default", ...set })
    .onConflictDoUpdate({ target: appRuntimeConfig.id, set });
  invalidateRuntimeConfigCache();
  return getRuntimeConfig(database);
}
