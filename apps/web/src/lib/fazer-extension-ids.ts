/**
 * The Chrome extension IDs Fazer trusts as itself, shared by the server edge (proxy.ts) and the
 * client frame trust decisions (on-another-site.ts, extension-bridge.ts). `FAZER_EXTENSION_IDS`
 * carries the production Web Store ID (and any further signed builds); `FAZER_EXTENSION_IDS_DEV`
 * carries local unpacked-dev IDs and is ignored entirely in production. `ALLOWED_EXTENSION_IDS`
 * is the deprecated name the server edge used first - still honored as a fallback so existing
 * dev environments keep working, but new configuration should never use it.
 *
 * Fail closed everywhere: an unset/empty list trusts no extension at all. Framing then degrades
 * to the fully-protected "on another site" posture rather than opening trust to every extension
 * in the user's browser. Values reach client bundles inlined at build time through the `env`
 * block in next.config.ts, so they are exactly as public as the extension ID itself.
 */

const EXT_ID = /^[a-p]{32}$/;
const CHROME_EXTENSION_SCHEME = "chrome-extension://";

export interface ExtensionIdEnv {
  FAZER_EXTENSION_IDS?: string | undefined;
  FAZER_EXTENSION_IDS_DEV?: string | undefined;
  ALLOWED_EXTENSION_IDS?: string | undefined;
  NODE_ENV?: string | undefined;
}

interface ParsedEntries {
  ids: string[];
  wildcard: boolean;
  invalid: string[];
}

function parseEntries(raw: string | undefined): ParsedEntries {
  const ids: string[] = [];
  const invalid: string[] = [];
  let wildcard = false;
  for (const entry of (raw ?? "").split(",").map((part) => part.trim()).filter(Boolean)) {
    if (entry === "*") wildcard = true;
    else if (EXT_ID.test(entry)) ids.push(entry);
    else invalid.push(entry);
  }
  return { ids, wildcard, invalid };
}

/**
 * The resolved, deduplicated allowlist. Development conveniences (the dev-ID list and the `*`
 * wildcard) apply only outside production: a production deployment can never be tricked into
 * trusting a local unpacked build or every extension wholesale by env leakage.
 */
export function resolvePinnedExtensionIds(env: ExtensionIdEnv): { ids: string[]; wildcard: boolean; invalid: string[] } {
  const production = env.NODE_ENV === "production";
  const primary = parseEntries(env.FAZER_EXTENSION_IDS);
  const legacy = primary.ids.length === 0 && !primary.wildcard ? parseEntries(env.ALLOWED_EXTENSION_IDS) : { ids: [], wildcard: false, invalid: [] };
  const dev = production ? { ids: [], wildcard: false, invalid: [] } : parseEntries(env.FAZER_EXTENSION_IDS_DEV);

  const ids = [...new Set([...primary.ids, ...legacy.ids, ...dev.ids])];
  const wildcard = !production && (primary.wildcard || legacy.wildcard || dev.wildcard);
  return { ids, wildcard, invalid: [...primary.invalid, ...legacy.invalid, ...dev.invalid] };
}

/**
 * The allowlist for this runtime. Deliberately uncached: resolution is a string split over a few
 * hundred bytes, and reading env fresh keeps tests and any future runtime reconfiguration exact.
 */
export function pinnedExtensionIds(): { ids: readonly string[]; wildcard: boolean } {
  const resolved = resolvePinnedExtensionIds({
    FAZER_EXTENSION_IDS: process.env.FAZER_EXTENSION_IDS,
    FAZER_EXTENSION_IDS_DEV: process.env.FAZER_EXTENSION_IDS_DEV,
    ALLOWED_EXTENSION_IDS: process.env.ALLOWED_EXTENSION_IDS,
    NODE_ENV: process.env.NODE_ENV,
  });
  return { ids: resolved.ids, wildcard: resolved.wildcard };
}

/**
 * Whether `origin` is exactly one of the pinned extension origins (`chrome-extension://<id>`,
 * no path - origins never carry one). Any other chrome-extension origin is just another site:
 * the browser ships extensions by the dozen, and only Fazer's own signed build may ever sit in
 * a position of trust near money.
 */
export function isPinnedExtensionOrigin(origin: string | null | undefined): origin is string {
  if (!origin || !origin.startsWith(CHROME_EXTENSION_SCHEME)) return false;
  const { ids, wildcard } = pinnedExtensionIds();
  if (wildcard) return true;
  // Exact-match: an origin never carries a path or trailing slash, so anything beyond the bare
  // 32-character ID is not an origin a browser produced and can never be trusted.
  const id = origin.slice(CHROME_EXTENSION_SCHEME.length);
  return EXT_ID.test(id) && ids.includes(id);
}

/** Whether any extension at all is trusted in this runtime - false means maximal protection everywhere. */
export function hasPinnedExtensionIds(): boolean {
  const { ids, wildcard } = pinnedExtensionIds();
  return wildcard || ids.length > 0;
}
