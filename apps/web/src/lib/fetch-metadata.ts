/**
 * Which API requests come from another site, by what the browser says about them (Fetch Metadata). The
 * session cookie is SameSite=None, so that it reaches the wallet the extension draws on X (auth.ts), and
 * that means the browser attaches it to requests other sites start, too. So the API refuses every request
 * another site starts, except a plain navigation to it, like the redirect back from Google or X sign-in.
 *
 * A browser too old for Fetch Metadata still sends Origin on anything but a GET, and that has to be this
 * site. A request with neither header doesn't come from a browser (Circle's webhooks, the cron job), so it
 * carries nobody's cookies and passes.
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** `host` is this site's own host, as the request reached it (`dots.example` or `localhost:3000`). */
export function isCrossSiteRequest(method: string, headers: Headers, host: string): boolean {
  const site = headers.get("sec-fetch-site");
  if (site !== null) {
    // "none" is the person themselves, from the address bar or a bookmark.
    if (site === "same-origin" || site === "none") return false;
    // Another site, or another subdomain of this one: only a plain navigation, never a fetch, a form post or an embed.
    const dest = headers.get("sec-fetch-dest");
    const navigation = headers.get("sec-fetch-mode") === "navigate" && (method === "GET" || method === "HEAD");
    return !navigation || dest === "object" || dest === "embed";
  }
  if (SAFE_METHODS.has(method)) return false;
  const origin = headers.get("origin");
  if (origin === null) return false;
  try {
    return new URL(origin).host !== host;
  } catch {
    // "null", from a sandboxed frame or a local file.
    return true;
  }
}
