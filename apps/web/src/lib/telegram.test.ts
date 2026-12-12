import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  answerUpdate,
  isPayableTelegramUserId,
  isTelegramUsernameAccountId,
  normalizeTelegramUsername,
  telegramUsernameAccountId,
  unseenTelegramProfile,
  verifiedTelegramUsername,
  createTelegramLookup,
  editCaptionBody,
  editMessageBody,
  lookupTelegramUser,
  sendMessageBody,
  sendPhotoBody,
  telegramEditMessageText,
  telegramBotEnv,
  telegramBotToken,
  telegramBotUsername,
  telegramLoginEnv,
  telegramOAuthProvider,
  verifyTelegramIdToken,
  verifyTelegramRequest,
  type TelegramUpdate,
} from "./telegram";

/** A fake fetch that answers each "METHOD url" from a table: [status, body], or throws for "down". */
function fake(answers: Record<string, [number, unknown] | "down">) {
  const calls: { method: string; url: string; headers: Headers; body?: string }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, headers: new Headers(init?.headers), body: init?.body?.toString() });
    const answer = answers[`${method} ${url}`];
    if (answer === "down") throw new Error("network down");
    if (!answer) return new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: chat not found" }), { status: 400 });
    return new Response(JSON.stringify(answer[1]), { status: answer[0] });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const TOKEN = "123456:AAH-fake_token_for_tests_only_0123456789";
const GET_CHAT = `POST https://api.telegram.org/bot${TOKEN}/getChat`;
const ALICE = { id: 123456789, type: "private", first_name: "Alice", last_name: "Liddell", username: "alice" };

describe("lookupTelegramUser", () => {
  it("reads the user by ID with the bot's token, without an account age or a photo", async () => {
    const { fetchImpl, calls } = fake({ [GET_CHAT]: [200, { ok: true, result: ALICE }] });
    expect(await lookupTelegramUser("123456789", { botToken: TOKEN, fetchImpl })).toEqual({
      ok: true,
      user: { handle: "alice", userId: "123456789", name: "Alice Liddell", avatarUrl: null },
    });
    expect(JSON.parse(calls[0].body!)).toEqual({ chat_id: "123456789" });
  });

  it("shows someone without a username by their ID", async () => {
    const plain = { id: 5000000001, type: "private", first_name: "Bea" };
    const result = await lookupTelegramUser("5000000001", { botToken: TOKEN, fetchImpl: fake({ [GET_CHAT]: [200, { ok: true, result: plain }] }).fetchImpl });
    expect(result).toEqual({ ok: true, user: { handle: "5000000001", userId: "5000000001", name: "Bea", avatarUrl: null } });
  });

  it("finds nobody the bot can't see, who blocked it, or who is a group, without asking Telegram about what isn't an ID", async () => {
    expect(await lookupTelegramUser("123456789", { botToken: TOKEN, fetchImpl: fake({}).fetchImpl })).toEqual({ ok: false, reason: "not_found", unseen: true });
    const blocked = fake({ [GET_CHAT]: [403, { ok: false, error_code: 403 }] }).fetchImpl;
    expect(await lookupTelegramUser("123456789", { botToken: TOKEN, fetchImpl: blocked })).toEqual({ ok: false, reason: "not_found", unseen: true });
    // A 400 that isn't "chat not found" is a malformed request, not an unseen user.
    const badRequest = fake({ [GET_CHAT]: [400, { ok: false, error_code: 400, description: "Bad Request: user_id invalid" }] }).fetchImpl;
    expect(await lookupTelegramUser("123456789", { botToken: TOKEN, fetchImpl: badRequest })).toEqual({ ok: false, reason: "not_found" });
    const group = fake({ [GET_CHAT]: [200, { ok: true, result: { ...ALICE, type: "group" } }] }).fetchImpl;
    expect(await lookupTelegramUser("123456789", { botToken: TOKEN, fetchImpl: group })).toEqual({ ok: false, reason: "not_found" });
    for (const id of ["alice", "-1001234567890", "0123", "12345678901234567"]) {
      const { fetchImpl, calls } = fake({});
      expect(await lookupTelegramUser(id, { botToken: TOKEN, fetchImpl })).toEqual({ ok: false, reason: "not_found" });
      expect(calls).toHaveLength(0);
    }
  });

  it("blocks the payment when Telegram is down, rate-limited, or describes another account", async () => {
    const answers: ([number, unknown] | "down")[] = ["down", [500, {}], [429, { ok: false }], [200, { ok: false }], [200, { ok: true, result: { ...ALICE, id: 987654321 } }]];
    for (const answer of answers) {
      expect(await lookupTelegramUser("123456789", { botToken: TOKEN, fetchImpl: fake({ [GET_CHAT]: answer }).fetchImpl })).toEqual({ ok: false, reason: "unavailable" });
    }
  });
});

