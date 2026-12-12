import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The OAuth entry points rate-limit by IP before anything else, which needs a database these
// tests never otherwise touch: the unavailable-platform redirects are orthogonal to throttling,
// so the limiter is pinned open exactly as the route tests for pin and notifications do.
vi.mock("@/lib/rate-limit", () => ({
  limitRequest: vi.fn(async () => null),
  clientIp: () => "unknown",
}));

import { callback, startClaim, startLink } from "./oauth-routes";

// A site without Discord's app settings, like one deployed before they were added.
describe("signing in on a platform this server isn't set up for", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://dots.example");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "google");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    vi.stubEnv("DOTS_API_MOCKS", "");
    vi.stubEnv("DISCORD_APPLICATION_ID", "");
    vi.stubEnv("DISCORD_CLIENT_SECRET", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  const location = (res: Response) => res.headers.get("location");

  it("sends a link back to Settings to say so, instead of failing", async () => {
    expect(location(await startLink("discord"))).toBe("https://dots.example/settings?discord_error=unavailable");
  });

  it("sends a link back to the claim surface it started from, never to a crafted URL", async () => {
    // Regression: linking an account from the claim page's accounts sheet dropped the user on
    // Settings after the consent round-trip, stranding them mid-claim. The return path is
    // validated strictly because the callback builds new URL(path, site) with it.
    expect(location(await startLink("discord", "/claim"))).toBe("https://dots.example/claim?discord_error=unavailable");
    expect(location(await startLink("discord", `/claim/${"a".repeat(43)}`))).toBe(`https://dots.example/claim/${"a".repeat(43)}?discord_error=unavailable`);
    expect(location(await startLink("discord", "https://evil.example"))).toBe("https://dots.example/settings?discord_error=unavailable");
    expect(location(await startLink("discord", "//evil.example"))).toBe("https://dots.example/settings?discord_error=unavailable");
    expect(location(await startLink("discord", "/wallet"))).toBe("https://dots.example/settings?discord_error=unavailable");
  });

  it("sends a claim back to where it started, or to /claim for a return path Fazer wouldn't use", async () => {
    const token = "a".repeat(43);
    const start = (query: string) => startClaim(new NextRequest(`https://dots.example/api/oauth/discord/claim/start${query}`), "discord");
    expect(location(await start(`?return=/claim/${token}`))).toBe(`https://dots.example/claim/${token}?discord_error=unavailable`);
    expect(location(await start("?return=https://evil.example"))).toBe("https://dots.example/claim?discord_error=unavailable");
  });

  it("sends people coming back from the platform to the page for what they started", async () => {
    const back = (state: string) => callback(new NextRequest(`https://dots.example/api/oauth/discord/callback?code=c&state=${state}`), "discord");
    expect(location(await back("l.abc"))).toBe("https://dots.example/settings?discord_error=unavailable");
    expect(location(await back("c.abc"))).toBe("https://dots.example/claim?discord_error=unavailable");
  });
});
