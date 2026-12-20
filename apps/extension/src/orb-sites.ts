/**
 * Orb website scoping: the floating orb ships on a fixed set of built-in sites, and anything
 * beyond that is per-user opt-in - typed custom domains, or an explicit all-websites switch.
 * Custom sites run as a single dynamic content script so granting a new domain never needs a
 * browser restart, and every extra origin rides optional_host_permissions so the store install
 * keeps its narrow default footprint.
 */

export const DEFAULT_ORB_MATCHES = [
  "https://x.com/*",
  "https://twitter.com/*",
  "https://www.youtube.com/*",
  "https://youtube.com/*",
  "https://www.twitch.tv/*",
  "https://twitch.tv/*",
  "https://kick.com/*",
  "https://discord.com/*",
  "https://github.com/*",
  "https://farcaster.xyz/*",
  "https://warpcast.com/*",
  "https://mail.google.com/*",
] as const;

/** The all-websites opt-in: the same broad origins the orb used to request by default. */
export const ALL_SITES_ORIGINS = ["http://*/*", "https://*/*"] as const;

/** Where the website picks live, in local storage. */
export const ORB_SITES_KEY = "orbSites";

/** The registered dynamic content script covering every opted-in site at once. */
export const ORB_DYNAMIC_SCRIPT_ID = "fazer-orb-custom-sites";

/** From the options page to the worker: orb site prefs changed - re-sync dynamic scripts. */
export const ORB_SITES_SYNC_MESSAGE = "fazer/orb-sites/sync";

/** From any extension surface to the worker: open the Orb Websites settings page. */
export const ORB_OPEN_OPTIONS_MESSAGE = "fazer/orb-sites/open-options";

/** Maximum number of custom domains allowed in the Orb Websites list. */
export const MAX_CUSTOM_ORB_DOMAINS = 50;

/** Framed Settings <-> panel.html bridge messages for managing Orb Websites in-app. */
export const ORB_SITES_GET_MESSAGE = "fazer/orb-sites/get";
export const ORB_SITES_STATE_MESSAGE = "fazer/orb-sites/state";
export const ORB_SITES_ADD_MESSAGE = "fazer/orb-sites/add";
export const ORB_SITES_REMOVE_MESSAGE = "fazer/orb-sites/remove";
export const ORB_SITES_SET_ALL_MESSAGE = "fazer/orb-sites/set-all";

export interface OrbSitesPrefs {
  customDomains: string[];
  allSites: boolean;
}

export function asOrbSitesPrefs(raw: unknown): OrbSitesPrefs {
  const prefs: OrbSitesPrefs = { customDomains: [], allSites: false };
  if (typeof raw !== "object" || raw === null) return prefs;
  const { customDomains, allSites } = raw as Record<string, unknown>;
  if (Array.isArray(customDomains)) {
    for (const entry of customDomains) {
      if (prefs.customDomains.length >= MAX_CUSTOM_ORB_DOMAINS) break;
      const domain = typeof entry === "string" ? normalizeCustomDomain(entry) : null;
      if (domain && !prefs.customDomains.includes(domain)) prefs.customDomains.push(domain);
    }
  }
  if (allSites === true) prefs.allSites = true;
  return prefs;
}

const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * Normalizes a typed custom site down to its canonical bare domain. Accepts a bare domain or a
 * full URL; strips scheme, path, query, port and a leading "www.". Returns null for anything
 * that is not a valid public hostname, for local/dev hosts, for IP literals or wildcards, and
 * for Fazer's own origins where the orb must never mount anyway.
 */
export function normalizeCustomDomain(input: string): string | null {
  let text = input.trim().toLowerCase();
  if (!text || text.length > 253) return null;
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  text = text.split(/[/?#]/, 1)[0];
  if (!text) return null;
  // Strip an optional userinfo and port so "https://www.tradingview.com:8443/chart" still parses.
  if (text.includes("@")) text = text.slice(text.lastIndexOf("@") + 1);
  if (text.startsWith("[") || IPV4_RE.test(text)) return null;
  const colon = text.indexOf(":");
  if (colon !== -1) {
    const port = text.slice(colon + 1);
    if (!/^\d{1,5}$/.test(port)) return null;
    text = text.slice(0, colon);
  }
  if (text.startsWith("www.")) text = text.slice(4);
  if (text === "localhost" || text.endsWith(".localhost")) return null;
  if (text === "fazer.pro" || text.endsWith(".fazer.pro")) return null;
  if (!HOSTNAME_RE.test(text)) return null;
  return text;
}

/** The host patterns covering a custom domain and all of its subdomains. */
export function domainToMatchPatterns(domain: string): string[] {
  return [`https://${domain}/*`, `https://*.${domain}/*`];
}

/** Every match the dynamic content script needs for the stored prefs, deduplicated. */
export function computeDynamicOrbMatches(prefs: OrbSitesPrefs): string[] {
  if (prefs.allSites) return [...ALL_SITES_ORIGINS];
  const matches: string[] = [];
  for (const domain of prefs.customDomains) {
    for (const match of domainToMatchPatterns(domain)) {
      if (!matches.includes(match)) matches.push(match);
    }
  }
  return matches;
}

/** The chrome.scripting surface, typed loosely so tests can stand it up with a stub. */
export interface OrbScriptingApi {
  unregisterContentScripts?: (filter: { ids: string[] }) => Promise<void>;
  registerContentScripts?: (
    scripts: {
      id: string;
      js: string[];
      matches: string[];
      excludeMatches?: string[];
      runAt?: "document_start" | "document_end" | "document_idle";
      allFrames?: boolean;
      persistAcrossSessions?: boolean;
    }[],
  ) => Promise<void>;
}

/**
 * Re-registers the dynamic content script for the current prefs: unregisters the shared id first
 * (absent is fine), then registers one script covering every opted-in site. Built-in sites, the
 * Fazer site and the configured web origin are always excluded - the static manifest scripts
 * already cover those, so a custom domain that overlaps them can never double-mount the orb.
 */
export async function syncDynamicOrbScripts(
  prefs: OrbSitesPrefs,
  scriptingApi: OrbScriptingApi | undefined,
  webOrigin: string,
): Promise<void> {
  if (!scriptingApi?.unregisterContentScripts || !scriptingApi.registerContentScripts) return;
  await scriptingApi.unregisterContentScripts({ ids: [ORB_DYNAMIC_SCRIPT_ID] }).catch(() => {});
  const matches = computeDynamicOrbMatches(prefs);
  if (matches.length === 0) return;
  const excludeMatches = [...DEFAULT_ORB_MATCHES, "https://fazer.pro/*", "https://*.fazer.pro/*"];
  // Match patterns reject ports, so a dev origin like http://localhost:3000 would fail the whole
  // registration; only the port-free production origin can be excluded this way.
  try {
    const parsed = new URL(webOrigin);
    if (!parsed.port) excludeMatches.push(`${parsed.origin}/*`);
  } catch {
    // Invalid build-time origin; the fazer.pro exclusions above still apply.
  }
  await scriptingApi.registerContentScripts([
    {
      id: ORB_DYNAMIC_SCRIPT_ID,
      js: ["content.js"],
      matches,
      excludeMatches,
      runAt: "document_idle",
      allFrames: false,
      persistAcrossSessions: true,
    },
  ]);
}
