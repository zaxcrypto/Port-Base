import { describe, expect, it } from "vitest";
import { createGitHubLookup, githubEnv, githubOAuthProvider, lookupGitHubUser } from "./github";

/** A fake fetch that answers each "METHOD url" from a table: [status, body], or throws for "down". */
function fake(answers: Record<string, [number, unknown] | "down">) {
  const calls: { method: string; url: string; headers: Headers; body?: string }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, headers: new Headers(init?.headers), body: init?.body?.toString() });
    const answer = answers[`${method} ${url}`];
    if (answer === "down") throw new Error("network down");
    if (!answer) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    return new Response(JSON.stringify(answer[1]), { status: answer[0] });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const OCTOCAT = {
  login: "octocat",
  id: 583231,
  type: "User",
  name: "The Octocat",
  avatar_url: "https://avatars.githubusercontent.com/u/583231?v=4",
  created_at: "2011-01-25T18:44:36Z",
};
const USER = "GET https://api.github.com/users/octocat";

describe("lookupGitHubUser", () => {
  it("reads the permanent numeric ID, name, photo and age, with the token when there is one", async () => {
    const { fetchImpl, calls } = fake({ [USER]: [200, OCTOCAT] });
    expect(await lookupGitHubUser("octocat", { token: "t0k", fetchImpl })).toEqual({
      ok: true,
      user: {
        handle: "octocat",
        userId: "583231",
        name: "The Octocat",
        avatarUrl: "https://avatars.githubusercontent.com/u/583231?v=4",
        accountCreatedAt: "2011-01-25T18:44:36.000Z",
      },
    });
    expect(calls[0].headers.get("authorization")).toBe("Bearer t0k");
    expect(calls[0].headers.get("user-agent")).toBe("fazerpay");
  });

  it("says not found for nobody, for an organisation (it can't sign in to claim), and for what isn't a username", async () => {
    expect(await lookupGitHubUser("octocat", fake({}))).toEqual({ ok: false, reason: "not_found" });
    expect(await lookupGitHubUser("octocat", fake({ [USER]: [200, { ...OCTOCAT, type: "Organization" }] }))).toEqual({ ok: false, reason: "not_found" });
    const { fetchImpl, calls } = fake({});
    for (const name of ["-octocat", "octo--cat", "octocat-", "a".repeat(40), "octo cat", "../admin"]) {
      expect(await lookupGitHubUser(name, { fetchImpl })).toEqual({ ok: false, reason: "not_found" });
    }
    expect(calls).toHaveLength(0);
  });

  it("blocks the payment when GitHub is down, rate-limited, or describes another account", async () => {
    const outages: ([number, unknown] | "down")[] = ["down", [403, { message: "API rate limit exceeded" }], [500, {}]];
    for (const answer of outages) {
      expect(await lookupGitHubUser("octocat", fake({ [USER]: answer }))).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(await lookupGitHubUser("octocat", fake({ [USER]: [200, { ...OCTOCAT, login: "someone-else" }] }))).toEqual({ ok: false, reason: "unavailable" });
    expect(await lookupGitHubUser("octocat", fake({ [USER]: [200, { ...OCTOCAT, id: "583231" }] }))).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("createGitHubLookup", () => {
  it("caches previews for a minute, but a payment always asks GitHub fresh", async () => {
    let at = 0;
    const { fetchImpl, calls } = fake({ [USER]: [200, OCTOCAT] });
    const lookup = createGitHubLookup({ fetchImpl, now: () => at });
    await lookup("octocat");
    await lookup("OctoCat");
    expect(calls).toHaveLength(1);
    await lookup("octocat", { fresh: true });
    expect(calls).toHaveLength(2);
    at = 61_000;
    await lookup("octocat");
    expect(calls).toHaveLength(3);
  });
});

describe("signing in with GitHub", () => {
  const env = githubEnv({ GITHUB_CLIENT_ID: "Iv1.client", GITHUB_CLIENT_SECRET: "secret" });
  const redirectUri = "https://dots.example/api/oauth/github/callback";
  const TOKEN = "POST https://github.com/login/oauth/access_token";
  const ME = "GET https://api.github.com/user";
  const REVOKE = "DELETE https://api.github.com/applications/Iv1.client/token";

  it("sends people to GitHub asking for no scopes, with state and an S256 challenge", () => {
    const url = new URL(githubOAuthProvider({ env, redirectUri }).authorizeUrl({ state: "l.abc", challenge: "ch" }));
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "Iv1.client",
      redirect_uri: redirectUri,
      scope: "",
      state: "l.abc",
      code_challenge: "ch",
      code_challenge_method: "S256",
      allow_signup: "false",
    });
  });

  it("reads the numeric user ID with the token, then revokes the token", async () => {
    const { fetchImpl, calls } = fake({
      [TOKEN]: [200, { access_token: "gho_abc", token_type: "bearer", scope: "" }],
      [ME]: [200, OCTOCAT],
      [REVOKE]: [204, {}],
    });
    const provider = githubOAuthProvider({ env, redirectUri, fetchImpl });
    expect(await provider.exchange({ code: "c0de", verifier: "v3r" })).toEqual({
      id: "583231",
      username: "octocat",
      accountCreatedAt: new Date("2011-01-25T18:44:36Z"),
    });
    const exchange = new URLSearchParams(calls[0].body);
    expect(Object.fromEntries(exchange)).toEqual({ client_id: "Iv1.client", client_secret: "secret", code: "c0de", redirect_uri: redirectUri, code_verifier: "v3r" });
    expect(calls[1].headers.get("authorization")).toBe("Bearer gho_abc");
    expect(calls[2]).toMatchObject({ method: "DELETE", body: JSON.stringify({ access_token: "gho_abc" }) });
    expect(calls[2].headers.get("authorization")).toBe(`Basic ${Buffer.from("Iv1.client:secret").toString("base64")}`);
  });

  it("fails when GitHub doesn't confirm the account, and still revokes a token it was given", async () => {
    const noToken = githubOAuthProvider({ env, redirectUri, fetchImpl: fake({ [TOKEN]: [200, { error: "bad_verification_code" }] }).fetchImpl });
    await expect(noToken.exchange({ code: "c", verifier: "v" })).rejects.toThrow();

    const { fetchImpl, calls } = fake({ [TOKEN]: [200, { access_token: "gho_abc" }], [ME]: [401, {}], [REVOKE]: [204, {}] });
    await expect(githubOAuthProvider({ env, redirectUri, fetchImpl }).exchange({ code: "c", verifier: "v" })).rejects.toThrow();
    expect(calls.at(-1)?.method).toBe("DELETE");
  });

  it("needs the OAuth app's ID and secret, and fails closed without them", () => {
    expect(() => githubEnv({})).toThrow();
    expect(() => githubEnv({ GITHUB_CLIENT_ID: "Iv1.client" })).toThrow();
  });
});
