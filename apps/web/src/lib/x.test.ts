import { describe, expect, it } from "vitest";
import { pkceChallenge, pkcePair } from "./oauth";
import { authorizeUrl, verifyXUser, X_USERNAME, xEnv } from "./x";

describe("X OAuth", () => {
  it("derives the S256 challenge from the verifier (RFC 7636 test vector)", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("makes a fresh verifier each time", () => {
    expect(pkcePair().verifier).not.toBe(pkcePair().verifier);
  });

  it("asks only for read scopes, never offline access", () => {
    const url = new URL(authorizeUrl({ clientId: "id", redirectUri: "https://dotspay.app/cb", state: "s", challenge: "c" }));
    expect(url.searchParams.get("scope")).toBe("tweet.read users.read");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("validates handles", () => {
    expect(X_USERNAME.test("jack")).toBe(true);
    expect(X_USERNAME.test("not a handle")).toBe(false);
    expect(X_USERNAME.test("sixteen_chars_xx")).toBe(false);
  });
});

describe("xEnv", () => {
  const VALID = { X_CLIENT_ID: "cid", X_CLIENT_SECRET: "csecret", X_REDIRECT_URI: "http://localhost:3000/api/x/callback" };

  it("accepts a complete configuration", () => {
    expect(xEnv(VALID)).toEqual(VALID);
  });

  it("fails closed when a value is missing", () => {
    for (const key of Object.keys(VALID)) expect(() => xEnv({ ...VALID, [key]: undefined }), key).toThrow();
  });

  it("requires the redirect URI to be our callback, over https outside local development", () => {
    expect(() => xEnv({ ...VALID, X_REDIRECT_URI: "http://dotspay.app/api/x/callback" })).toThrow();
    expect(() => xEnv({ ...VALID, X_REDIRECT_URI: "https://dotspay.app/elsewhere" })).toThrow();
    expect(xEnv({ ...VALID, X_REDIRECT_URI: "https://dotspay.app/api/x/callback" }).X_REDIRECT_URI).toBe(
      "https://dotspay.app/api/x/callback",
    );
  });
});

describe("verifyXUser", () => {
  const params = { code: "the-code", verifier: "the-verifier", clientId: "cid", clientSecret: "csecret", redirectUri: "https://dotspay.app/api/x/callback" };

  /** A fake X API that records requests and answers token and users/me calls. */
  function fakeX(responses: { token?: [number, unknown]; me?: [number, unknown] }) {
    const calls: { url: string; init: RequestInit }[] = [];
    const impl = (async (url: string | URL, init: RequestInit = {}) => {
      calls.push({ url: url.toString(), init });
      const [status, body] = url.toString().endsWith("/oauth2/token")
        ? (responses.token ?? [200, { access_token: "at", token_type: "bearer" }])
        : (responses.me ?? [200, { data: { id: "2244994945", username: "XDevelopers", name: "X Dev", created_at: "2013-12-14T04:35:55.000Z" } }]);
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    return { impl, calls };
  }

  it("exchanges the code with PKCE and client auth, then reads the numeric user ID", async () => {
    const x = fakeX({});
    await expect(verifyXUser(params, x.impl)).resolves.toEqual({
      id: "2244994945",
      username: "XDevelopers",
      accountCreatedAt: new Date("2013-12-14T04:35:55.000Z"),
    });

    const token = x.calls[0];
    expect(token.url).toBe("https://api.x.com/2/oauth2/token");
    expect(new Headers(token.init.headers).get("authorization")).toBe(`Basic ${Buffer.from("cid:csecret").toString("base64")}`);
    const body = new URLSearchParams(token.init.body as string);
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: "https://dotspay.app/api/x/callback",
      code_verifier: "the-verifier",
    });
    expect(x.calls[1].url).toBe("https://api.x.com/2/users/me?user.fields=created_at");
    expect(new Headers(x.calls[1].init.headers).get("authorization")).toBe("Bearer at");
  });

  it("leaves the account age unknown when X leaves it out", async () => {
    const x = fakeX({ me: [200, { data: { id: "2244994945", username: "XDevelopers" } }] });
    expect((await verifyXUser(params, x.impl)).accountCreatedAt).toBeNull();
  });

  it("fails when X rejects the code", async () => {
    await expect(verifyXUser(params, fakeX({ token: [400, { error: "invalid_request" }] }).impl)).rejects.toThrow(/token/);
  });

  it("fails when the profile has no numeric ID, instead of falling back to the handle", async () => {
    await expect(verifyXUser(params, fakeX({ me: [200, { data: { id: "XDevelopers", username: "XDevelopers" } }] }).impl)).rejects.toThrow();
    await expect(verifyXUser(params, fakeX({ me: [200, { data: { username: "XDevelopers" } }] }).impl)).rejects.toThrow();
    await expect(verifyXUser(params, fakeX({ me: [401, {}] }).impl)).rejects.toThrow(/users\/me/);
  });
});
