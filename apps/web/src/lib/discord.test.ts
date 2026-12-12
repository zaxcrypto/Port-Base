import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  answerInteraction,
  createDiscordLookup,
  discordAccountCreatedAt,
  discordAppEnv,
  discordBotToken,
  discordOAuthProvider,
  discordPublicKey,
  lookupDiscordUser,
  verifyDiscordRequest,
} from "./discord";

/** A fake fetch that answers each "METHOD url" from a table: [status, body], or throws for "down". */
function fake(answers: Record<string, [number, unknown] | "down">) {
  const calls: { method: string; url: string; headers: Headers; body?: string }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, headers: new Headers(init?.headers), body: init?.body?.toString() });
    const answer = answers[`${method} ${url}`];
    if (answer === "down") throw new Error("network down");
    if (!answer) return new Response(JSON.stringify({ message: "Unknown User", code: 10013 }), { status: 404 });
    return new Response(JSON.stringify(answer[1]), { status: answer[0] });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

// Nelly, the example user in Discord's own docs.
const NELLY_ID = "80351110224678912";
const NELLY = { id: NELLY_ID, username: "nelly", global_name: "Nelly", discriminator: "0", avatar: "8342729096ea3675442027381ff50dfe" };
const USER = `GET https://discord.com/api/v10/users/${NELLY_ID}`;
const bot = { botToken: "b0t" };

describe("discordAccountCreatedAt", () => {
  it("reads when the account was made from its ID, as Discord's docs do", () => {
    expect(discordAccountCreatedAt("175928847299117063").toISOString()).toBe("2016-04-30T11:18:25.796Z");
  });
});

describe("lookupDiscordUser", () => {
  it("reads the user by ID with the bot's token", async () => {
    const { fetchImpl, calls } = fake({ [USER]: [200, NELLY] });
    expect(await lookupDiscordUser(NELLY_ID, { ...bot, fetchImpl })).toEqual({
      ok: true,
      user: {
        handle: "nelly",
        userId: NELLY_ID,
        name: "Nelly",
        avatarUrl: `https://cdn.discordapp.com/avatars/${NELLY_ID}/8342729096ea3675442027381ff50dfe.png?size=256`,
        accountCreatedAt: discordAccountCreatedAt(NELLY_ID).toISOString(),
      },
    });
    expect(calls[0].headers.get("authorization")).toBe("Bot b0t");
  });

  it("shows an account still on a legacy name by its ID, and falls back to the username for a name", async () => {
    const legacy = { ...NELLY, username: "Nelly the Great", global_name: null, discriminator: "1337", avatar: null };
    const result = await lookupDiscordUser(NELLY_ID, { ...bot, fetchImpl: fake({ [USER]: [200, legacy] }).fetchImpl });
    expect(result).toMatchObject({ ok: true, user: { handle: NELLY_ID, name: "Nelly the Great", avatarUrl: null } });
  });

  it("finds nobody for an unknown ID, a bot, or something that isn't an ID, without asking Discord for the last", async () => {
    expect(await lookupDiscordUser(NELLY_ID, { ...bot, fetchImpl: fake({}).fetchImpl })).toEqual({ ok: false, reason: "not_found" });
    expect(await lookupDiscordUser(NELLY_ID, { ...bot, fetchImpl: fake({ [USER]: [200, { ...NELLY, bot: true }] }).fetchImpl })).toEqual({
      ok: false,
      reason: "not_found",
    });
    for (const id of ["nelly", "123", "08035111022467891", `${NELLY_ID}0000`]) {
      const { fetchImpl, calls } = fake({});
      expect(await lookupDiscordUser(id, { ...bot, fetchImpl })).toEqual({ ok: false, reason: "not_found" });
      expect(calls).toHaveLength(0);
    }
  });

  it("blocks the payment when Discord is down, rate-limited, or describes another account", async () => {
    const answers: ([number, unknown] | "down")[] = ["down", [500, {}], [429, { retry_after: 1 }], [401, {}], [200, { ...NELLY, id: "80351110224678913" }], [200, {}]];
    for (const answer of answers) {
      expect(await lookupDiscordUser(NELLY_ID, { ...bot, fetchImpl: fake({ [USER]: answer }).fetchImpl })).toEqual({ ok: false, reason: "unavailable" });
    }
  });
});

describe("createDiscordLookup", () => {
  it("caches previews for a minute, but a payment always asks Discord fresh", async () => {
    let at = 0;
    const { fetchImpl, calls } = fake({ [USER]: [200, NELLY] });
    const lookup = createDiscordLookup({ botToken: () => "b0t", fetchImpl, now: () => at });
    await lookup(NELLY_ID);
    await lookup(NELLY_ID);
    expect(calls).toHaveLength(1);
    await lookup(NELLY_ID, { fresh: true });
    expect(calls).toHaveLength(2);
    at = 61_000;
    await lookup(NELLY_ID);
    expect(calls).toHaveLength(3);
  });
});

