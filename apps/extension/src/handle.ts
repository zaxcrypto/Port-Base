const X_HANDLE = /^[A-Za-z0-9_]{1,15}$/;

// First path segments on x.com that are app pages, not profiles.
const RESERVED = new Set([
  "account", "bookmarks", "communities", "compose", "explore", "grok", "hashtag", "home", "i", "intent",
  "jobs", "lists", "login", "logout", "messages", "notifications", "premium", "privacy", "search",
  "settings", "share", "signup", "topics", "tos",
]);

/** The hosts the launcher runs on; twitter.com links still redirect to x.com. */
const X_HOSTS = new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.x.com", "mobile.twitter.com"]);

/**
 * The handle a page is about, on x.com/{handle} profiles and x.com/{handle}/status/{id} posts, which
 * is the post's author; otherwise null. Only a hint: the backend resolves the real account from X.
 */
export function handleFromPath(pathname: string): string | null {
  const first = pathname.split("/")[1] ?? "";
  if (!X_HANDLE.test(first) || RESERVED.has(first.toLowerCase())) return null;
  return first;
}

/** The same, from a full tab URL, for the toolbar button. Pages that aren't on X give null. */
export function handleFromUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !X_HOSTS.has(parsed.hostname)) return null;
  return handleFromPath(parsed.pathname);
}

export function isHandle(value: unknown): value is string {
  return typeof value === "string" && X_HANDLE.test(value);
}

/** A Farcaster username (an fname): the website's own rule, in apps/web/src/lib/platforms.ts. */
const FARCASTER_USERNAME = /^[a-z0-9][a-z0-9-]{0,15}$/;

// First path segments on farcaster.xyz that are app pages, not profiles. Most app pages are under /~/.
const FARCASTER_RESERVED = new Set([
  "about", "developers", "download", "explore", "frames", "login", "miniapps", "notifications", "privacy", "search",
  "settings", "signup", "terms",
]);

/**
 * The username a farcaster.xyz page is about, on farcaster.xyz/{username} profiles and the casts under
 * them; otherwise null. Only a hint, like X's: the website reads the real FID from Farcaster's registry.
 */
export function farcasterUsernameFromPath(pathname: string): string | null {
  const first = (pathname.split("/")[1] ?? "").toLowerCase();
  if (!FARCASTER_USERNAME.test(first) || FARCASTER_RESERVED.has(first)) return null;
  return first;
}

export function isFarcasterUsername(value: unknown): value is string {
  return typeof value === "string" && FARCASTER_USERNAME.test(value);
}

/** A GitHub username: the website's own rule, in apps/web/src/lib/platforms.ts. */
const GITHUB_USERNAME = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

// First path segments on github.com that are GitHub's own pages, not people.
const GITHUB_RESERVED = new Set([
  "about", "account", "apps", "codespaces", "collections", "contact", "copilot", "customer-stories", "dashboard", "enterprise",
  "enterprises", "events", "explore", "features", "issues", "join", "login", "logout", "marketplace", "new", "notifications",
  "organizations", "orgs", "pricing", "pulls", "readme", "search", "security", "settings", "signup", "site", "solutions",
  "sponsors", "stars", "team", "topics", "trending", "watching",
]);

/**
 * The username a github.com page is about, on github.com/{username} profiles and the repositories under
 * them (their owner); otherwise null. Only a hint: the website reads the account's ID from GitHub.
 */
export function githubUsernameFromPath(pathname: string): string | null {
  const first = pathname.split("/")[1] ?? "";
  if (!GITHUB_USERNAME.test(first) || GITHUB_RESERVED.has(first.toLowerCase())) return null;
  return first;
}

export function isGitHubUsername(value: unknown): value is string {
  return typeof value === "string" && GITHUB_USERNAME.test(value);
}

/**
 * A Discord user ID: the website's own rule, in apps/web/src/lib/platforms.ts. Discord can't look anyone
 * up by username, so a payment goes to the numeric ID alone, which the extension reads from the profile's
 * avatar or banner CDN URL, never from the text of the page.
 */
const DISCORD_USER_ID = /^[1-9][0-9]{16,18}$/;

export function isDiscordUserId(value: unknown): value is string {
  return typeof value === "string" && DISCORD_USER_ID.test(value);
}

/**
 * An email address: the website's own rule for Google recipients, in apps/web/src/lib/platforms.ts.
 * Payments by email settle into the recipient's verified Google account, never the typed string.
 */
const GOOGLE_EMAIL = /^[A-Za-z0-9](?:[A-Za-z0-9._+-]{0,62}[A-Za-z0-9])?@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function isGoogleEmail(value: unknown): value is string {
  return typeof value === "string" && GOOGLE_EMAIL.test(value);
}