describe("unseenTelegramProfile", () => {
  it("describes only the numeric ID, marked unverified", () => {
    expect(unseenTelegramProfile("5513112588")).toEqual({
      handle: "5513112588",
      userId: "5513112588",
      name: "Telegram User #5513112588",
      avatarUrl: null,
      unverifiedProfile: true,
    });
  });
});

describe("isPayableTelegramUserId", () => {
  it("accepts a real numeric user ID", () => {
    expect(isPayableTelegramUserId("5513112588", TOKEN)).toBe(true);
    expect(isPayableTelegramUserId("5513112588", null)).toBe(true);
  });
  it("rejects Telegram's service account, the bot itself, and non-IDs", () => {
    expect(isPayableTelegramUserId("777000", TOKEN)).toBe(false);
    expect(isPayableTelegramUserId("123456", TOKEN)).toBe(false); // botId from "123456:..."
    expect(isPayableTelegramUserId("0123", TOKEN)).toBe(false);
    expect(isPayableTelegramUserId("-5", TOKEN)).toBe(false);
    expect(isPayableTelegramUserId("12345678901234567", TOKEN)).toBe(false);
    expect(isPayableTelegramUserId("alice", TOKEN)).toBe(false);
  });
});

describe("createTelegramLookup", () => {
  it("caches previews for a minute, but a payment always asks Telegram fresh", async () => {
    let at = 0;
    const { fetchImpl, calls } = fake({ [GET_CHAT]: [200, { ok: true, result: ALICE }] });
    const lookup = createTelegramLookup({ botToken: () => TOKEN, fetchImpl, now: () => at });
    await lookup("123456789");
    await lookup("123456789");
    expect(calls).toHaveLength(1);
    await lookup("123456789", { fresh: true });
    expect(calls).toHaveLength(2);
    at = 61_000;
    await lookup("123456789");
    expect(calls).toHaveLength(3);
  });
});

/** Telegram's side of logging in: signing keys, and ID tokens signed with them. */
function issuer() {
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const keys = [
    { ...rsa.publicKey.export({ format: "jwk" }), kid: "oidc-1", alg: "RS256" },
    { ...ec.publicKey.export({ format: "jwk" }), kid: "oidc-2", alg: "ES256" },
  ];
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  function token(claims: Record<string, unknown>, opts: { alg?: string; kid?: string; key?: KeyObject } = {}) {
    const alg = opts.alg ?? "RS256";
    const head = `${b64({ alg, kid: opts.kid ?? (alg === "ES256" ? "oidc-2" : "oidc-1"), typ: "JWT" })}.${b64(claims)}`;
    const key = opts.key ?? (alg === "ES256" ? ec.privateKey : rsa.privateKey);
    const sig = alg === "ES256" ? sign("sha256", Buffer.from(head), { key, dsaEncoding: "ieee-p1363" }) : sign("sha256", Buffer.from(head), key);
    return `${head}.${sig.toString("base64url")}`;
  }
  return { keys, token, rsa, ec };
}

const NOW = new Date("2026-10-21T12:00:00Z");
const nowS = NOW.getTime() / 1000;
const CLAIMS = { iss: "https://oauth.telegram.org", aud: "7000000001", sub: "1234123412341234123", iat: nowS - 10, exp: nowS + 3600, id: 123456789, name: "Alice", preferred_username: "alice" };