describe("signing in with Discord", () => {
  const env = discordAppEnv({ DISCORD_APPLICATION_ID: "1100000000000000001", DISCORD_CLIENT_SECRET: "secret" });
  const redirectUri = "https://dots.example/api/oauth/discord/callback";
  const TOKEN = "POST https://discord.com/api/oauth2/token";
  const ME = "GET https://discord.com/api/v10/users/@me";
  const REVOKE = "POST https://discord.com/api/oauth2/token/revoke";
  const basic = `Basic ${Buffer.from("1100000000000000001:secret").toString("base64")}`;

  it("sends people to Discord asking only to identify them, with state and an S256 challenge", () => {
    const url = new URL(discordOAuthProvider({ env, redirectUri }).authorizeUrl({ state: "l.abc", challenge: "ch" }));
    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "1100000000000000001",
      scope: "identify",
      state: "l.abc",
      redirect_uri: redirectUri,
      code_challenge: "ch",
      code_challenge_method: "S256",
      prompt: "consent",
    });
  });

  it("reads the user ID with the token, then revokes the token", async () => {
    const { fetchImpl, calls } = fake({
      [TOKEN]: [200, { access_token: "d1sc", token_type: "Bearer", scope: "identify", expires_in: 604800 }],
      [ME]: [200, NELLY],
      [REVOKE]: [200, {}],
    });
    const provider = discordOAuthProvider({ env, redirectUri, fetchImpl });
    expect(await provider.exchange({ code: "c0de", verifier: "v3r" })).toEqual({
      id: NELLY_ID,
      username: "nelly",
      accountCreatedAt: discordAccountCreatedAt(NELLY_ID),
    });
    expect(Object.fromEntries(new URLSearchParams(calls[0].body))).toEqual({
      grant_type: "authorization_code",
      code: "c0de",
      redirect_uri: redirectUri,
      code_verifier: "v3r",
    });
    expect(calls[0].headers.get("authorization")).toBe(basic);
    expect(calls[1].headers.get("authorization")).toBe("Bearer d1sc");
    expect(calls[2]).toMatchObject({ method: "POST", url: "https://discord.com/api/oauth2/token/revoke" });
    expect(Object.fromEntries(new URLSearchParams(calls[2].body))).toEqual({ token: "d1sc", token_type_hint: "access_token" });
    expect(calls[2].headers.get("authorization")).toBe(basic);
  });

  it("fails when Discord doesn't confirm the account, and still revokes a token it was given", async () => {
    const noToken = discordOAuthProvider({ env, redirectUri, fetchImpl: fake({ [TOKEN]: [400, { error: "invalid_grant" }] }).fetchImpl });
    await expect(noToken.exchange({ code: "c", verifier: "v" })).rejects.toThrow();

    for (const me of [[401, {}], [200, { ...NELLY, id: "nelly" }]] as [number, unknown][]) {
      const { fetchImpl, calls } = fake({ [TOKEN]: [200, { access_token: "d1sc" }], [ME]: me, [REVOKE]: [200, {}] });
      await expect(discordOAuthProvider({ env, redirectUri, fetchImpl }).exchange({ code: "c", verifier: "v" })).rejects.toThrow();
      expect(calls.at(-1)?.url).toBe("https://discord.com/api/oauth2/token/revoke");
    }
  });

  it("needs the application's settings and the bot's, and fails closed without them", () => {
    expect(() => discordAppEnv({})).toThrow();
    expect(() => discordAppEnv({ DISCORD_APPLICATION_ID: "not-an-id", DISCORD_CLIENT_SECRET: "secret" })).toThrow();
    expect(() => discordBotToken({})).toThrow();
    expect(() => discordPublicKey({})).toThrow();
    expect(() => discordPublicKey({ DISCORD_PUBLIC_KEY: "abc" })).toThrow();
    expect(discordPublicKey({ DISCORD_PUBLIC_KEY: "ab".repeat(32) })).toBe("ab".repeat(32));
  });
});

