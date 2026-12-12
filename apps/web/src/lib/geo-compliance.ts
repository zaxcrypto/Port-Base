/**
 * RWA geo-compliance for tokenized-stock trading. Coinbase's B20 equities are not offered to
 * persons in the United States or sanctioned jurisdictions, so swap entry points refuse requests
 * carrying a restricted edge-injected country header. Local development has no such header and is
 * never blocked; enforcement only ever happens on edge-injected headers (Vercel/Cloudflare), which
 * clients cannot forge on those platforms.
 */
const RESTRICTED_COUNTRIES = new Set(["US", "CU", "IR", "KP", "SY", "RU", "BY"]);

export function checkRwaGeoCompliance(request: Request): Response | null {
  const country = (
    request.headers.get("x-vercel-ip-country") ??
    request.headers.get("cf-ipcountry") ??
    ""
  ).trim().toUpperCase();
  if (!country) return null;
  if (!RESTRICTED_COUNTRIES.has(country)) return null;
  return Response.json(
    { error: { code: "GEO_RESTRICTED", message: "Tokenized stock trading is not available in your jurisdiction." } },
    { status: 451 },
  );
}