describe("verifyTelegramIdToken", () => {
  const { keys, token } = issuer();
  const check = (t: string) => verifyTelegramIdToken(t, { audience: "7000000001", keys, now: NOW });

  it("takes a token Telegram signed for this client, with RS256 or ES256", () => {
    expect(check(token(CLAIMS))).toMatchObject({ id: 123456789, preferred_username: "alice" });
    expect(check(token(CLAIMS, { alg: "ES256" }))).toMatchObject({ id: 123456789 });
  });

  it("refuses another issuer, another client, an expired token, and one from the future", () => {
    expect(() => check(token({ ...CLAIMS, iss: "https://evil.example" }))).toThrow();
    expect(() => check(token({ ...CLAIMS, aud: "7000000002" }))).toThrow();
    expect(() => check(token({ ...CLAIMS, exp: nowS - 120 }))).toThrow();
    expect(() => check(token({ ...CLAIMS, iat: nowS + 600 }))).toThrow();
    expect(() => check(token({ ...CLAIMS, exp: undefined }))).toThrow();
  });

  it("refuses a forged or changed token, a key Telegram doesn't publish, and a mismatched algorithm", () => {
    const other = issuer();
    expect(() => check(other.token(CLAIMS))).toThrow();
    const [head, , sig] = token(CLAIMS).split(".");
    const changed = Buffer.from(JSON.stringify({ ...CLAIMS, id: 987654321 })).toString("base64url");
    expect(() => check(`${head}.${changed}.${sig}`)).toThrow();
    expect(() => check(token(CLAIMS, { kid: "oidc-9" }))).toThrow();
    // An RS256 header naming the EC key, or no algorithm at all, is never checked against the wrong kind of key.
    expect(() => check(token(CLAIMS, { alg: "RS256", kid: "oidc-2" }))).toThrow();
    expect(() => check(token(CLAIMS, { alg: "none" }))).toThrow();
    expect(() => check("not.a-token")).toThrow();
  });
});

describe("logging in with Telegram", () => {
  const env = telegramLoginEnv({ TELEGRAM_CLIENT_ID: "7000000001", TELEGRAM_CLIENT_SECRET: "secret" });
  const redirectUri = "https://dots.example/api/oauth/telegram/callback";
  const TOKEN_URL = "POST https://oauth.telegram.org/token";
  const JWKS = "GET https://oauth.telegram.org/.well-known/jwks.json";

  it("sends people to Telegram asking for their profile only, with state and an S256 challenge", () => {
    const url = new URL(telegramOAuthProvider({ env, redirectUri }).authorizeUrl({ state: "c.abc", challenge: "ch" }));
    expect(url.origin + url.pathname).toBe("https://oauth.telegram.org/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "7000000001",
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid profile",
      state: "c.abc",
      code_challenge: "ch",
      code_challenge_method: "S256",
    });
  });

  it("reads the user ID from the ID token, checked against Telegram's keys", async () => {
    const { keys, token } = issuer();
    const { fetchImpl, calls } = fake({ [TOKEN_URL]: [200, { access_token: "a", token_type: "Bearer", id_token: token(CLAIMS) }], [JWKS]: [200, { keys }] });
    const provider = telegramOAuthProvider({ env, redirectUri, fetchImpl, now: () => NOW });
    expect(await provider.exchange({ code: "c0de", verifier: "v3r" })).toEqual({ id: "123456789", username: "alice" });
    expect(Object.fromEntries(new URLSearchParams(calls[0].body))).toEqual({
      grant_type: "authorization_code",
      code: "c0de",
      redirect_uri: redirectUri,
      client_id: "7000000001",
      code_verifier: "v3r",
    });
    expect(calls[0].headers.get("authorization")).toBe(`Basic ${Buffer.from("7000000001:secret").toString("base64")}`);
  });

  it("names someone without a username by their ID", async () => {
    const { keys, token } = issuer();
    const { fetchImpl } = fake({ [TOKEN_URL]: [200, { id_token: token({ ...CLAIMS, preferred_username: undefined }) }], [JWKS]: [200, { keys }] });
    expect(await telegramOAuthProvider({ env, redirectUri, fetchImpl, now: () => NOW }).exchange({ code: "c", verifier: "v" })).toEqual({
      id: "123456789",
      username: "123456789",
    });
  });

  it("fails when Telegram doesn't confirm the account", async () => {
    const { keys, token } = issuer();
    const cases: Record<string, [number, unknown] | "down">[] = [
      { [TOKEN_URL]: [400, { error: "invalid_grant" }], [JWKS]: [200, { keys }] },
      { [TOKEN_URL]: [200, { access_token: "a" }], [JWKS]: [200, { keys }] },
      { [TOKEN_URL]: [200, { id_token: token({ ...CLAIMS, id: undefined }) }], [JWKS]: [200, { keys }] },
      { [TOKEN_URL]: [200, { id_token: token({ ...CLAIMS, id: -1001234567890 }) }], [JWKS]: [200, { keys }] },
      { [TOKEN_URL]: [200, { id_token: token(CLAIMS) }], [JWKS]: [500, {}] },
    ];
    for (const answers of cases) {
      await expect(telegramOAuthProvider({ env, redirectUri, fetchImpl: fake(answers).fetchImpl, now: () => NOW }).exchange({ code: "c", verifier: "v" })).rejects.toThrow();
    }
  });
});