describe("verifyDiscordRequest", () => {
  const keys = generateKeyPairSync("ed25519");
  // The last 32 bytes of an Ed25519 SPKI key are the raw key, which is how Discord shows it, in hex.
  const publicKey = keys.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
  const now = new Date("2026-10-21T12:00:00Z");
  const timestamp = String(now.getTime() / 1000);
  const body = JSON.stringify({ type: 1 });
  const signed = (t: string, b: string, key = keys.privateKey) => sign(null, Buffer.from(t + b), key).toString("hex");

  it("accepts a request Discord signed in the last five minutes", () => {
    expect(verifyDiscordRequest({ publicKey, signature: signed(timestamp, body), timestamp, body, now })).toBe(true);
    const earlier = String(now.getTime() / 1000 - 299);
    expect(verifyDiscordRequest({ publicKey, signature: signed(earlier, body), timestamp: earlier, body, now })).toBe(true);
  });

  it("refuses a changed body, another key's signature, an old request, and anything malformed", () => {
    const signature = signed(timestamp, body);
    expect(verifyDiscordRequest({ publicKey, signature, timestamp, body: JSON.stringify({ type: 2 }), now })).toBe(false);
    expect(verifyDiscordRequest({ publicKey, signature: signed(timestamp, body, generateKeyPairSync("ed25519").privateKey), timestamp, body, now })).toBe(false);
    const old = String(now.getTime() / 1000 - 301);
    expect(verifyDiscordRequest({ publicKey, signature: signed(old, body), timestamp: old, body, now })).toBe(false);
    expect(verifyDiscordRequest({ publicKey, signature: null, timestamp, body, now })).toBe(false);
    expect(verifyDiscordRequest({ publicKey, signature, timestamp: null, body, now })).toBe(false);
    expect(verifyDiscordRequest({ publicKey, signature: "zz".repeat(64), timestamp, body, now })).toBe(false);
    expect(verifyDiscordRequest({ publicKey, signature, timestamp: `${timestamp}.5`, body, now })).toBe(false);
    expect(verifyDiscordRequest({ publicKey: "00".repeat(32), signature, timestamp, body, now })).toBe(false);
  });
});

describe("answerInteraction", () => {
  const site = "https://dots.example";
  const SENDER = "175928847299117063";
  const pay = (options: { name: string; value: unknown }[], resolved = {}) => ({
    type: 2,
    data: { name: "pay", options, resolved: { users: resolved } },
    member: { user: { id: SENDER } },
  });
  const content = (answer: unknown) => (answer as { data: { content: string } }).data.content;

  it("answers Discord's PING with a PONG", () => {
    expect(answerInteraction({ type: 1 }, site)).toEqual({ type: 1 });
  });

  it("answers /pay privately with a link to the site, filled in, that mentions nobody", () => {
    const answer = answerInteraction(pay([{ name: "to", value: NELLY_ID }, { name: "amount", value: 10.5 }], { [NELLY_ID]: NELLY }), site);
    expect(answer).toEqual({
      type: 4,
      data: {
        flags: 64,
        allowed_mentions: { parse: [] },
        content: `Pay <@${NELLY_ID}> 10.5 USDC with Fazer. You confirm it on the site, with your limits and your passkey or password.`,
        components: [
          {
            type: 1,
            components: [{ type: 2, style: 5, label: "Pay with Fazer", url: `${site}/send?platform=discord&to=${NELLY_ID}&amount=10.5` }],
          },
        ],
      },
    });
  });

  it("works in a DM with the bot too, where Discord names the user without a member", () => {
    const answer = answerInteraction({ ...pay([{ name: "to", value: NELLY_ID }, { name: "amount", value: 3 }]), member: undefined, user: { id: SENDER } }, site);
    expect(content(answer)).toContain("3 USDC");
  });

  it("refuses bots, the sender themselves, and amounts Fazer can't send, privately", () => {
    const refusals = [
      pay([{ name: "to", value: NELLY_ID }, { name: "amount", value: 5 }], { [NELLY_ID]: { ...NELLY, bot: true } }),
      pay([{ name: "to", value: SENDER }, { name: "amount", value: 5 }]),
      pay([{ name: "to", value: NELLY_ID }, { name: "amount", value: 0 }]),
      pay([{ name: "to", value: NELLY_ID }, { name: "amount", value: 1.0000001 }]),
      pay([{ name: "to", value: NELLY_ID }, { name: "amount", value: -2 }]),
      pay([{ name: "to", value: "nelly" }, { name: "amount", value: 5 }]),
      pay([{ name: "amount", value: 5 }]),
    ];
    for (const interaction of refusals) {
      const answer = answerInteraction(interaction, site) as { type: number; data: { flags: number; components?: unknown } };
      expect(answer.type).toBe(4);
      expect(answer.data.flags).toBe(64);
      expect(answer.data.components).toBeUndefined();
    }
  });

  it("knows no other command", () => {
    expect(content(answerInteraction({ type: 2, data: { name: "tip" } }, site))).toBe("Fazer only knows /pay.");
  });
});
