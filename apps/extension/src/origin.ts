export const PRODUCTION_WEB_ORIGIN = "https://fazer.pro" as const;
export const DEV_ORIGIN_OVERRIDE_KEY = "fazerDevOriginOverride" as const;

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\]|::1|0\.0\.0\.0)$/i;

/**
 * Resolves the effective Fazer web origin. Production builds (`isProduction === true`) lock
 * strictly to `https://fazer.pro` and ignore any stored developer override.
 */
export function resolveRuntimeOrigin(
  defaultOrigin: string,
  overrideValue: unknown,
  isProduction = false,
): string {
  if (isProduction) return PRODUCTION_WEB_ORIGIN;
  const fallback = defaultOrigin.trim().replace(/\/+$/, "");
  if (typeof overrideValue !== "string") return fallback;
  const trimmed = overrideValue.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

/** True when a URL or origin points at a local loopback/development host. */
export function isLocalOrigin(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return LOCAL_HOST_RE.test(parsed.hostname);
  } catch {
    return /(^|\/\/)(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\b/i.test(trimmed);
  }
}

/**
 * Enforces that production extension builds run exclusively against https://fazer.pro and
 * never against localhost or 127.0.0.1.
 */
export function assertRuntimeWebOrigin(webOrigin: string, isProduction: boolean): string {
  const normalized = webOrigin.trim().replace(/\/+$/, "");
  if (isProduction && (normalized !== PRODUCTION_WEB_ORIGIN || isLocalOrigin(normalized))) {
    throw new Error(`Production extension build must lock to ${PRODUCTION_WEB_ORIGIN}, got ${webOrigin}`);
  }
  return normalized;
}

const ORIGIN_KEYS_TO_PURGE = ["webOrigin", "WEB_ORIGIN", "fazerWebOrigin", "fazer:web_origin", "origin"];

function containsLocalOrigin(value: unknown): boolean {
  if (typeof value === "string") return isLocalOrigin(value);
  if (Array.isArray(value)) return value.some((item) => containsLocalOrigin(item));
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some((v) => containsLocalOrigin(v));
  }
  return false;
}

export interface OriginPurgeStorage {
  get(keys?: null): Promise<Record<string, unknown>>;
  remove(keys: string | string[]): Promise<void>;
}

/**
 * Purges any persisted localhost / 127.0.0.1 origin entries from extension storage on startup
 * when running a non-local (e.g. https://fazer.pro) build.
 */
export async function purgeLocalOriginsFromStorage(
  storage: OriginPurgeStorage,
  webOrigin: string,
): Promise<string[]> {
  if (isLocalOrigin(webOrigin)) return [];
  const all = await storage.get(null).catch(() => ({} as Record<string, unknown>));
  const keysToRemove: string[] = [];
  for (const [key, value] of Object.entries(all)) {
    if (key === DEV_ORIGIN_OVERRIDE_KEY) continue;
    if (ORIGIN_KEYS_TO_PURGE.includes(key) || /origin/i.test(key)) {
      if (containsLocalOrigin(value)) keysToRemove.push(key);
    } else if (typeof value === "string" && isLocalOrigin(value)) {
      keysToRemove.push(key);
    }
  }
  if (keysToRemove.length > 0) {
    await storage.remove(keysToRemove).catch(() => {});
  }
  return keysToRemove;
}