describe("the bot's settings", () => {
  const good = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: "DotsPayBot", TELEGRAM_WEBHOOK_SECRET: "s".repeat(32) };

  it("fail closed without the token, the username or a long enough webhook secret", () => {
    expect(telegramBotEnv(good).TELEGRAM_BOT_USERNAME).toBe("DotsPayBot");
    expect(() => telegramBotEnv({ ...good, TELEGRAM_WEBHOOK_SECRET: "short" })).toThrow();
    expect(() => telegramBotEnv({ ...good, TELEGRAM_BOT_USERNAME: "@DotsPayBot" })).toThrow();
    expect(() => telegramBotToken({})).toThrow();
    // The username alone, for pointing people to the bot: none rather than a failure where it isn't set up.
    expect(telegramBotUsername(good)).toBe("DotsPayBot");
    expect(telegramBotUsername({})).toBeNull();
    expect(telegramBotUsername({ TELEGRAM_BOT_USERNAME: "@DotsPayBot" })).toBeNull();
    expect(() => telegramLoginEnv({ TELEGRAM_CLIENT_ID: "bot", TELEGRAM_CLIENT_SECRET: "secret" })).toThrow();
  });

  it("checks the webhook's secret token exactly", () => {
    const secret = "s".repeat(32);
    expect(verifyTelegramRequest(secret, secret)).toBe(true);
    expect(verifyTelegramRequest(secret, `${secret}x`)).toBe(false);
    expect(verifyTelegramRequest(secret, "t".repeat(32))).toBe(false);
    expect(verifyTelegramRequest(secret, null)).toBe(false);
  });
});

