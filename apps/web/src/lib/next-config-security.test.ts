import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

/**
 * F-05 / F-07 regression suite: baseline CSP directives must ship on every route group, and
 * the image optimizer must stay pinned to the social-avatar path prefixes only.
 */

type HeaderEntry = { source: string; headers: Array<{ key: string; value: string }> };

async function headerGroups(): Promise<HeaderEntry[]> {
  const headers = nextConfig.headers;
  expect(headers).toBeTypeOf("function");
  return (await headers!()) as HeaderEntry[];
}

function cspValues(groups: HeaderEntry[]): string[] {
  return groups.flatMap((group) =>
    group.headers.filter((h) => h.key === "Content-Security-Policy").map((h) => h.value),
  );
}

describe("next.config security headers (F-05)", () => {
  it("applies baseline CSP directives to every CSP-bearing route group", async () => {
    const csps = cspValues(await headerGroups());
    expect(csps.length).toBeGreaterThanOrEqual(3);
    for (const csp of csps) {
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'self'");
      expect(csp).toContain("form-action 'self'");
      expect(csp).toContain("script-src 'self' 'unsafe-inline' https://telegram.org");
    }
  });

  it("keeps the existing frame-ancestors policy intact on every group", async () => {
    const csps = cspValues(await headerGroups());
    const embed = csps.find((value) => value.includes("chrome-extension: https:"));
    const site = csps.find((value) => value.includes("https://web.telegram.org"));
    expect(embed).toContain("frame-ancestors 'self' chrome-extension: https:");
    expect(site).toContain(
      "frame-ancestors 'self' chrome-extension: https://web.telegram.org https://*.telegram.org",
    );
  });
});

describe("next.config image remotePatterns (F-07)", () => {
  const patterns = nextConfig.images?.remotePatterns ?? [];

  it("drops unused hosts and keeps only the social-avatar set", () => {
    const hosts = patterns.map((p) => (typeof p === "object" ? p.hostname : ""));
    expect(hosts).not.toContain("images.unsplash.com");
    expect(hosts).not.toContain("imagedelivery.net");
    expect(new Set(hosts)).toEqual(
      new Set([
        "pbs.twimg.com",
        "avatars.githubusercontent.com",
        "cdn.discordapp.com",
        "lh3.googleusercontent.com",
      ]),
    );
  });

  it("restricts every host to the path prefix that serves avatars", () => {
    for (const pattern of patterns) {
      if (typeof pattern !== "object") throw new Error("remotePattern must be an object");
      expect(pattern.pathname, pattern.hostname).toMatch(/^\//);
    }
    const byHost = (host: string) =>
      patterns.filter((p) => typeof p === "object" && p.hostname === host).map((p) => (p as { pathname?: string }).pathname);
    expect(byHost("pbs.twimg.com")).toEqual(["/profile_images/**"]);
    expect(byHost("avatars.githubusercontent.com")).toEqual(["/u/**"]);
    expect(byHost("cdn.discordapp.com")).toEqual(["/avatars/**", "/embed/avatars/**"]);
    expect(byHost("lh3.googleusercontent.com")).toEqual(["/a/**", "/a-/**"]);
  });
});
