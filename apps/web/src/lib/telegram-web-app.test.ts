import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyTelegramInitData } from "./telegram";
import {
  detectTelegramWebApp,
  encodeTmaSendStartParam,
  isTmaSendStartParamConsumed,
  markTmaSendStartParamConsumed,
  parseTmaSendStartParam,
  tmaExchangeCodeStartParam,
  tmaSendPathFromStartParam,
  tmaSendStartParamMatchesQuery,
  type TmaSendStartParamStorage,
} from "./telegram-web-app";

const BOT_TOKEN = "123456789:AAExamplEBotTokenForTestingPurposes12";

/** Builds an initData query string exactly as Telegram's clients do, signed for `botToken`. */
function makeInitData(fields: Record<string, string>, botToken = BOT_TOKEN): string {
  const dataCheckString = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

const now = () => new Date("2027-06-01T12:00:00Z");
const nowS = () => Math.floor(now().getTime() / 1000);

const USER = { id: 1087968824, first_name: "Ada", username: "ada_lovelace", language_code: "en" };

function validFields(extra: Record<string, string> = {}): Record<string, string> {
  return {
    auth_date: String(nowS()),
    chat_type: "sender",
    user: JSON.stringify(USER),
    ...extra,
  };
}

describe("verifyTelegramInitData", () => {
  it("accepts init data Telegram signed and returns the user's numeric ID", () => {
    const identity = verifyTelegramInitData(makeInitData(validFields()), { botToken: BOT_TOKEN, now: now() });
    expect(identity).toEqual({ id: "1087968824", username: "ada_lovelace" });
  });

  it("falls back to the ID as username when the user has none", () => {
    const fields = validFields({ user: JSON.stringify({ id: 777, first_name: "Bob" }) });
    expect(verifyTelegramInitData(makeInitData(fields), { botToken: BOT_TOKEN, now: now() })).toEqual({
      id: "777",
      username: "777",
    });
  });

  it("rejects a tampered field: the signature no longer matches", () => {
    const initData = makeInitData(validFields());
    const params = new URLSearchParams(initData);
    params.set("user", JSON.stringify({ ...USER, id: 999 }));
    expect(() => verifyTelegramInitData(params.toString(), { botToken: BOT_TOKEN, now: now() })).toThrow(/signature/);
  });

  it("rejects data signed for a different bot", () => {
    const initData = makeInitData(validFields(), "987654321:AAOtherBotTokenForTestingPurposes");
    expect(() => verifyTelegramInitData(initData, { botToken: BOT_TOKEN, now: now() })).toThrow(/signature/);
  });

  it("rejects a missing or malformed hash", () => {
    const params = new URLSearchParams(validFields());
    expect(() => verifyTelegramInitData(params.toString(), { botToken: BOT_TOKEN, now: now() })).toThrow(/hash/);
    params.set("hash", "not-hex");
    expect(() => verifyTelegramInitData(params.toString(), { botToken: BOT_TOKEN, now: now() })).toThrow(/hash/);
  });

  it("rejects auth_date older than 10 minutes or in the future", () => {
    const stale = makeInitData(validFields({ auth_date: String(nowS() - 10 * 60 - 1) }));
    expect(() => verifyTelegramInitData(stale, { botToken: BOT_TOKEN, now: now() })).toThrow(/expired/);
    const dayOld = makeInitData(validFields({ auth_date: String(nowS() - 24 * 60 * 60) }));
    expect(() => verifyTelegramInitData(dayOld, { botToken: BOT_TOKEN, now: now() })).toThrow(/expired/);
    const future = makeInitData(validFields({ auth_date: String(nowS() + 300) }));
    expect(() => verifyTelegramInitData(future, { botToken: BOT_TOKEN, now: now() })).toThrow(/expired/);
  });

  it("accepts auth_date at the 10-minute boundary", () => {
    const edge = makeInitData(validFields({ auth_date: String(nowS() - 10 * 60) }));
    expect(verifyTelegramInitData(edge, { botToken: BOT_TOKEN, now: now() }).id).toBe("1087968824");
  });

  it("rejects missing, malformed, or non-user user fields", () => {
    const noUser = validFields();
    delete noUser.user;
    expect(() => verifyTelegramInitData(makeInitData(noUser), { botToken: BOT_TOKEN, now: now() })).toThrow(/user/);
    expect(() =>
      verifyTelegramInitData(makeInitData(validFields({ user: "not json" })), { botToken: BOT_TOKEN, now: now() }),
    ).toThrow(/user/);
    expect(() =>
      verifyTelegramInitData(makeInitData(validFields({ user: JSON.stringify({ name: "no id" }) })), {
        botToken: BOT_TOKEN,
        now: now(),
      }),
    ).toThrow(/user ID/);
  });
});

describe("detectTelegramWebApp", () => {
  const webApp = {
    initData: "auth_date=1&hash=abc",
    initDataUnsafe: { start_param: "x", user: { id: 1 } },
    themeParams: { bg_color: "#ffffff" },
    ready() {},
    expand() {},
  };

  it("is null outside Telegram: no window, no Telegram object, or unsigned init data", () => {
    expect(detectTelegramWebApp(undefined)).toBeNull();
    expect(detectTelegramWebApp({})).toBeNull();
    expect(detectTelegramWebApp({ Telegram: {} })).toBeNull();
    expect(detectTelegramWebApp({ Telegram: { WebApp: { initData: "" } } })).toBeNull();
    expect(detectTelegramWebApp({ Telegram: { WebApp: "junk" } })).toBeNull();
  });

  it("returns the SDK object only when initData is a non-empty string", () => {
    expect(detectTelegramWebApp({ Telegram: { WebApp: webApp } })).toBe(webApp);
    expect(detectTelegramWebApp({ Telegram: { WebApp: { ...webApp, initData: 5 } } })).toBeNull();
  });
});

describe("tmaExchangeCodeStartParam", () => {
  const token = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ".slice(0, 43);

  it("reads the auth_<code> a finished Google handoff comes back with", () => {
    expect(token).toHaveLength(43);
    expect(tmaExchangeCodeStartParam(`auth_${token}`)).toBe(token);
  });

  it("ignores other start params and malformed tokens", () => {
    expect(tmaExchangeCodeStartParam("claim_1234567")).toBeNull();
    expect(tmaExchangeCodeStartParam("auth_short")).toBeNull();
    expect(tmaExchangeCodeStartParam(`auth_${token}extra`)).toBeNull();
    expect(tmaExchangeCodeStartParam("")).toBeNull();
    expect(tmaExchangeCodeStartParam(undefined)).toBeNull();
  });
});

describe("TMA send startapp deep links", () => {
  const evm = "0xE04c2ebe9d59Ba2E6D0cB07D802Fa9408429f56B";

  it("encodes empty, telegram, numeric ID, decimal amount, and EVM prefills", () => {
    expect(encodeTmaSendStartParam(null)).toBe("send");
    expect(encodeTmaSendStartParam({ kind: "telegram", recipient: "alice" })).toBe("send-tg-alice");
    expect(encodeTmaSendStartParam({ kind: "telegram", recipient: "@Alice", amount: "5" })).toBe("send-tg-alice-5");
    expect(encodeTmaSendStartParam({ kind: "telegram", recipient: "847291034", amount: "12.5" })).toBe("send-tg-847291034-12p5");
    expect(encodeTmaSendStartParam({ kind: "crypto", address: evm, amount: "25" })).toBe(`send-evm-${evm}-25`);
  });

  it("parses every encoded form strictly", () => {
    expect(parseTmaSendStartParam("send")).toBe("empty");
    expect(parseTmaSendStartParam("send-tg-alice")).toEqual({ kind: "telegram", recipient: "alice" });
    expect(parseTmaSendStartParam("send-tg-alice-5")).toEqual({ kind: "telegram", recipient: "alice", amount: "5" });
    expect(parseTmaSendStartParam("send-tg-847291034-12p5")).toEqual({ kind: "telegram", recipient: "847291034", amount: "12.5" });
    expect(parseTmaSendStartParam(`send-evm-${evm}-25`)).toEqual({ kind: "crypto", address: evm, amount: "25" });
  });

  it("rejects auth handoffs, malformed recipients, addresses, and amounts", () => {
    expect(parseTmaSendStartParam(undefined)).toBeNull();
    expect(parseTmaSendStartParam("auth_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ")).toBeNull();
    expect(parseTmaSendStartParam("send-tg-no")).toBeNull();
    expect(parseTmaSendStartParam("send-tg-alice-0")).toBeNull();
    expect(parseTmaSendStartParam("send-tg-alice--5")).toBeNull();
    expect(parseTmaSendStartParam("send-tg-alice-1p1234567")).toBeNull();
    expect(parseTmaSendStartParam("send-evm-0x1234")).toBeNull();
    expect(parseTmaSendStartParam("send-evm-not-an-address-25")).toBeNull();
    expect(parseTmaSendStartParam("send-other")).toBeNull();
  });

  it("builds the in-TMA send path with telegram or crypto prefill", () => {
    expect(tmaSendPathFromStartParam("send")).toBe("/tma/send?source=tg_startapp");
    expect(tmaSendPathFromStartParam("send-tg-alice-5")).toBe(
      "/tma/send?source=tg_startapp&platform=telegram&to=alice&amount=5",
    );
    expect(tmaSendPathFromStartParam(`send-evm-${evm}-25`)).toBe(
      `/tma/send?source=tg_startapp&chain=arc&address=${evm}&amount=25`,
    );
    expect(tmaSendPathFromStartParam("auth_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ")).toBeNull();
  });

  it("matches the exact prefill a start param encodes, ignoring only the source marker", () => {
    expect(tmaSendStartParamMatchesQuery(
      "send-tg-847291034-12p5",
      new URLSearchParams("source=tg_bot&platform=telegram&to=847291034&amount=12.5"),
    )).toBe(true);
    expect(tmaSendStartParamMatchesQuery(
      "send-tg-847291034-12p5",
      new URLSearchParams("source=tg_startapp&platform=telegram&to=847291034&amount=12.4"),
    )).toBe(false);
    expect(tmaSendStartParamMatchesQuery("send", new URLSearchParams("source=tg_startapp"))).toBe(true);
    expect(tmaSendStartParamMatchesQuery("send", new URLSearchParams("source=tg_startapp&to=alice"))).toBe(false);
    expect(tmaSendStartParamMatchesQuery("auth_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ", new URLSearchParams())).toBe(false);
  });

  it("marks one exact send start param consumed inside session storage only", () => {
    const data = new Map<string, string>();
    const storage: TmaSendStartParamStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => void data.set(key, value),
    };
    const start = "send-tg-alice-5";
    expect(isTmaSendStartParamConsumed(start, storage)).toBe(false);
    expect(markTmaSendStartParamConsumed(start, storage)).toBe(true);
    expect(isTmaSendStartParamConsumed(start, storage)).toBe(true);
    expect(isTmaSendStartParamConsumed("send-tg-alice-6", storage)).toBe(false);
    expect(markTmaSendStartParamConsumed("auth_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ", storage)).toBe(false);
    expect(isTmaSendStartParamConsumed(start, null)).toBe(false);
  });
});