describe("answerUpdate", () => {
  const site = "https://dots.example";
  const opts = { site, botUsername: "DotsPayBot" };
  const SENDER = { id: 5000000002, is_bot: false, first_name: "Sam", username: "sam" };
  const group = { id: -1001234567890, type: "supergroup" };
  const pay = (text: string, over: Record<string, unknown> = {}): TelegramUpdate => ({
    message: {
      message_id: 42,
      chat: group,
      from: SENDER,
      text,
      entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }],
      reply_to_message: { message_id: 41, chat: group, from: { id: 123456789, is_bot: false, first_name: "Alice", username: "alice" }, text: "lunch?" },
      ...over,
    },
  });
  const said = (answer: ReturnType<typeof answerUpdate>) => (answer.kind === "reply" ? answer.text : answer.kind);

  it("answers /pay 10, sent as a reply in a group, with a private link filled in with who and how much", () => {
    expect(answerUpdate(pay("/pay 10 for lunch"), opts)).toEqual({
      kind: "private",
      to: 5000000002,
      text: "Pay @alice 10 USDC with Fazer. You confirm it on the site, with your limits and your passkey or password.",
      button: { text: "Pay with Fazer", url: `${site}/send?platform=telegram&to=123456789&amount=10` },
      otherwise: {
        chatId: -1001234567890,
        messageId: 42,
        text: "I can't message you yet. Start a chat with me, then send /pay again.",
        button: { text: "Start a chat with Fazer", url: "https://t.me/DotsPayBot?start=pay" },
      },
    });
    expect(answerUpdate(pay("/pay@dotspaybot 2.5"), opts)).toMatchObject({ kind: "private", button: { url: `${site}/send?platform=telegram&to=123456789&amount=2.5` } });
  });

  it("names someone without a username by their first name", () => {
    const reply = { message_id: 41, from: { id: 5000000001, is_bot: false, first_name: "Bea" }, text: "hi" };
    expect(answerUpdate(pay("/pay 3", { reply_to_message: reply }), opts)).toMatchObject({ kind: "private", text: expect.stringMatching(/^Pay Bea 3 USDC/) });
  });

  it("leaves other bots' commands and ordinary messages alone", () => {
    expect(answerUpdate(pay("/pay@OtherBot 10"), opts)).toEqual({ kind: "none" });
    expect(answerUpdate(pay("/tip 10"), opts)).toEqual({ kind: "none" });
    expect(answerUpdate(pay("hello", { entities: [] }), opts)).toEqual({ kind: "none" });
    expect(answerUpdate({}, opts)).toEqual({ kind: "none" });
  });

  it("explains itself, in place, when there's no one to pay or nothing to pay", () => {
    expect(said(answerUpdate(pay("/pay", {}), opts))).toMatch(/^Send \/pay with an amount/);
    expect(said(answerUpdate(pay("/pay 1.0000001"), opts))).toMatch(/^Send \/pay with an amount/);
    expect(said(answerUpdate(pay("/pay 10", { reply_to_message: undefined }), opts))).toBe("Reply to the message of the person you're paying, with /pay 10.");
    const topic = { message_id: 1, from: SENDER, forum_topic_created: { name: "Lunch" } };
    expect(said(answerUpdate(pay("/pay 10", { reply_to_message: topic }), opts))).toBe("Reply to the message of the person you're paying, with /pay 10.");
    expect(said(answerUpdate(pay("/pay 10", { chat: { id: 5000000002, type: "private" } }), opts))).toMatch(/^To pay someone, reply to their message/);
    expect(said(answerUpdate(pay("/start", { chat: { id: 5000000002, type: "private" } }), opts))).toMatch(/^To pay someone, reply to their message/);
  });

  it("refuses bots, Telegram's own account, channels, anonymous senders and paying yourself", () => {
    const reply = (from: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ reply_to_message: { message_id: 41, from, text: "hi", ...extra } });
    expect(said(answerUpdate(pay("/pay 10", reply({ id: 999, is_bot: true, first_name: "Bot" })), opts))).toBe("Bots can't claim a payment, so Fazer can't pay one.");
    expect(said(answerUpdate(pay("/pay 10", reply({ id: 777000, is_bot: false, first_name: "Telegram" })), opts))).toBe("Bots can't claim a payment, so Fazer can't pay one.");
    expect(said(answerUpdate(pay("/pay 10", reply({ id: 136817688, is_bot: true }, { sender_chat: { id: -100 } })), opts))).toBe(
      "That message was sent as a group or channel, so there's no one to pay.",
    );
    expect(said(answerUpdate(pay("/pay 10", { sender_chat: group, from: { id: 1087968824, is_bot: true } }), opts))).toBe(
      "Send /pay as yourself, not as the group or a channel.",
    );
    expect(said(answerUpdate(pay("/pay 10", reply({ ...SENDER })), opts))).toBe("You can't pay yourself.");
  });

  it("writes messages as plain text with one button, replying to the command where it answers in place", () => {
    expect(sendMessageBody(-100, "hi", { replyTo: 42, button: { text: "Go", url: "https://dots.example" } })).toEqual({
      chat_id: -100,
      text: "hi",
      link_preview_options: { is_disabled: true },
      reply_parameters: { message_id: 42, allow_sending_without_reply: true },
      reply_markup: { inline_keyboard: [[{ text: "Go", url: "https://dots.example" }]] },
    });
  });

  it("passes a web_app button through to the inline keyboard, in messages and photo captions", () => {
    const button = { text: "Open Fazer App", web_app: { url: "https://dots.example" } };
    expect(sendMessageBody(7, "hi", { button }).reply_markup).toEqual({ inline_keyboard: [[button]] });
    expect(sendPhotoBody(7, "https://dots.example/welcome.png", "hi", { button }).reply_markup).toEqual({
      inline_keyboard: [[button]],
    });
  });
});

describe("normalizeTelegramUsername", () => {
  it("strips one @, trims, and lowercases a valid username", () => {
    expect(normalizeTelegramUsername("@Alice_Dev")).toBe("alice_dev");
    expect(normalizeTelegramUsername("  @bob1  ")).toBe("bob1");
    expect(normalizeTelegramUsername("Carol9")).toBe("carol9");
  });
  it("rejects names that aren't Telegram usernames", () => {
    expect(normalizeTelegramUsername("abc")).toBeNull(); // too short (min 4)
    expect(normalizeTelegramUsername("1alice")).toBeNull(); // must start with a letter
    expect(normalizeTelegramUsername("ali ce")).toBeNull();
    expect(normalizeTelegramUsername("ali-ce")).toBeNull();
    expect(normalizeTelegramUsername("a".repeat(33))).toBeNull();
    expect(normalizeTelegramUsername("")).toBeNull();
    expect(normalizeTelegramUsername("@")).toBeNull();
  });
});

