import { describe, expect, it } from "vitest";
import { xResolveResponse } from "./api/contract";
import { createXUserLookup, lookupXUser, searchXPosts } from "./x-users";

const BEARER = "app-bearer-token";

const USER = {
  id: "2244994945",
  name: "Developers",
  username: "XDevelopers",
  created_at: "2013-12-14T04:35:55.000Z",
  profile_image_url: "https://pbs.twimg.com/profile_images/1/abc_normal.jpg",
};

/** A fake X API answering GET /2/users/by/username/:username. */
function fakeX(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: url.toString(), init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { impl, calls };
}

describe("lookupXUser", () => {
  it("asks X for the profile with the app bearer token and returns the numeric ID", async () => {
    const x = fakeX(200, { data: USER });
    const result = await lookupXUser("xdevelopers", BEARER, x.impl);
    expect(result).toEqual({
      ok: true,
      user: {
        handle: "XDevelopers",
        userId: "2244994945",
        name: "Developers",
        avatarUrl: "https://pbs.twimg.com/profile_images/1/abc_normal.jpg",
        accountCreatedAt: "2013-12-14T04:35:55.000Z",
      },
    });
    const url = new URL(x.calls[0].url);
    expect(url.origin + url.pathname).toBe("https://api.x.com/2/users/by/username/xdevelopers");
    expect(url.searchParams.get("user.fields")?.split(",").sort()).toEqual(["created_at", "profile_image_url"]);
    expect(new Headers(x.calls[0].init.headers).get("authorization")).toBe(`Bearer ${BEARER}`);
  });

  it("reports not found for a 404 and for X's 200-with-errors answer", async () => {
    expect(await lookupXUser("nobody", BEARER, fakeX(404, {}).impl)).toEqual({ ok: false, reason: "not_found" });
    const notFound = { errors: [{ title: "Not Found Error", detail: "Could not find user with username: [nobody]." }] };
    expect(await lookupXUser("nobody", BEARER, fakeX(200, notFound).impl)).toEqual({ ok: false, reason: "not_found" });
  });

  it("treats a suspended account as not payable", async () => {
    const suspended = { errors: [{ title: "Forbidden", detail: "User has been suspended: [bad]." }] };
    expect(await lookupXUser("bad", BEARER, fakeX(200, suspended).impl)).toEqual({ ok: false, reason: "not_found" });
  });

  it("reports X as unavailable on rate limits, server errors and network failures, never guessing", async () => {
    expect(await lookupXUser("jack", BEARER, fakeX(429, {}).impl)).toEqual({ ok: false, reason: "unavailable" });
    expect(await lookupXUser("jack", BEARER, fakeX(503, {}).impl)).toEqual({ ok: false, reason: "unavailable" });
    const failing = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await lookupXUser("jack", BEARER, failing)).toEqual({ ok: false, reason: "unavailable" });
  });

  it("refuses a profile without a numeric ID or with a different handle", async () => {
    expect(await lookupXUser("jack", BEARER, fakeX(200, { data: { ...USER, id: "jack" } }).impl)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(await lookupXUser("jack", BEARER, fakeX(200, { data: { ...USER, username: "someone_else" } }).impl)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  it("drops an avatar that is not https", async () => {
    const result = await lookupXUser("xdevelopers", BEARER, fakeX(200, { data: { ...USER, profile_image_url: "http://x/a.jpg" } }).impl);
    expect(result.ok && result.user.avatarUrl).toBeNull();
  });

  it("rejects an invalid handle without calling X", async () => {
    const x = fakeX(200, { data: USER });
    expect(await lookupXUser("not a handle", BEARER, x.impl)).toEqual({ ok: false, reason: "not_found" });
    expect(x.calls).toHaveLength(0);
  });
});

describe("createXUserLookup", () => {
  function counting(status = 200, body: unknown = { data: USER }) {
    const x = fakeX(status, body);
    return x;
  }

  it("caches lookups for display, case-insensitively", async () => {
    const x = counting();
    let now = 0;
    const lookup = createXUserLookup({ bearer: BEARER, fetchImpl: x.impl, ttlMs: 60_000, now: () => now });
    await lookup("XDevelopers");
    now = 59_000;
    await lookup("xdevelopers");
    expect(x.calls).toHaveLength(1);
  });

  it("goes back to X after the TTL, and always when asked for a fresh answer (send time)", async () => {
    const x = counting();
    let now = 0;
    const lookup = createXUserLookup({ bearer: BEARER, fetchImpl: x.impl, ttlMs: 60_000, now: () => now });
    await lookup("XDevelopers");
    await lookup("XDevelopers", { fresh: true });
    now = 61_000;
    await lookup("XDevelopers");
    expect(x.calls).toHaveLength(3);
  });

  it("keeps successful previews for five minutes but never reuses them to authorize a send", async () => {
    const x = counting();
    let now = 0;
    const lookup = createXUserLookup({ bearer: BEARER, fetchImpl: x.impl, now: () => now });
    await lookup("XDevelopers");
    now = 299_999;
    await lookup("xdevelopers");
    expect(x.calls).toHaveLength(1);
    await lookup("xdevelopers", { fresh: true });
    expect(x.calls).toHaveLength(2);
    now += 300_001;
    await lookup("xdevelopers");
    expect(x.calls).toHaveLength(3);
  });

  it("does not cache failures", async () => {
    const x = counting(503, {});
    const lookup = createXUserLookup({ bearer: BEARER, fetchImpl: x.impl, ttlMs: 60_000, now: () => 0 });
    await lookup("jack");
    await lookup("jack");
    expect(x.calls).toHaveLength(2);
  });

  it("produces a body that matches the resolve contract once onDots is added", async () => {
    const lookup = createXUserLookup({ bearer: BEARER, fetchImpl: counting().impl, ttlMs: 1, now: () => 0 });
    const result = await lookup("XDevelopers");
    expect(result.ok && xResolveResponse.parse({ ...result.user, onDots: false })).toBeTruthy();
  });
});

describe("searchXPosts", () => {
  it("searches recent posts with the app token and maps author, conversation and time", async () => {
    const x = fakeX(200, {
      data: [{ id: "101", author_id: "12", text: "hi 0xabc", conversation_id: "100", created_at: "2026-10-10T06:00:00.000Z" }],
      includes: { users: [{ id: "12", created_at: "2019-05-01T00:00:00.000Z" }] },
    });
    const posts = await searchXPosts('url:"https://dotspay.app/claim/abc"', BEARER, x.impl);
    expect(posts).toEqual([
      {
        id: "101",
        authorId: "12",
        text: "hi 0xabc",
        conversationId: "100",
        createdAt: "2026-10-10T06:00:00.000Z",
        authorCreatedAt: "2019-05-01T00:00:00.000Z",
      },
    ]);
    const url = new URL(x.calls[0].url);
    expect(url.origin + url.pathname).toBe("https://api.x.com/2/tweets/search/recent");
    expect(url.searchParams.get("query")).toBe('url:"https://dotspay.app/claim/abc"');
    expect(url.searchParams.get("tweet.fields")?.split(",").sort()).toEqual(["author_id", "conversation_id", "created_at"]);
    expect(url.searchParams.get("expansions")).toBe("author_id");
    expect(url.searchParams.get("user.fields")).toBe("created_at");
    expect(new Headers(x.calls[0].init.headers).get("authorization")).toBe(`Bearer ${BEARER}`);
  });

  it("returns nothing when X finds nothing, and fails loudly on errors and malformed posts", async () => {
    expect(await searchXPosts("q", BEARER, fakeX(200, { meta: { result_count: 0 } }).impl)).toEqual([]);
    await expect(searchXPosts("q", BEARER, fakeX(429, {}).impl)).rejects.toThrow(/429/);
    expect(await searchXPosts("q", BEARER, fakeX(200, { data: [{ id: "1", text: "no author" }] }).impl)).toEqual([]);
  });

  it("leaves the author's account age unknown when X doesn't include it", async () => {
    const x = fakeX(200, { data: [{ id: "1", author_id: "12", text: "t", conversation_id: "1", created_at: "2026-10-10T06:00:00.000Z" }] });
    const [post] = await searchXPosts("q", BEARER, x.impl);
    expect(post.authorCreatedAt).toBeNull();
  });
});
