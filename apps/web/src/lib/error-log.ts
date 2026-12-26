/**
 * Redacts sensitive path parameters (claim tokens, verification intent IDs, long opaque tokens)
 * and strips query/hash fragments before a route path is written to client-side error logs.
 */
export function sanitizeErrorPathname(rawPathname: string): string {
  const withoutQuery = rawPathname.split(/[?#]/, 1)[0] ?? "";
  if (!withoutQuery) return "/";
  return withoutQuery
    .replace(/^(\/(?:claim|c|verify)\/)[^/]+/i, "$1[redacted]")
    .replace(/\/[A-Za-z0-9_-]{24,}(?=\/|$)/g, "/[redacted]");
}