describe("telegramUsernameAccountId", () => {
  it("is deterministic, case-insensitive, and lands in [2^62, 2^63) as 19 digits", () => {
    const a = telegramUsernameAccountId("alice");
    expect(a).toBe(telegramUsernameAccountId("alice"));
    expect(a).toBe(telegramUsernameAccountId("@Alice"));
    expect(a).toMatch(/^[0-9]{19}$/);
    const n = BigInt(a);
    expect(n >= 1n << 62n).toBe(true);
    expect(n < 1n << 63n).toBe(true);
  });
  it("differs per username and throws on invalid usernames", () => {
    expect(telegramUsernameAccountId("alice")).not.toBe(telegramUsernameAccountId("bob1"));
    expect(() => telegramUsernameAccountId("ab")).toThrow();
  });
});

describe("isTelegramUsernameAccountId", () => {
  it("is false for real user IDs and true inside the reserved range", () => {
    expect(isTelegramUsernameAccountId("5513112588")).toBe(false);
    expect(isTelegramUsernameAccountId("777000")).toBe(false);
    expect(isTelegramUsernameAccountId(telegramUsernameAccountId("alice"))).toBe(true);
    expect(isTelegramUsernameAccountId((1n << 62n).toString())).toBe(true);
    expect(isTelegramUsernameAccountId(((1n << 63n) - 1n).toString())).toBe(true);
    expect(isTelegramUsernameAccountId((1n << 63n).toString())).toBe(false);
    expect(isTelegramUsernameAccountId("abc")).toBe(false);
  });
});

describe("verifiedTelegramUsername", () => {
  it("returns the proven username, or null when the identity only carries the ID", () => {
    expect(verifiedTelegramUsername("alice", "5513112588")).toBe("alice");
    expect(verifiedTelegramUsername("@Alice", "5513112588")).toBe("alice");
    expect(verifiedTelegramUsername("5513112588", "5513112588")).toBeNull();
    expect(verifiedTelegramUsername("ab", "5513112588")).toBeNull();
  });
});

describe("in-place message edits", () => {
  const EDIT = `POST https://api.telegram.org/bot${TOKEN}/editMessageText`;

  it("builds editMessageText and editMessageCaption bodies with keyboards", () => {
    const back = { text: "← Back", callback_data: "nav:home" };
    expect(editMessageBody(7, 42, "hi", { buttons: [[back]] })).toEqual({
      chat_id: 7,
      message_id: 42,
      text: "hi",
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [[back]] },
    });
    // Without buttons an edit still clears the keyboard, Telegram keeps the old one otherwise.
    expect(editCaptionBody(7, 42, "cap", { parseMode: "HTML" })).toEqual({
      chat_id: 7,
      message_id: 42,
      caption: "cap",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [] },
    });
  });

  it("treats 'message is not modified' as success, the card is already right, no duplicate, but fails other refusals", async () => {
    const same = fake({ [EDIT]: [400, { ok: false, error_code: 400, description: "Bad Request: message is not modified" }] });
    expect(await telegramEditMessageText(TOKEN, editMessageBody(7, 42, "hi"), same.fetchImpl)).toEqual({ sent: true, status: 400 });

    const refused = fake({ [EDIT]: [400, { ok: false, error_code: 400, description: "Bad Request: message can't be edited" }] });
    expect(await telegramEditMessageText(TOKEN, editMessageBody(7, 42, "hi"), refused.fetchImpl)).toEqual({ sent: false, status: 400 });
  });
});

describe("claimAccountsFor", () => {
  it("adds the pseudo account ID for a Telegram sign-in that proved a username", async () => {
    const { claimAccountsFor } = await import("./claim-sessions");
    const account = { platform: "telegram" as const, accountId: "5513112588", username: "alice", accountCreatedAt: null };
    const accounts = claimAccountsFor(account);
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toBe(account);
    expect(accounts[1]).toEqual({ ...account, accountId: telegramUsernameAccountId("alice") });
  });
  it("is just the account for an ID-only Telegram session, or another platform", async () => {
    const { claimAccountsFor } = await import("./claim-sessions");
    const idOnly = { platform: "telegram" as const, accountId: "5513112588", username: "5513112588" };
    expect(claimAccountsFor(idOnly)).toEqual([idOnly]);
    const x = { platform: "x" as const, accountId: "42", username: "jack" };
    expect(claimAccountsFor(x)).toEqual([x]);
  });
});
