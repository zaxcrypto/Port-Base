import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { identities, payments, profiles, telegramBotSessions } from "@/db/schema";
import {
  botIdFromToken,
  extractForwardedUser,
  parseSendCommandAmount,
  parseTelegramCommand,
  telegramUsernameAccountId,
  telegramWidgetOAuthProvider,
  verifyTelegramWidgetAuth,
} from "./telegram";
import {
  claimPasswordVerifiedUntil,
  claimTelegramWebhookUpdate,
  handleTelegramWebhookUpdate,
  isActionableTelegramUpdate,
  parseTelegramClaimCallback,
  parseTelegramSendArgs,
  telegramClaimAccountIds,
  validateClaimDestinationAddress,
} from "./telegram-bot";
import type { Database } from "@/db/client";
import type { AccountLookup } from "./account-lookup";

const createPaymentMock = vi.fn();
const claimSignerMock = vi.fn(async (...args: unknown[]) => ({
  address: (args[0] === "mainnet" ? "0x1111111111111111111111111111111111111111" : "0x2222222222222222222222222222222222222222") as `0x${string}`,
}));
const ensureWalletMock = vi.fn(async (...args: unknown[]) => {
  void args;
  return { id: "w1", address: "0x3333333333333333333333333333333333333333" as `0x${string}` };
});
const requestClaimMock = vi.fn();
const verifyClaimPasswordMock = vi.fn();
const listClaimableMock = vi.fn();
const findDotsRecipientMock = vi.fn();
const getSettingsMock = vi.fn();

vi.mock("@/lib/payments", () => ({
  createPayment: (...args: unknown[]) => createPaymentMock(...args),
}));
vi.mock("@/lib/claims", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/claims")>();
  return {
    ...actual,
    listClaimableEnriched: (...args: unknown[]) => listClaimableMock(...args),
    requestClaim: (...args: unknown[]) => requestClaimMock(...args),
    verifyClaimPassword: (...args: unknown[]) => verifyClaimPasswordMock(...args),
  };
});
vi.mock("@/lib/claim-bridge", () => ({
  processAndSyncPayment: vi.fn(async () => {}),
  submitAndSettleClaim: vi.fn(async () => {}),
  nudgePendingDeposits: vi.fn(async () => {}),
  nudgeClaimSettlement: vi.fn(async () => {}),
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/hot-keys", () => ({
  claimSignerAccount: (...args: unknown[]) => claimSignerMock(...args),
}));
vi.mock("@/lib/wallets", () => ({
  ensureWallet: (...args: unknown[]) => ensureWalletMock(...args),
  readUsdcBalance: vi.fn(async () => "0"),
}));
vi.mock("@/lib/recipients", () => ({
  findDotsRecipient: (...args: unknown[]) => findDotsRecipientMock(...args),
}));
vi.mock("@/lib/settings", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/settings")>();
  return { ...mod, getSettings: (...args: unknown[]) => getSettingsMock(...args) };
});
vi.mock("@/lib/arc-quota", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/arc-quota")>();
  return {
    ...mod,
    reserveArcDailySlot: vi.fn(async () => ({ sponsored: true, dayUtc: "2027-01-02" })),
    releaseArcDailySlot: vi.fn(async () => {}),
    getArcDailyQuota: vi.fn(async () => ({ limit: 5, used: 0, remaining: 5 })),
  };
});

describe("Telegram bot command & guardrail helpers", () => {
  it("parses /send and /pay commands cleanly, with or without bot mention", () => {
    expect(
      parseTelegramCommand(
        {
          text: "/send 10 usdc",
          entities: [{ type: "bot_command", offset: 0, length: 5 }],
        },
        "FazerPayBot",
      ),
    ).toEqual({ command: "send", args: "10 usdc" });

    expect(
      parseTelegramCommand(
        {
          text: "/pay@fazerpaybot 5.25",
          entities: [{ type: "bot_command", offset: 0, length: 16 }],
        },
        "FazerPayBot",
      ),
    ).toEqual({ command: "pay", args: "5.25" });

    expect(
      parseTelegramCommand(
        {
          text: "/send@OtherBot 10",
          entities: [{ type: "bot_command", offset: 0, length: 14 }],
        },
        "FazerPayBot",
      ),
    ).toBeNull();
  });

  it("parses USDC amounts and rejects non-USDC tickers", () => {
    expect(parseSendCommandAmount("10")).toBe("10");
    expect(parseSendCommandAmount("10 usdc")).toBe("10");
    expect(parseSendCommandAmount("$12.50 USDC for lunch")).toBe("12.50");
    expect(parseSendCommandAmount("10 eth")).toBeNull();
    expect(parseSendCommandAmount("10 sol")).toBeNull();
    expect(parseSendCommandAmount("0")).toBeNull();
  });

  it("deduplicates webhook update_id deliveries idempotently", async () => {
    const seen = new Set<bigint>();
    const fakeDb = {
      insert: () => ({
        values: ({ updateId }: { updateId: bigint }) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              if (seen.has(updateId)) return [];
              seen.add(updateId);
              return [{ updateId }];
            },
          }),
        }),
      }),
    } as unknown as Database;

    expect(await claimTelegramWebhookUpdate(fakeDb, 1001n)).toBe(true);
    expect(await claimTelegramWebhookUpdate(fakeDb, 1001n)).toBe(false);
    expect(await claimTelegramWebhookUpdate(fakeDb, 1002n)).toBe(true);
  });

  it("parses DM claim callbacks and validates EVM/Solana claim addresses strictly", () => {
    const id = "11111111-2222-4333-8444-555555555555";
    expect(parseTelegramClaimCallback(`clm:fazer:${id}`)).toEqual({ kind: "fazer", paymentId: id });
    expect(parseTelegramClaimCallback(`clm:ext:${id}`)).toEqual({ kind: "ext", paymentId: id });
    expect(parseTelegramClaimCallback(`clm:ch:base:${id}`)).toEqual({ kind: "chain", chain: "base", paymentId: id });
    expect(parseTelegramClaimCallback("clm:cancel")).toEqual({ kind: "cancel" });
    expect(parseTelegramClaimCallback(`clm:ch:unknown:${id}`)).toBeNull();

    expect(validateClaimDestinationAddress("arc", "0x0000000000000000000000000000000000000000").ok).toBe(false);
    expect(validateClaimDestinationAddress("arc", "not-an-address").ok).toBe(false);
    expect(validateClaimDestinationAddress("base", "0xe04c2ebe9d59ba2e6d0cb07d802fa9408429f56b")).toEqual({
      ok: true,
      normalized: "0xE04c2ebe9d59Ba2E6D0cB07D802Fa9408429f56B",
    });
    expect(validateClaimDestinationAddress("solana", "11111111111111111111111111111111")).toEqual({
      ok: true,
      normalized: "11111111111111111111111111111111",
    });
    expect(validateClaimDestinationAddress("solana", "0xe04c2ebe9d59ba2e6d0cb07d802fa9408429f56b").ok).toBe(false);
  });

  it("extracts bot ID from token and forwarded sender from legacy or Bot API 7 messages", () => {
    expect(botIdFromToken("847291034:AAH-fake_secret_token_0123456789")).toBe("847291034");
    expect(extractForwardedUser({ forward_from: { id: 555111222, first_name: "Bob", username: "bob", is_bot: false } })).toEqual({
      id: "555111222",
      username: "bob",
      name: "Bob",
      isBot: false,
    });
    expect(
      extractForwardedUser({
        forward_origin: { type: "user", sender_user: { id: 777000, first_name: "Telegram", is_bot: false } },
      }),
    ).toEqual({
      id: "777000",
      username: null,
      name: "Telegram",
      isBot: true,
    });
  });

  it("builds standard Telegram Login Widget URLs with origin and verifies HMAC-SHA256 tgAuthResult", async () => {
    const botToken = "9160761359:AAH-fake_token_for_tests_only_0123456789";
    const now = new Date("2026-11-23T06:00:00.000Z");
    const consumed: string[] = [];
    const provider = telegramWidgetOAuthProvider({
      botToken,
      site: "https://million-d.vercel.app",
      now: () => now,
      consumeProof: async (digest) => {
        consumed.push(digest);
        return true;
      },
    });

    const authUrl = new URL(provider.authorizeUrl({ state: "link:abc123", challenge: "unused" }));
    expect(authUrl.origin + authUrl.pathname).toBe("https://oauth.telegram.org/auth");
    expect(authUrl.searchParams.get("bot_id")).toBe("9160761359");
    expect(authUrl.searchParams.get("origin")).toBe("https://million-d.vercel.app");
    expect(authUrl.searchParams.get("request_access")).toBe("write");
    expect(authUrl.searchParams.get("return_to")).toBe("https://million-d.vercel.app/telegram/callback?state=link%3Aabc123");

    const fields = {
      auth_date: Math.floor(now.getTime() / 1000) - 30,
      first_name: "Zax",
      id: 847291034,
      username: "zax_crypto",
    };
    const dataCheck = Object.keys(fields)
      .sort()
      .map((k) => `${k}=${fields[k as keyof typeof fields]}`)
      .join("\n");
    const secret = createHash("sha256").update(botToken).digest();
    const hash = createHmac("sha256", secret).update(dataCheck).digest("hex");
    const tgAuthResult = Buffer.from(JSON.stringify({ ...fields, hash })).toString("base64");

    expect(verifyTelegramWidgetAuth(tgAuthResult, { botToken, now })).toEqual({
      id: "847291034",
      username: "zax_crypto",
      authDate: fields.auth_date,
    });

    // Tampered hash fails closed
    const tampered = Buffer.from(JSON.stringify({ ...fields, hash: "0".repeat(64) })).toString("base64");
    expect(() => verifyTelegramWidgetAuth(tampered, { botToken, now })).toThrow(/signature/);

    // Stale auth_date (> 10 minutes old) fails closed
    const staleDate = new Date(now.getTime() + 15 * 60 * 1000);
    expect(() => verifyTelegramWidgetAuth(tgAuthResult, { botToken, now: staleDate })).toThrow(/expired/);
  });

  it("burns the widget proof during exchange and rejects its replay, even inside the validity window", async () => {
    const botToken = "9160761359:AAH-fake_token_for_tests_only_0123456789";
    const now = new Date("2026-11-23T06:00:00.000Z");
    const burned = new Set<string>();
    const provider = telegramWidgetOAuthProvider({
      botToken,
      site: "https://million-d.vercel.app",
      now: () => now,
      consumeProof: async (digest, expiresAt) => {
        // The row must die with the proof itself: auth_date + 10 minutes, nothing longer.
        expect(expiresAt.getTime()).toBe((Math.floor(now.getTime() / 1000) - 30 + 600) * 1000);
        if (burned.has(digest)) return false;
        burned.add(digest);
        return true;
      },
    });

    const fields = {
      auth_date: Math.floor(now.getTime() / 1000) - 30,
      first_name: "Zax",
      id: 847291034,
      username: "zax_crypto",
    };
    const dataCheck = Object.keys(fields)
      .sort()
      .map((k) => `${k}=${fields[k as keyof typeof fields]}`)
      .join("\n");
    const secret = createHash("sha256").update(botToken).digest();
    const hash = createHmac("sha256", secret).update(dataCheck).digest("hex");
    const tgAuthResult = Buffer.from(JSON.stringify({ ...fields, hash })).toString("base64");

    // First presentation succeeds and burns the proof.
    const identity = await provider.exchange({ code: tgAuthResult, verifier: "unused" });
    expect(identity.id).toBe("847291034");
    expect(burned.size).toBe(1);

    // The exact same payload can never prove anything again, even one second later.
    await expect(provider.exchange({ code: tgAuthResult, verifier: "unused" })).rejects.toThrow(/already used/);
  });
});

type SentBody = {
  chat_id: number | string;
  text: string;
  /** Set when the message rewrote an existing one (single-message navigation). */
  message_id?: number;
  edited?: boolean;
  reply_markup?: {
    inline_keyboard?: { text: string; callback_data?: string; url?: string; web_app?: { url: string } }[][];
    keyboard?: { text: string; request_users?: Record<string, unknown> }[][];
    resize_keyboard?: boolean;
    one_time_keyboard?: boolean;
    remove_keyboard?: boolean;
  };
};

function mkFakeDb(
  sessions: Map<string, { state: string; payload: Record<string, unknown>; expiresAt: Date }>,
  tableRows: Map<unknown, unknown[]>,
) {
  const thenable = (rows: unknown[]) => {
    const p = Promise.resolve(rows) as Promise<unknown[]> & Record<string, unknown>;
    p.where = () => p;
    p.limit = async (n: number) => rows.slice(0, n);
    p.orderBy = () => p;
    p.groupBy = () => p;
    p.leftJoin = () => p;
    p.innerJoin = () => p;
    return p;
  };
  const dbObj = {
    insert: () => ({
      values: (vals: Record<string, unknown>) => ({
        onConflictDoNothing: () => ({ returning: async () => [{ updateId: vals.updateId }] }),
        onConflictDoUpdate: () => {
          if ("telegramUserId" in vals) {
            sessions.set(String(vals.telegramUserId), {
              state: String(vals.state),
              payload: vals.payload as Record<string, unknown>,
              expiresAt: vals.expiresAt as Date,
            });
          }
          return { returning: async () => [{ count: 1 }] };
        },
        returning: async () => [{ ...vals }],
      }),
    }),
    select: () => ({
      from: (tbl: unknown) =>
        thenable(tbl === telegramBotSessions ? [...sessions.values()] : (tableRows.get(tbl) ?? [])),
    }),
    update: () => ({ set: () => ({ where: async () => ({ returning: async () => [] }) }) }),
    delete: () => ({ where: async () => { sessions.clear(); } }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(dbObj),
  };
  return dbObj as unknown as Database;
}

const NOW = new Date("2027-01-02T12:00:00.000Z");

function mkRt(over: Partial<Record<string, unknown>> = {}) {
  const sessions = new Map<string, { state: string; payload: Record<string, unknown>; expiresAt: Date }>();
  const sent: SentBody[] = [];
  const tableRows = new Map<unknown, unknown[]>();
  const sendMessage = vi.fn(async (_t: string, body: SentBody) => {
    sent.push(body);
    return { sent: true, status: 200 };
  });
  const sendPhoto = vi.fn(async (_t: string, body: SentBody & { caption?: string; photo?: string }) => {
    sent.push({ ...body, text: body.caption ?? body.text });
    return { sent: true, status: 200, messageId: 7 };
  });
  const editMessage = vi.fn(async (_t: string, body: SentBody) => {
    sent.push({ ...body, edited: true });
    return { sent: true, status: 200 };
  });
  const editCaption = vi.fn(async (_t: string, body: SentBody & { caption?: string }) => {
    sent.push({ ...body, text: body.caption ?? body.text, edited: true });
    return { sent: true, status: 200 };
  });
  const deleteMessage = vi.fn(async () => ({ deleted: true, status: 200 }));
  const rt = {
    db: mkFakeDb(sessions, tableRows),
    botToken: "999888777:AAH-fake_token_for_tests_only_0123456789",
    botUsername: "Usefazer_Bot",
    site: "https://million-d.vercel.app",
    now: () => NOW,
    sendPhoto,
    editMessage,
    editCaption,
    sendMessage,
    deleteMessage,
    ...over,
  };
  return { rt, sessions, sent, tableRows, sendMessage, sendPhoto, editMessage, editCaption, deleteMessage };
}

const dmMsg = (id: number, text: string, from: Record<string, unknown> = {}) => ({
  update_id: id,
  message: {
    message_id: id,
    date: Math.floor(NOW.getTime() / 1000),
    chat: { id: 500000001, type: "private" as const },
    from: { id: 500000001, first_name: "Sam", is_bot: false, ...from },
    text,
    entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }],
  },
});
const dmText = (id: number, text: string, from: Record<string, unknown> = {}) => ({
  update_id: id,
  message: {
    message_id: id,
    date: Math.floor(NOW.getTime() / 1000),
    chat: { id: 500000001, type: "private" as const },
    from: { id: 500000001, first_name: "Sam", is_bot: false, ...from },
    text,
  },
});
const groupMsg = (
  id: number,
  text: string,
  msg: Record<string, unknown> = {},
  from: Record<string, unknown> = {},
) => ({
  update_id: id,
  message: {
    message_id: id,
    date: Math.floor(NOW.getTime() / 1000),
    chat: { id: -1001, type: "supergroup" as const },
    from: { id: 500000001, first_name: "Sam", is_bot: false, ...from },
    text,
    entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }],
    ...msg,
  },
});
const cb = (id: number, data: string, from: Record<string, unknown> = {}, msg: Record<string, unknown> = {}) => ({
  update_id: id,
  callback_query: {
    id: `cb${id}`,
    data,
    from: { id: 500000001, first_name: "Sam", is_bot: false, ...from },
    message: { message_id: 1, chat: { id: 500000001, type: "private" as const }, ...msg },
  },
});

describe("Telegram @username sends, #codes and protected claims", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://million-d.vercel.app");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "google");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    vi.stubEnv("ESCROW_ADDRESS", "0x00000000000000000000000000000000000e5c20");
    vi.stubEnv("CLAIM_SIGNER_PRIVATE_KEY", `0x${"ab".repeat(32)}`);
    vi.stubEnv("ESCROW_DEPLOY_BLOCK", "1");
    vi.stubEnv("ESCROW_TESTNET_ADDRESS", "0x00000000000000000000000000000000000e5c20");
    vi.stubEnv("ESCROW_TESTNET_CLAIM_SIGNER_PRIVATE_KEY", `0x${"ab".repeat(32)}`);
    vi.stubEnv("ESCROW_TESTNET_DEPLOY_BLOCK", "1");
    vi.stubEnv("RELAYER_TESTNET_WALLET_ID", "relayer-testnet-wallet");
    vi.stubEnv("CLAIM_LINK_SECRET", "claim-link-secret-for-tests-0123456789");
    createPaymentMock.mockReset();
    requestClaimMock.mockReset();
    verifyClaimPasswordMock.mockReset();
    listClaimableMock.mockReset();
    findDotsRecipientMock.mockReset();
    getSettingsMock.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("derives claim account ids from the numeric id plus the current username pseudo id", () => {
    expect(telegramClaimAccountIds({ id: 5513112588, username: "Sam_X" })).toEqual([
      "5513112588",
      telegramUsernameAccountId("sam_x"),
    ]);
    expect(telegramClaimAccountIds({ id: 5513112588 })).toEqual(["5513112588"]);
    expect(telegramClaimAccountIds({ id: 5513112588, username: "777000" })).toEqual(["5513112588"]);
    expect(telegramClaimAccountIds(undefined)).toEqual([]);
  });

  it("parses claim list and pick callbacks", () => {
    expect(parseTelegramClaimCallback("clm:list:pub")).toEqual({ kind: "list", which: "pub" });
    expect(parseTelegramClaimCallback("clm:list:priv")).toEqual({ kind: "list", which: "priv" });
    expect(parseTelegramClaimCallback("clm:pick:1234567")).toEqual({ kind: "pick", code: "1234567" });
    expect(parseTelegramClaimCallback("clm:pick:12345678")).toEqual({ kind: "pick", code: "12345678" });
    expect(parseTelegramClaimCallback("clm:pick:abc")).toBeNull();
    expect(parseTelegramClaimCallback("clm:list:x")).toBeNull();
    expect("clm:pick:12345678".length).toBeLessThanOrEqual(64);
  });

  it("expires the verified-password window per payment", () => {
    const payload = { paymentId: "p1", verifiedUntil: NOW.getTime() + 60_000 };
    expect(claimPasswordVerifiedUntil(payload, "p1", NOW)).toBe(payload.verifiedUntil);
    expect(claimPasswordVerifiedUntil(payload, "p2", NOW)).toBeNull();
    expect(claimPasswordVerifiedUntil(payload, "p1", new Date(NOW.getTime() + 61_000))).toBeNull();
  });

  it("DM /send, /pay, group /send, and legacy snd:ok callbacks NEVER debit and only open the Send mini app", async () => {
    const { rt, sessions, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4001, "/send @alice 10"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4002, "/pay 847291034 25"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4005, "/send 0xE04c2ebe9d59Ba2E6D0cB07D802Fa9408429f56B 25"));
    await handleTelegramWebhookUpdate(rt as never, cb(4003, "snd:ok"));
    await handleTelegramWebhookUpdate(rt as never, {
      update_id: 4004,
      message: {
        message_id: 4004,
        date: Math.floor(NOW.getTime() / 1000),
        chat: { id: -1001, type: "supergroup" as const },
        from: { id: 500000001, first_name: "Sam", is_bot: false },
        text: "/send @alice 5",
        entities: [{ type: "bot_command", offset: 0, length: 5 }],
      },
    });

    expect(createPaymentMock).not.toHaveBeenCalled();
    expect(sessions.get("500000001")).toBeUndefined();
    expect(sent).toHaveLength(5);

    const dmAlice = sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0];
    expect(dmAlice?.text).toBe("Open Fazer to Send");
    expect(dmAlice?.url).toBeUndefined();
    expect(dmAlice?.web_app?.url).toBe(
      "https://million-d.vercel.app/tma/send?source=tg_bot&platform=telegram&to=alice&amount=10",
    );

    const dmNumeric = sent[1]?.reply_markup?.inline_keyboard?.[0]?.[0];
    expect(dmNumeric?.url).toBeUndefined();
    expect(dmNumeric?.web_app?.url).toBe(
      "https://million-d.vercel.app/tma/send?source=tg_bot&platform=telegram&to=847291034&amount=25",
    );

    const dmCrypto = sent[2]?.reply_markup?.inline_keyboard?.[0]?.[0];
    expect(dmCrypto?.url).toBeUndefined();
    expect(dmCrypto?.web_app?.url).toBe(
      "https://million-d.vercel.app/tma/send?source=tg_bot&chain=arc&address=0xE04c2ebe9d59Ba2E6D0cB07D802Fa9408429f56B&amount=25",
    );

    const legacy = sent[3]?.reply_markup?.inline_keyboard?.[0]?.[0];
    expect(legacy?.url).toBeUndefined();
    expect(legacy?.web_app?.url).toBe("https://million-d.vercel.app/tma/send?source=tg_bot");

    const group = sent[4]?.reply_markup?.inline_keyboard?.[0]?.[0];
    expect(group?.web_app).toBeUndefined();
    expect(group?.url).toBe("https://t.me/Usefazer_Bot?startapp=send-tg-alice-5");
    expect(group?.url).not.toContain("million-d.vercel.app/send");
  });

  it("invalid /send arguments open an unprefilled mini app button and never debit", async () => {
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4101, "/send @alice 0"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4102, "/send @alice -5"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4103, "/send @alice 10 eth"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4104, "/send not@valid 10"));

    expect(createPaymentMock).not.toHaveBeenCalled();
    expect(sent).toHaveLength(4);
    for (const msg of sent) {
      expect(msg.text).toContain("Use /send @username 10 or /send 10 @username. Nothing is sent from chat.");
      const btn = msg.reply_markup?.inline_keyboard?.[0]?.[0];
      expect(btn?.url).toBeUndefined();
      expect(btn?.web_app?.url).toBe("https://million-d.vercel.app/tma/send?source=tg_bot");
    }
  });

  it("group invalid /send arguments use the either-order usage copy and never debit", async () => {
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4105, "/send @alice 10 eth"));

    expect(createPaymentMock).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe("Use /send @username 10 or /send 10 @username. Nothing is sent from chat.");
    expect(sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe("https://t.me/Usefazer_Bot?startapp=send");
  });

  it("group /pay replies bind the permanent numeric ID while the username survives as a display hint only", async () => {
    const { rt, sent } = mkRt();
    const replyToAlice = {
      reply_to_message: {
        message_id: 77,
        from: { id: 847291034, first_name: "Alice", is_bot: false, username: "alice" },
      },
    };
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4111, "/pay 5", replyToAlice));
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4112, "/send", replyToAlice));

    expect(createPaymentMock).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
    // The prompt still reads naturally, but the link itself binds the immutable numeric ID:
    // a recycled @alice can never drag the payment to its new holder.
    expect(sent[0]?.text).toContain("Send 5 USDC to @alice securely inside Fazer.");
    expect(sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe(
      "https://t.me/Usefazer_Bot?startapp=send-tg-847291034-5",
    );
    expect(sent[1]?.text).toContain("Send USDC to @alice securely inside Fazer.");
    expect(sent[1]?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe(
      "https://t.me/Usefazer_Bot?startapp=send-tg-847291034",
    );
  });

  it("group /pay replies to Telegram service accounts carry no recipient and show usage", async () => {
    const { rt, sent } = mkRt();
    for (const serviceId of [777000, 1087968824]) {
      await handleTelegramWebhookUpdate(rt as never, groupMsg(4141 + serviceId % 100, "/pay 5", {
        reply_to_message: {
          message_id: 81,
          from: { id: serviceId, first_name: "Service", is_bot: false },
        },
      }));
    }

    expect(createPaymentMock).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
    for (const msg of sent) {
      expect(msg?.text).toBe("Use /send @username 10 or /send 10 @username. Nothing is sent from chat.");
    }
  });

  it("group /pay replies fall back to the replied-to numeric Telegram user ID", async () => {
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4121, "/pay 7.5", {
      reply_to_message: {
        message_id: 78,
        from: { id: 847291034, first_name: "Alice", is_bot: false },
      },
    }));

    expect(createPaymentMock).not.toHaveBeenCalled();
    expect(sent[0]?.text).toContain("Send 7.5 USDC to user 847291034 securely inside Fazer.");
    expect(sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe(
      "https://t.me/Usefazer_Bot?startapp=send-tg-847291034-7p5",
    );
  });

  it("group /pay replies reject bots and self-payments without opening a send sheet", async () => {
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4131, "/pay 5", {
      reply_to_message: {
        message_id: 79,
        from: { id: 999888777, first_name: "Bot", is_bot: true, username: "somebot" },
      },
    }));
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4132, "/send", {
      reply_to_message: {
        message_id: 80,
        from: { id: 500000001, first_name: "Sam", is_bot: false, username: "sam" },
      },
    }));

    expect(createPaymentMock).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
    expect(sent[0]?.text).toBe("You can't pay a bot.");
    expect(sent[0]?.reply_markup).toBeUndefined();
    expect(sent[1]?.text).toBe("You can't pay yourself.");
    expect(sent[1]?.reply_markup).toBeUndefined();
  });

  it("an explicit group recipient wins over the replied-to user", async () => {
    const { rt, sent } = mkRt();
    const replyToAlice = {
      reply_to_message: {
        message_id: 81,
        from: { id: 847291034, first_name: "Alice", is_bot: false, username: "alice" },
      },
    };
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4141, "/send @carol 12", replyToAlice));
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4142, "/send 12 @carol", replyToAlice));
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4143, "/send 847291034", replyToAlice));

    expect(createPaymentMock).not.toHaveBeenCalled();
    expect(sent).toHaveLength(3);
    for (const msg of sent.slice(0, 2)) {
      expect(msg.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe(
        "https://t.me/Usefazer_Bot?startapp=send-tg-carol-12",
      );
      expect(msg.reply_markup?.inline_keyboard?.[0]?.[0]?.url).not.toContain("alice");
    }
    expect(sent[2]?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe(
      "https://t.me/Usefazer_Bot?startapp=send-tg-847291034",
    );
  });

  it("group commands match only this bot's suffixed commands and ignore other bots", async () => {
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4151, "/send@Usefazer_Bot @alice 5"));
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4152, "/send@OtherBot @alice 5"));
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4153, "/pay@usefazer_bot 6 @alice"));

    expect(createPaymentMock).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
    expect(sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe(
      "https://t.me/Usefazer_Bot?startapp=send-tg-alice-5",
    );
    expect(sent[1]?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe(
      "https://t.me/Usefazer_Bot?startapp=send-tg-alice-6",
    );
  });

  it("parses optional dollar prefixes and trailing usdc while rejecting wrong units", () => {
    expect(parseTelegramSendArgs("@alice 5")).toEqual({ ok: true, prefill: { kind: "telegram", recipient: "alice", amount: "5" } });
    expect(parseTelegramSendArgs("@alice 5 usdc")).toEqual({ ok: true, prefill: { kind: "telegram", recipient: "alice", amount: "5" } });
    expect(parseTelegramSendArgs("@alice $5")).toEqual({ ok: true, prefill: { kind: "telegram", recipient: "alice", amount: "5" } });
    expect(parseTelegramSendArgs("847291034 10")).toEqual({ ok: true, prefill: { kind: "telegram", recipient: "847291034", amount: "10" } });
    expect(parseTelegramSendArgs("0xE04c2ebe9d59Ba2E6D0cB07D802Fa9408429f56B 25")).toEqual({
      ok: true,
      prefill: { kind: "crypto", address: "0xE04c2ebe9d59Ba2E6D0cB07D802Fa9408429f56B", amount: "25" },
    });
    expect(parseTelegramSendArgs("@alice 0").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice -5").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice 10 eth").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice 10 sol").ok).toBe(false);
    expect(parseTelegramSendArgs("not@valid 10").ok).toBe(false);
  });

  it("parses amount-first and recipient-first orders identically", () => {
    const alice = { ok: true, prefill: { kind: "telegram", recipient: "alice", amount: "10" } };
    expect(parseTelegramSendArgs("@alice 10")).toEqual(alice);
    expect(parseTelegramSendArgs("10 @alice")).toEqual(alice);

    const decimal = { ok: true, prefill: { kind: "telegram", recipient: "alice", amount: "10.5" } };
    expect(parseTelegramSendArgs("@alice 10.5")).toEqual(decimal);
    expect(parseTelegramSendArgs("10.5 @alice")).toEqual(decimal);
    expect(parseTelegramSendArgs("$10.5 @alice")).toEqual(decimal);

    const address = "0xE04c2ebe9d59Ba2E6D0cB07D802Fa9408429f56B";
    const crypto = { ok: true, prefill: { kind: "crypto", address, amount: "25" } };
    expect(parseTelegramSendArgs(`${address} 25`)).toEqual(crypto);
    expect(parseTelegramSendArgs(`25 ${address}`)).toEqual(crypto);

    const numeric = { ok: true, prefill: { kind: "telegram", recipient: "847291034", amount: "10" } };
    expect(parseTelegramSendArgs("847291034 10")).toEqual(numeric);
    expect(parseTelegramSendArgs("10 847291034")).toEqual(numeric);
  });

  it("accepts the usdc suffix after either argument order and rejects misplaced or wrong units", () => {
    const alice = { ok: true, prefill: { kind: "telegram", recipient: "alice", amount: "5" } };
    expect(parseTelegramSendArgs("@alice 5 usdc")).toEqual(alice);
    expect(parseTelegramSendArgs("5 @alice USDC")).toEqual(alice);
    expect(parseTelegramSendArgs("@alice usdc 5").ok).toBe(false);
    expect(parseTelegramSendArgs("usdc @alice 5").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice 5 eth").ok).toBe(false);
    expect(parseTelegramSendArgs("5 @alice sol").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice 5 usdt").ok).toBe(false);
  });

  it("parses recipient-only forms and rejects bare amounts, ambiguity, bad amounts, and extra tokens", () => {
    expect(parseTelegramSendArgs("")).toEqual({ ok: true, prefill: null });
    expect(parseTelegramSendArgs("@alice")).toEqual({ ok: true, prefill: { kind: "telegram", recipient: "alice" } });
    expect(parseTelegramSendArgs("0xE04c2ebe9d59Ba2E6D0cB07D802Fa9408429f56B")).toEqual({
      ok: true,
      prefill: { kind: "crypto", address: "0xE04c2ebe9d59Ba2E6D0cB07D802Fa9408429f56B" },
    });
    expect(parseTelegramSendArgs("847291034")).toEqual({ ok: true, prefill: { kind: "telegram", recipient: "847291034" } });

    expect(parseTelegramSendArgs("10.5").ok).toBe(false);
    expect(parseTelegramSendArgs("$10").ok).toBe(false);
    expect(parseTelegramSendArgs("10 20").ok).toBe(false);
    expect(parseTelegramSendArgs("10.5 20.5").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice @bob").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice 0").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice -5").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice NaN").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice 1000001").ok).toBe(false);
    expect(parseTelegramSendArgs("1000001 @alice").ok).toBe(false);
    expect(parseTelegramSendArgs("not@valid 10").ok).toBe(false);
    expect(parseTelegramSendArgs("@alice 10 usdc extra").ok).toBe(false);
  });

  it("DM /receive, /balance, and /history use native mini app buttons", async () => {
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4201, "/receive"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4202, "/balance"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4203, "/history"));

    expect(sent).toHaveLength(3);
    expect(sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0]?.web_app?.url).toBe(
      "https://million-d.vercel.app/tma/receive?source=tg_bot",
    );
    for (const msg of sent) {
      const btn = msg.reply_markup?.inline_keyboard?.[0]?.[0];
      expect(btn?.web_app?.url).toContain("https://million-d.vercel.app/");
      expect(btn?.url).toBeUndefined();
    }
  });

  it("group /claim only ever links to DM, identical for known and unknown codes", async () => {
    const { rt, sent } = mkRt();
    const groupMsg = (id: number, text: string) => ({
      update_id: id,
      message: {
        message_id: id,
        date: Math.floor(NOW.getTime() / 1000),
        chat: { id: -1001, type: "supergroup" as const },
        from: { id: 500000001, first_name: "Sam", is_bot: false },
        text,
        entities: [{ type: "bot_command", offset: 0, length: 6 }],
      },
    });
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4301, "/claim 1234567"));
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4302, "/claim 9999999"));
    await handleTelegramWebhookUpdate(rt as never, groupMsg(4303, "/claim"));
    expect(sent[0]?.text).toBe(sent[1]?.text);
    expect(sent[0]?.text).toBe(sent[2]?.text);
    expect(sent[0]?.text).toContain("private");
    expect(sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe("https://t.me/Usefazer_Bot?start=claim_1234567");
    expect(sent[1]?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe("https://t.me/Usefazer_Bot?start=claim_9999999");
    expect(sent[2]?.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe("https://t.me/Usefazer_Bot?start=claim");
  });

  it("DM /claim summarizes public/private counts and lists #code buttons", { timeout: 20_000 }, async () => {
    const pseudoSam = telegramUsernameAccountId("sam_x");
    listClaimableMock.mockImplementation(async (_db: unknown, account: { accountId: string }) =>
      account.accountId === "500000001"
        ? [{ id: "pub1", receive: "10.00", isPrivate: false, claimCode: "1234567", expiresAt: "2027-01-03T00:00:00.000Z", sender: { handle: "alice" }, requiresPassword: false }]
        : account.accountId === pseudoSam
          ? [{ id: "priv1", receive: "20.00", isPrivate: true, claimCode: "7654321", expiresAt: "2027-01-03T06:00:00.000Z", sender: { handle: "bob" }, requiresPassword: true }]
          : [],
    );
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4401, "/claim", { username: "sam_x" }));
    expect(sent[0]?.text).toBe("You have 1 public and 1 private unclaimed payments.");
    const kb = sent[0]?.reply_markup?.inline_keyboard;
    expect(kb?.[0]?.[0]).toMatchObject({ text: "Public Payments (1)", callback_data: "clm:list:pub" });
    expect(kb?.[1]?.[0]).toMatchObject({ text: "Private Payments (1)", callback_data: "clm:list:priv" });

    await handleTelegramWebhookUpdate(rt as never, cb(4402, "clm:list:priv", { username: "sam_x" }));
    const listMsg = sent[1];
    // The list rewrote the summary message in place, amount first, ID in parens.
    expect(listMsg?.edited).toBe(true);
    expect(listMsg?.message_id).toBe(1);
    expect(listMsg?.text).toContain("<b>20 USDC</b> (Payment ID #7654321)");
    expect(listMsg?.text).toContain("Expires in");
    expect(listMsg?.reply_markup?.inline_keyboard?.[0]?.[0]).toMatchObject({
      text: "Unlock & Claim 20 USDC",
      callback_data: "clm:pick:7654321",
    });
    // The Back button returns to the summary, editing the same message again.
    expect(listMsg?.reply_markup?.inline_keyboard?.at(-1)?.[0]).toMatchObject({ text: "← Back", callback_data: "clm:sum" });
    await handleTelegramWebhookUpdate(rt as never, cb(4403, "clm:sum", { username: "sam_x" }));
    expect(sent[2]?.edited).toBe(true);
    expect(sent[2]?.text).toBe("You have 1 public and 1 private unclaimed payments.");
  });

  it("disambiguates claim buttons only when two pending payments share an amount", async () => {
    const mk = (id: string, code: string, receive = "10.00") => ({
      id,
      receive,
      isPrivate: false,
      claimCode: code,
      expiresAt: "2027-01-03T00:00:00.000Z",
      sender: { handle: "alice" },
      requiresPassword: false,
    });
    listClaimableMock.mockImplementation(async () => [mk("p1", "1234567"), mk("p2", "7654321"), mk("p3", "1111111", "25.00")]);
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, cb(4405, "clm:list:pub", { username: "sam_x" }));
    const kb = sent[0]?.reply_markup?.inline_keyboard ?? [];
    // Only the two equal-amount buttons are disambiguated; the unique one stays clean.
    expect(kb[0]?.[0]?.text).toBe("Claim 10 USDC · #1234567");
    expect(kb[1]?.[0]?.text).toBe("Claim 10 USDC · #7654321");
    expect(kb[2]?.[0]?.text).toBe("Claim 25 USDC");
  });

  it("DM /claim <code> for someone else's payment answers generically", async () => {
    const { rt, sent } = mkRt(); // no payments seeded
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4501, "/claim 1234567", { username: "sam_x" }));
    expect(sent[0]?.text).toBe("No claimable payment #1234567 for your Telegram account.");
  });

  it("a password-protected payment claims inside the Mini App, never via chat", async () => {
    const pseudoSam = telegramUsernameAccountId("sam_x");
    const paymentId = "11111111-2222-3333-4444-555555555555";
    const { rt, sessions, sent, tableRows, deleteMessage } = mkRt();
    tableRows.set(payments, [
      {
        id: paymentId,
        route: "escrow",
        status: "held",
        recipientPlatform: "telegram",
        recipientAccountId: pseudoSam,
        claimCode: "7654321",
        claimPasswordHash: "scrypt-hash",
        amountUnits: 20_000_000n,
        feeUnits: 0n,
      },
    ]);

    // clm:pick re-authorizes via telegramClaimAccountIds, then sends the web_app claim button,
    // the password is never asked for in chat; the session stays armed only to delete stray guesses.
    await handleTelegramWebhookUpdate(rt as never, cb(4601, "clm:pick:7654321", { username: "sam_x" }));
    expect(sessions.get("500000001")?.state).toBe("awaiting_claim_password");
    expect(sent[0]?.text).toContain("Protected With Password");
    expect(sent[0]?.text).not.toContain("Reply with the claim password");
    expect(sent[0]?.text).toContain("Never send a claim password in chat");
    const kb = sent[0]?.reply_markup?.inline_keyboard;
    expect(kb?.[0]?.[0]?.web_app?.url).toContain("/claim/");
    expect(kb?.[0]?.[0]?.web_app?.url).toContain("source=tg_bot");
    expect(verifyClaimPasswordMock).not.toHaveBeenCalled();

    // A password typed in chat anyway is deleted and redirected, never verified.
    await handleTelegramWebhookUpdate(rt as never, dmText(4602, "right-password-9", { username: "sam_x" }));
    expect(deleteMessage).toHaveBeenCalledWith(rt.botToken, 500000001, 4602);
    expect(verifyClaimPasswordMock).not.toHaveBeenCalled();
    expect(sent[1]?.reply_markup?.inline_keyboard?.[0]?.[0]?.web_app?.url).toContain("/claim/");
    expect(requestClaimMock).not.toHaveBeenCalled();
  });

  it("claims an unprotected payment via the DM wallet choice flow", async () => {
    const paymentId = "22222222-3333-4444-5555-666666666666";
    const { rt, sessions, sent, tableRows } = mkRt();
    tableRows.set(payments, [
      {
        id: paymentId,
        route: "escrow",
        status: "held",
        recipientPlatform: "telegram",
        recipientAccountId: "500000001",
        claimCode: "1234567",
        claimPasswordHash: null,
        networkMode: "testnet",
        amountUnits: 20_000_000n,
        feeUnits: 0n,
      },
    ]);
    findDotsRecipientMock.mockResolvedValue(null);

    await handleTelegramWebhookUpdate(rt as never, cb(4701, `clm:pick:1234567`));
    expect(sessions.get("500000001")?.state).toBe("claim_wallet");
    const kb = sent[0]?.reply_markup?.inline_keyboard;
    expect(kb?.[0]?.[0]?.callback_data).toBe(`clm:ext:${paymentId}`);

    await handleTelegramWebhookUpdate(rt as never, cb(4702, `clm:ch:arc:${paymentId}`));
    expect(sessions.get("500000001")?.state).toBe("awaiting_address");

    requestClaimMock.mockResolvedValueOnce({ ok: true, claim: { deadline: 1n, signature: "0x" } });
    await handleTelegramWebhookUpdate(rt as never, dmText(4703, "0x1111111111111111111111111111111111111111"));
    expect(requestClaimMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ platform: "telegram", accountId: "500000001", paymentId }),
    );
    expect(sent.at(-1)?.text).toContain("Claimed 20 USDC");
    expect(sent.at(-1)?.text).toContain("#1234567");
  });

  it("without a current username, a username-bound payment is not yours", async () => {
    const { rt, sessions, sent, tableRows } = mkRt();
    // A claimer without the username gets no row from the ownership-filtered query.
    tableRows.set(payments, []);
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4701, "/claim 7654321"));
    expect(sent[0]?.text).toBe("No claimable payment #7654321 for your Telegram account.");
    expect(sessions.size).toBe(0);
  });

  it("/start sends the welcome card photo with the app + balance + guide keyboard", async () => {
    const { rt, sent, sendPhoto } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4801, "/start"));
    expect(sendPhoto).toHaveBeenCalledTimes(1);
    const card = sent[0];
    expect(card?.text).toContain("<b>Welcome to Fazer</b>");
    expect(card?.text).toContain("Send and receive USDC securely on Telegram.");
    expect(card?.text).toContain("Need help? Tap <b>How it works</b> below.");
    const kb = card?.reply_markup?.inline_keyboard ?? [];
    expect(kb).toHaveLength(2);
    expect(kb[0]?.[0]).toMatchObject({ text: "Open Fazer App" });
    expect(kb[0]?.[0]?.web_app?.url).toContain("source=tg_start");
    expect(kb[1]?.[0]).toMatchObject({ text: "My Balance", callback_data: "nav:bal" });
    expect(kb[1]?.[1]).toMatchObject({ text: "How it works", callback_data: "nav:how" });
  });

  it("nav taps rewrite the welcome photo caption in place and Back restores it", async () => {
    const { rt, sent, editCaption } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, dmMsg(4901, "/start"));
    const photoMsg = { message_id: 7, chat: { id: 500000001, type: "private" as const }, photo: [{}] };

    await handleTelegramWebhookUpdate(rt as never, cb(4902, "nav:how", {}, photoMsg));
    expect(editCaption).toHaveBeenCalled();
    const guide = sent[1];
    expect(guide?.edited).toBe(true);
    expect(guide?.message_id).toBe(7);
    expect(guide?.text).toContain("How Fazer works");
    expect(guide?.reply_markup?.inline_keyboard?.[0]?.[0]).toMatchObject({ text: "← Back", callback_data: "nav:home" });

    await handleTelegramWebhookUpdate(rt as never, cb(4903, "nav:bal", {}, photoMsg));
    const bal = sent[2];
    expect(bal?.edited).toBe(true);
    expect(bal?.text).toContain("Link your Telegram account to Fazer first");

    await handleTelegramWebhookUpdate(rt as never, cb(4904, "nav:home", {}, photoMsg));
    const home = sent[3];
    expect(home?.edited).toBe(true);
    expect(home?.text).toContain("<b>Welcome to Fazer</b>");
    expect(home?.reply_markup?.inline_keyboard?.[0]?.[0]?.text).toBe("Open Fazer App");
  });
});

describe("Telegram /getuserid and the native user picker", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://million-d.vercel.app");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "google");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    vi.stubEnv("ESCROW_ADDRESS", "0x00000000000000000000000000000000000e5c20");
    vi.stubEnv("CLAIM_SIGNER_PRIVATE_KEY", `0x${"ab".repeat(32)}`);
    vi.stubEnv("CLAIM_LINK_SECRET", "claim-link-secret-for-tests-0123456789");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("/getuserid replies with the caller's own tap-to-copy ID and the picker keyboard", async () => {
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, dmMsg(5001, "/getuserid"));
    expect(sent[0]?.text).toContain("<code>500000001</code>");
    const keyboard = sent[0]?.reply_markup?.keyboard;
    expect(keyboard?.[0]?.[0]?.text).toBe("Select a Telegram user");
    expect(keyboard?.[0]?.[0]?.request_users).toMatchObject({
      request_id: 1001,
      user_is_bot: false,
      max_quantity: 1,
      request_name: true,
      request_username: true,
    });
    expect(sent[0]?.reply_markup?.resize_keyboard).toBe(true);
    expect(sent[0]?.reply_markup?.one_time_keyboard).toBe(true);
  });

  it("/getuserid @alice resolves a linked Telegram username to its numeric ID only", async () => {
    const lookupAccount = vi.fn(async (): Promise<AccountLookup> => ({
      ok: true,
      user: { handle: "alice", userId: "847291034", name: "@alice", avatarUrl: null },
    }));
    const { rt, sent } = mkRt({ lookupAccount });
    await handleTelegramWebhookUpdate(rt as never, dmMsg(5002, "/getuserid @alice"));
    expect(sent[0]?.text).toBe("@alice's Telegram User ID:\n<code>847291034</code>");
    // Privacy: handle + numeric ID only, no emails, wallets, or balances.
    expect(sent[0]?.text).not.toMatch(/0x|gmail|\.com|wallet|balance|email/i);
    const send = sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0];
    expect(send?.text).toBe("Open Fazer to Send");
    expect(send?.web_app?.url).toContain("/tma/send?source=tg_bot&platform=telegram&to=847291034");
  });

  it("/getuserid fazerhandle resolves a Fazer profile's linked Telegram ID", async () => {
    const pseudo = telegramUsernameAccountId("fazerguy");
    const lookupAccount = vi.fn(async (): Promise<AccountLookup> => ({
      ok: true,
      user: { handle: "fazerguy", userId: pseudo, name: "@fazerguy", avatarUrl: null, unverifiedProfile: true, usernameBound: true },
    }));
    const { rt, sent, tableRows } = mkRt({ lookupAccount });
    tableRows.set(profiles, [{ userId: "u_faz_1", username: "fazerguy" }]);
    tableRows.set(identities, [{ userId: "u_faz_1", platform: "telegram", accountId: "555888123", username: "tg_friend" }]);
    await handleTelegramWebhookUpdate(rt as never, dmMsg(5003, "/getuserid fazerguy"));
    expect(sent[0]?.text).toBe("@tg_friend's Telegram User ID:\n<code>555888123</code>");
  });

  it("/getuserid @ghost (unknown) answers with the request_users picker", async () => {
    const pseudo = telegramUsernameAccountId("ghost_user");
    const lookupAccount = vi.fn(async (): Promise<AccountLookup> => ({
      ok: true,
      user: { handle: "ghost_user", userId: pseudo, name: "@ghost_user", avatarUrl: null, unverifiedProfile: true, usernameBound: true },
    }));
    const { rt, sent } = mkRt({ lookupAccount });
    await handleTelegramWebhookUpdate(rt as never, dmMsg(5004, "/getuserid @ghost_user"));
    expect(sent[0]?.text).toContain("pick");
    const button = sent[0]?.reply_markup?.keyboard?.[0]?.[0];
    expect(button?.request_users).toMatchObject({ request_id: 1001, user_is_bot: false, max_quantity: 1 });
    expect(sent[0]?.reply_markup?.resize_keyboard).toBe(true);
  });

  it("users_shared answers with the picked ID, removes the keyboard, and offers Send USDC", async () => {
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, {
      update_id: 5005,
      message: {
        message_id: 5005,
        date: Math.floor(NOW.getTime() / 1000),
        chat: { id: 500000001, type: "private" as const },
        from: { id: 500000001, first_name: "Sam", is_bot: false },
        users_shared: {
          request_id: 1001,
          users: [{ user_id: 847291034, first_name: "Alice", username: "alice" }],
        },
      },
    });
    expect(sent[0]?.text).toBe("@alice's Telegram User ID:\n<code>847291034</code>");
    expect(sent[0]?.reply_markup).toMatchObject({ remove_keyboard: true });
    const sendBtn = sent[1]?.reply_markup?.inline_keyboard?.[0]?.[0];
    expect(sendBtn?.web_app?.url).toContain("/tma/send?source=tg_bot&platform=telegram&to=847291034");
  });
});

describe("isActionableTelegramUpdate: group-privacy-off chatter is dropped before the dedupe write", () => {
  const bot = "Usefazer_Bot";

  it("only callbacks, private-chat messages and group commands are actionable", () => {
    expect(isActionableTelegramUpdate(cb(7001, "snd:ok") as never, bot)).toBe(true);
    expect(isActionableTelegramUpdate(dmText(7002, "hello there") as never, bot)).toBe(true);
    expect(isActionableTelegramUpdate(groupMsg(7003, "/send@Usefazer_Bot 5 @x") as never, bot)).toBe(true);
    expect(isActionableTelegramUpdate(groupMsg(7004, "/pay 5") as never, bot)).toBe(true);
    expect(isActionableTelegramUpdate(groupMsg(7005, "/pay@OtherBot 5") as never, bot)).toBe(false);
    expect(isActionableTelegramUpdate(dmText(7006, "hey whats up") as never, bot)).toBe(true);

    // Plain group chatter (no command) is the traffic this filter exists for.
    expect(
      isActionableTelegramUpdate(
        {
          update_id: 7007,
          message: {
            message_id: 7007,
            chat: { id: -1001, type: "supergroup" },
            from: { id: 500000001, first_name: "Sam", is_bot: false },
            text: "gm everyone",
          },
        } as never,
        bot,
      ),
    ).toBe(false);
    // Stickers/photos carry no text.
    expect(
      isActionableTelegramUpdate(
        {
          update_id: 7008,
          message: {
            message_id: 7008,
            chat: { id: -1001, type: "group" },
            from: { id: 500000001, first_name: "Sam", is_bot: false },
            photo: [{ file_id: "p1" }],
          },
        } as never,
        bot,
      ),
    ).toBe(false);
    // Channel posts and update kinds without a message are ignored too.
    expect(
      isActionableTelegramUpdate(
        {
          update_id: 7009,
          message: {
            message_id: 7009,
            chat: { id: -1002, type: "channel" },
            text: "/send@Usefazer_Bot 5 @x",
            entities: [{ type: "bot_command", offset: 0, length: 18 }],
          },
        } as never,
        bot,
      ),
    ).toBe(false);
    expect(isActionableTelegramUpdate({ update_id: 7010 } as never, bot)).toBe(false);
  });

  it("group chatter never reaches the db; a group command claims update_id exactly once and duplicates stay ignored", async () => {
    const { rt } = mkRt();
    const claimed: bigint[] = [];
    const seen = new Set<bigint>();
    type InsertChain = {
      values: (vals: { updateId?: bigint }) => {
        onConflictDoNothing: () => { returning: () => Promise<unknown[]> };
        onConflictDoUpdate: () => unknown;
        returning: () => Promise<unknown[]>;
      };
    };
    const baseInsert = (rt.db as unknown as { insert: () => InsertChain }).insert;
    (rt.db as unknown as { insert: () => unknown }).insert = () => {
      const chain = baseInsert();
      return {
        values: (vals: { updateId?: bigint }) => {
          const inner = chain.values(vals);
          return {
            ...inner,
            onConflictDoNothing: () => ({
              returning: async () => {
                if (vals.updateId === undefined) return inner.onConflictDoNothing().returning();
                if (seen.has(vals.updateId)) return [];
                seen.add(vals.updateId);
                claimed.push(vals.updateId);
                return [{ updateId: vals.updateId }];
              },
            }),
          };
        },
      };
    };

    // Every non-command group message is dropped before the dedupe insert.
    await handleTelegramWebhookUpdate(rt as never, {
      update_id: 7201,
      message: {
        message_id: 7201,
        date: Math.floor(NOW.getTime() / 1000),
        chat: { id: -1001, type: "supergroup" as const },
        from: { id: 500000001, first_name: "Sam", is_bot: false },
        text: "just chatting here",
      },
    } as never);
    await handleTelegramWebhookUpdate(rt as never, {
      update_id: 7202,
      message: {
        message_id: 7202,
        date: Math.floor(NOW.getTime() / 1000),
        chat: { id: -1001, type: "supergroup" as const },
        from: { id: 500000001, first_name: "Sam", is_bot: false },
        sticker: { file_id: "st" },
      },
    } as never);
    expect(claimed).toHaveLength(0);

    // A real command still claims its update_id exactly once; a redelivery is ignored.
    await handleTelegramWebhookUpdate(rt as never, groupMsg(7203, "/send @alice 5"));
    expect(claimed).toEqual([7203n]);
    await handleTelegramWebhookUpdate(rt as never, groupMsg(7203, "/send @alice 5"));
    expect(claimed).toEqual([7203n]);
  });
});

describe("Telegram /claim and /history render the payment's real asset, never USDC", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://million-d.vercel.app");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "google");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    vi.stubEnv("ESCROW_ADDRESS", "0x00000000000000000000000000000000000e5c20");
    vi.stubEnv("CLAIM_SIGNER_PRIVATE_KEY", `0x${"ab".repeat(32)}`);
    vi.stubEnv("ESCROW_DEPLOY_BLOCK", "1");
    vi.stubEnv("ESCROW_TESTNET_ADDRESS", "0x00000000000000000000000000000000000e5c20");
    vi.stubEnv("ESCROW_TESTNET_CLAIM_SIGNER_PRIVATE_KEY", `0x${"ab".repeat(32)}`);
    vi.stubEnv("ESCROW_TESTNET_DEPLOY_BLOCK", "1");
    vi.stubEnv("RELAYER_TESTNET_WALLET_ID", "relayer-testnet-wallet");
    vi.stubEnv("CLAIM_LINK_SECRET", "claim-link-secret-for-tests-0123456789");
    createPaymentMock.mockReset();
    requestClaimMock.mockReset();
    verifyClaimPasswordMock.mockReset();
    listClaimableMock.mockReset();
    findDotsRecipientMock.mockReset();
    getSettingsMock.mockReset();
    getSettingsMock.mockResolvedValue({ selectedNetworkMode: "testnet" });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("SPACEX, META and ETH claim cards + buttons show the real symbol, no USDC anywhere", async () => {
    listClaimableMock.mockImplementation(async () => [
      { id: "p1", receive: "0.00101156", token: "SPACEX", isPrivate: false, claimCode: "6017018", expiresAt: "2027-01-03T00:00:00.000Z", sender: { handle: "alice" }, requiresPassword: false },
      { id: "p2", receive: "0.00022826", token: "META", isPrivate: false, claimCode: "6017019", expiresAt: "2027-01-03T00:00:00.000Z", sender: { handle: "bob" }, requiresPassword: false },
      { id: "p3", receive: "0.5", token: "ETH", isPrivate: false, claimCode: "6017020", expiresAt: "2027-01-03T00:00:00.000Z", sender: { handle: "carol" }, requiresPassword: false },
      { id: "p4", receive: "10.00", isPrivate: false, claimCode: "6017021", expiresAt: "2027-01-03T00:00:00.000Z", sender: { handle: "dave" }, requiresPassword: false },
    ]);
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, cb(5101, "clm:list:pub", { username: "sam_x" }));
    const listMsg = sent[0];
    expect(listMsg?.text).toContain("<b>0.00101156 SPACEX</b>");
    expect(listMsg?.text).toContain("<b>0.00022826 META</b>");
    expect(listMsg?.text).toContain("<b>0.5 ETH</b>");
    expect(listMsg?.text).toContain("<b>10 USDC</b>");
    expect(listMsg?.text).not.toContain("SPACEX</b> from <b>@fazer");
    const kb = listMsg?.reply_markup?.inline_keyboard ?? [];
    const labels = kb.flat().map((b) => b.text);
    expect(labels).toContain("Claim 0.00101156 SPACEX");
    expect(labels).toContain("Claim 0.00022826 META");
    expect(labels).toContain("Claim 0.5 ETH");
    expect(labels).toContain("Claim 10 USDC");
    for (const label of labels) {
      if (/SPACEX|META|ETH/.test(label)) expect(label).not.toContain("USDC");
    }
  });

  it("a password-protected SPACEX payment shows '<b>0.00101156 SPACEX</b>', never $USDC", async () => {
    const paymentId = "33333333-4444-5555-6666-777777777777";
    const { rt, sent, tableRows } = mkRt();
    tableRows.set(payments, [
      {
        id: paymentId,
        route: "escrow",
        status: "held",
        recipientPlatform: "telegram",
        recipientAccountId: telegramUsernameAccountId("sam_x"),
        claimCode: "7654321",
        claimPasswordHash: "scrypt-hash",
        networkMode: "mainnet",
        tokenSymbol: "SPACEX",
        tokenDecimals: 8,
        amountUnits: 101_156n,
        feeUnits: 0n,
        isPrivate: true,
      },
    ]);
    await handleTelegramWebhookUpdate(rt as never, cb(5102, "clm:pick:7654321", { username: "sam_x" }));
    expect(sent[0]?.text).toContain("<b>0.00101156 SPACEX</b>");
    expect(sent[0]?.text).not.toContain("USDC");
    expect(sent[0]?.text).not.toContain("$SPACEX");
    const btn = sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0];
    expect(btn?.text).toBe("Claim 0.00101156 SPACEX");
    expect(btn?.web_app?.url).toContain("/claim/");
  });

  it("the wallet-choice prompt names the real asset", async () => {
    const paymentId = "44444444-5555-6666-7777-888888888888";
    const { rt, sent, tableRows } = mkRt();
    tableRows.set(payments, [
      {
        id: paymentId,
        route: "escrow",
        status: "held",
        recipientPlatform: "telegram",
        recipientAccountId: "500000001",
        claimCode: "6017018",
        claimPasswordHash: null,
        networkMode: "testnet",
        tokenSymbol: "META",
        tokenDecimals: 8,
        amountUnits: 22_826n,
        feeUnits: 0n,
        isPrivate: false,
      },
    ]);
    findDotsRecipientMock.mockResolvedValue(null);
    await handleTelegramWebhookUpdate(rt as never, cb(5103, "clm:pick:6017018"));
    expect(sent[0]?.text).toContain("0.00022826 META");
    expect(sent[0]?.text).not.toContain("USDC");
  });

  it("/history lines use each row's own symbol and decimals", async () => {
    const { rt, sent, tableRows } = mkRt();
    tableRows.set(identities, [
      { userId: "u1", platform: "telegram", accountId: "500000001", username: "sam_x", unlinkedAt: null },
    ]);
    tableRows.set(payments, [
      {
        id: "h1",
        senderUserId: "u1",
        recipientHandle: "@bob",
        recipientPlatform: "telegram",
        recipientAccountId: "999",
        amountUnits: 101_156n,
        feeUnits: 0n,
        status: "held",
        claimCode: "6017018",
        tokenSymbol: "SPACEX",
        tokenDecimals: 8,
        createdAt: new Date("2027-01-02T11:00:00.000Z"),
      },
      {
        id: "h2",
        senderUserId: "u2",
        recipientHandle: "@sam_x",
        recipientPlatform: "telegram",
        recipientAccountId: "500000001",
        amountUnits: 20_000_000n,
        feeUnits: 100_000n,
        status: "held",
        claimCode: null,
        tokenSymbol: null,
        tokenDecimals: null,
        createdAt: new Date("2027-01-02T10:00:00.000Z"),
      },
    ]);
    await handleTelegramWebhookUpdate(rt as never, dmMsg(5104, "/history", { username: "sam_x" }));
    expect(sent[0]?.text).toContain("Sent <b>0.00101156 SPACEX</b>");
    expect(sent[0]?.text).toContain("Received <b>19.9 USDC</b>");
  });
});

describe("Telegram /claim on both networks (mainnet ungated, non-claim gated)", () => {
  const MAINNET_PAYMENT_ID = "55555555-6666-4777-8888-999999999999";
  const BASE_TO = "0x4444444444444444444444444444444444444444";

  const mainnetStockRow = (over: Record<string, unknown> = {}) => ({
    id: MAINNET_PAYMENT_ID,
    route: "escrow",
    status: "held",
    recipientPlatform: "telegram",
    recipientAccountId: "500000001",
    claimCode: "6017018",
    claimPasswordHash: null,
    networkMode: "mainnet",
    tokenSymbol: "SPACEX",
    tokenDecimals: 8,
    amountUnits: 101_156n,
    feeUnits: 0n,
    isPrivate: false,
    ...over,
  });
  const claimableItem = (over: Record<string, unknown> = {}) => ({
    id: "p1",
    receive: "10.00",
    isPrivate: false,
    claimCode: "1234567",
    expiresAt: "2027-01-03T00:00:00.000Z",
    sender: { handle: "alice" },
    requiresPassword: false,
    ...over,
  });

  const linkSam = (tableRows: Map<unknown, unknown[]>, mode: string) => {
    tableRows.set(identities, [
      { userId: "u_sam", platform: "telegram", accountId: "500000001", username: "sam_x", unlinkedAt: null },
    ]);
    getSettingsMock.mockResolvedValue({ selectedNetworkMode: mode });
    findDotsRecipientMock.mockResolvedValue({ userId: "u_sam" });
  };

  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://million-d.vercel.app");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "google");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    vi.stubEnv("ESCROW_ADDRESS", "0x00000000000000000000000000000000000e5c20");
    vi.stubEnv("CLAIM_SIGNER_PRIVATE_KEY", `0x${"ab".repeat(32)}`);
    vi.stubEnv("ESCROW_DEPLOY_BLOCK", "1");
    vi.stubEnv("ESCROW_TESTNET_ADDRESS", "0x00000000000000000000000000000000000e5c20");
    vi.stubEnv("ESCROW_TESTNET_CLAIM_SIGNER_PRIVATE_KEY", `0x${"ab".repeat(32)}`);
    vi.stubEnv("ESCROW_TESTNET_DEPLOY_BLOCK", "1");
    vi.stubEnv("ESCROW_LIVE_ADDRESS", "0x000000000000000000000000000000000000b45e");
    vi.stubEnv("ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY", `0x${"cd".repeat(32)}`);
    vi.stubEnv("ESCROW_LIVE_DEPLOY_BLOCK", "99");
    vi.stubEnv("RELAYER_TESTNET_WALLET_ID", "relayer-testnet-wallet");
    vi.stubEnv("CLAIM_LINK_SECRET", "claim-link-secret-for-tests-0123456789");
    createPaymentMock.mockReset();
    requestClaimMock.mockReset();
    verifyClaimPasswordMock.mockReset();
    listClaimableMock.mockReset();
    findDotsRecipientMock.mockReset();
    getSettingsMock.mockReset();
    claimSignerMock.mockReset();
    claimSignerMock.mockImplementation(async (...args: unknown[]) => ({
      address: (args[0] === "mainnet" ? "0x1111111111111111111111111111111111111111" : "0x2222222222222222222222222222222222222222") as `0x${string}`,
    }));
    ensureWalletMock.mockReset();
    ensureWalletMock.mockResolvedValue({ id: "w1", address: "0x3333333333333333333333333333333333333333" as `0x${string}` });
    listClaimableMock.mockResolvedValue([]);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("a mainnet-selected user is still blocked on send/pay/balance/history but /claim works", async () => {
    const { rt, sent, tableRows } = mkRt();
    linkSam(tableRows, "mainnet");
    listClaimableMock.mockResolvedValue([
      claimableItem({ id: "m1", receive: "0.00101156", token: "SPACEX", networkMode: "mainnet", network: "Base" }),
    ]);

    await handleTelegramWebhookUpdate(rt as never, dmMsg(6001, "/send @alice 5"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(6002, "/pay @alice 5"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(6003, "/balance"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(6004, "/history"));
    await handleTelegramWebhookUpdate(rt as never, dmMsg(6005, "/claim"));

    const disabled = sent.filter((m) => m.text?.includes("Testnet only"));
    expect(disabled).toHaveLength(4);
    const claimMsg = sent.at(-1)!;
    expect(claimMsg.text).not.toContain("Testnet only");
    expect(claimMsg.text).toContain("1 public and 0 private unclaimed payments");
    // Mainnet-only user: summary buttons stay scoped to mainnet.
    expect(claimMsg.reply_markup?.inline_keyboard?.[0]?.[0]).toMatchObject({
      text: "Public Payments (1)",
      callback_data: "clm:list:pub:m",
    });
  });

  it("a testnet-selected user sees and lists a mainnet payment under /claim", async () => {
    const { rt, sent, tableRows } = mkRt();
    linkSam(tableRows, "testnet");
    listClaimableMock.mockResolvedValue([
      claimableItem({ id: "m1", receive: "0.00101156", token: "SPACEX", networkMode: "mainnet", network: "Base", claimCode: "6017018" }),
      claimableItem({ id: "m2", receive: "0.00022826", token: "META", networkMode: "mainnet", network: "Base", claimCode: "6017019" }),
      claimableItem({ id: "m3", receive: "0.5", token: "ETH", networkMode: "mainnet", network: "Base", claimCode: "6017020" }),
    ]);
    await handleTelegramWebhookUpdate(rt as never, dmMsg(6101, "/claim"));
    await handleTelegramWebhookUpdate(rt as never, cb(6102, "clm:list:pub:m"));
    const listMsg = sent.at(-1)!;
    expect(listMsg.text).toContain("<b>0.00101156 SPACEX</b>");
    expect(listMsg.text).toContain("<b>0.00022826 META</b>");
    expect(listMsg.text).toContain("<b>0.5 ETH</b>");
    expect(listMsg.text).not.toContain("USDC");
    const labels = (listMsg.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.text);
    expect(labels).toContain("Claim 0.00101156 SPACEX");
    expect(labels).toContain("Claim 0.5 ETH");
  });

  it("dual-network /claim shows the chooser, scoped lists stay scoped, unscoped legacy callbacks still work", async () => {
    const { rt, sent } = mkRt();
    listClaimableMock.mockResolvedValue([
      claimableItem({ id: "t1", receive: "10.00", claimCode: "1111111" }),
      claimableItem({ id: "m1", receive: "0.00101156", token: "SPACEX", networkMode: "mainnet", network: "Base", claimCode: "6017018" }),
      claimableItem({ id: "m2", receive: "7.50", token: "USDC", networkMode: "mainnet", network: "Base", claimCode: "6017019" }),
    ]);
    await handleTelegramWebhookUpdate(rt as never, dmMsg(6201, "/claim"));
    expect(sent[0]?.text).toBe("You have pending claims on both Testnet (1) and Base Mainnet (2). Choose a network:");
    const kb = sent[0]?.reply_markup?.inline_keyboard;
    expect(kb).toHaveLength(2);
    expect(kb?.[0]?.[0]).toMatchObject({ text: "Claim on Testnet", callback_data: "clm:net:t" });
    expect(kb?.[1]?.[0]).toMatchObject({ text: "Claim on Mainnet", callback_data: "clm:net:m" });
    for (const row of kb!) for (const b of row) expect(b.callback_data!.length).toBeLessThanOrEqual(64);

    // Choosing mainnet scopes the summary and its list buttons to mainnet.
    await handleTelegramWebhookUpdate(rt as never, cb(6202, "clm:net:m"));
    expect(sent[1]?.text).toBe("You have 2 public and 0 private unclaimed payments on Base Mainnet.");
    expect(sent[1]?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data).toBe("clm:list:pub:m");

    // The scoped list shows only mainnet rows, tagged Base; Back returns to the network chooser.
    await handleTelegramWebhookUpdate(rt as never, cb(6203, "clm:list:pub:m"));
    const listMsg = sent[2]!;
    expect(listMsg.text).toContain("0.00101156 SPACEX");
    expect(listMsg.text).toContain("7.5 USDC");
    expect(listMsg.text).toContain("· Base");
    expect(listMsg.text).not.toContain("10 USDC");
    expect(listMsg.reply_markup?.inline_keyboard?.at(-1)?.[0]?.callback_data).toBe("clm:sum:m");

    // Back from the mainnet summary goes to the chooser (both networks still have claims).
    await handleTelegramWebhookUpdate(rt as never, cb(6204, "clm:sum:m"));
    expect(sent[3]?.text).toContain("Base Mainnet");

    // Legacy unscoped callbacks (old messages still in chats) resolve via auto -> chooser.
    await handleTelegramWebhookUpdate(rt as never, cb(6205, "clm:list:pub"));
    expect(sent[4]?.text).toContain("Choose a network");
    await handleTelegramWebhookUpdate(rt as never, cb(6206, "clm:sum"));
    expect(sent[5]?.text).toContain("Choose a network");

    // Testnet side shows only the testnet row, tagged Arc.
    await handleTelegramWebhookUpdate(rt as never, cb(6207, "clm:list:pub:t"));
    const tList = sent.at(-1)!;
    expect(tList.text).toContain("10 USDC");
    expect(tList.text).toContain("· Arc");
    expect(tList.text).not.toContain("SPACEX");
  });

  it("a testnet-only user keeps today's exact flow, buttons unscoped", async () => {
    const { rt, sent } = mkRt();
    listClaimableMock.mockResolvedValue([claimableItem({ id: "t1", receive: "10.00", claimCode: "1111111" })]);
    await handleTelegramWebhookUpdate(rt as never, dmMsg(6301, "/claim"));
    expect(sent[0]?.text).toBe("You have 1 public and 0 private unclaimed payments.");
    expect(sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0]).toMatchObject({
      text: "Public Payments (1)",
      callback_data: "clm:list:pub",
    });
    await handleTelegramWebhookUpdate(rt as never, cb(6302, "clm:list:pub"));
    expect(sent[1]?.text).not.toContain("· Arc");
    expect(sent[1]?.reply_markup?.inline_keyboard?.at(-1)?.[0]?.callback_data).toBe("clm:sum");
  });

  it("mainnet Fazer-wallet claim settles with live escrow config and the mainnet signer", async () => {
    const { rt, sessions, sent, tableRows } = mkRt();
    linkSam(tableRows, "testnet");
    tableRows.set(payments, [mainnetStockRow()]);

    await handleTelegramWebhookUpdate(rt as never, cb(6401, "clm:pick:6017018"));
    expect(sessions.get("500000001")?.state).toBe("claim_wallet");
    const kb = sent[0]?.reply_markup?.inline_keyboard ?? [];
    const datas = kb.flat().map((b) => b.callback_data ?? "");
    expect(datas).toContain(`clm:fazer:${MAINNET_PAYMENT_ID}`);
    expect(datas).toContain(`clm:ext:${MAINNET_PAYMENT_ID}`);
    // No cross-chain/bridge buttons are offered for mainnet.
    expect(datas.some((d) => d.startsWith("clm:ch:"))).toBe(false);
    expect(sent[0]?.text).toContain("0.00101156 SPACEX");

    requestClaimMock.mockResolvedValueOnce({ ok: true, claim: { deadline: 1n, signature: "0x" } });
    await handleTelegramWebhookUpdate(rt as never, cb(6402, `clm:fazer:${MAINNET_PAYMENT_ID}`));

    expect(claimSignerMock).toHaveBeenCalledWith("mainnet");
    expect(ensureWalletMock).toHaveBeenCalledWith(
      expect.anything(),
      "u_sam",
      expect.anything(),
      expect.objectContaining({ networkMode: "mainnet" }),
    );
    expect(requestClaimMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ escrow: "0x000000000000000000000000000000000000b45e" }),
      expect.objectContaining({
        platform: "telegram",
        accountId: "500000001",
        paymentId: MAINNET_PAYMENT_ID,
        to: "0x3333333333333333333333333333333333333333",
        chain: "base",
        networkMode: "mainnet",
      }),
    );
    const done = sent.at(-1)!;
    expect(done.text).toContain("Claimed 0.00101156 SPACEX");
    expect(done.text).toContain("Wallet: your Fazer wallet (Base)");
    expect(done.text).not.toContain("(Arc)");
    expect(done.text).not.toContain("USDC");
    expect(sessions.get("500000001")).toBeUndefined();
  });

  it("mainnet external claim accepts a Base address, rejects bad ones, and says Base + symbol", async () => {
    const { rt, sessions, sent, tableRows } = mkRt();
    linkSam(tableRows, "mainnet");
    tableRows.set(payments, [mainnetStockRow()]);

    await handleTelegramWebhookUpdate(rt as never, cb(6501, "clm:pick:6017018"));
    await handleTelegramWebhookUpdate(rt as never, cb(6502, `clm:ext:${MAINNET_PAYMENT_ID}`));
    expect(sessions.get("500000001")?.state).toBe("awaiting_address");
    expect(sessions.get("500000001")?.payload.chain).toBe("base");
    expect(sent.at(-1)?.text).toContain("Paste your Base wallet address (0x...) for 0.00101156 SPACEX");

    // Bad address: rejected with validation error, session kept for a retry.
    await handleTelegramWebhookUpdate(rt as never, dmText(6503, "not-an-address"));
    expect(sent.at(-1)?.text).toContain("valid EVM 0x address");
    expect(sessions.get("500000001")?.state).toBe("awaiting_address");
    expect(requestClaimMock).not.toHaveBeenCalled();

    requestClaimMock.mockResolvedValueOnce({ ok: true, claim: { deadline: 1n, signature: "0x" } });
    await handleTelegramWebhookUpdate(rt as never, dmText(6504, BASE_TO));
    expect(requestClaimMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ to: BASE_TO, chain: "base", networkMode: "mainnet", externalAddress: undefined }),
    );
    expect(sent.at(-1)?.text).toContain("Claimed 0.00101156 SPACEX");
    expect(sent.at(-1)?.text).toContain("Network: Base");
    expect(sent.at(-1)?.text).toContain(`To: <code>${BASE_TO}</code>`);
  });

  it("a password-protected mainnet payment goes to the Mini App; a chat password is deleted, never echoed", async () => {
    const del = vi.fn(async () => { throw new Error("telegram 400"); });
    const { rt, sessions, sent, tableRows } = mkRt({ deleteMessage: del });
    tableRows.set(payments, [mainnetStockRow({ claimPasswordHash: "scrypt-hash" })]);

    await handleTelegramWebhookUpdate(rt as never, cb(6601, "clm:pick:6017018"));
    expect(sessions.get("500000001")?.state).toBe("awaiting_claim_password");
    expect(sent[0]?.text).toContain("Protected With Password");
    expect(sent[0]?.text).toContain("SPACEX");
    const appBtn = sent[0]?.reply_markup?.inline_keyboard?.[0]?.[0];
    expect(appBtn?.web_app?.url).toContain("/claim/");

    // A password typed in chat is best-effort deleted (even when delete rejects) and redirected.
    await handleTelegramWebhookUpdate(rt as never, dmText(6602, "s3cret-hunter2", { username: "sam_x" }));
    expect(del).toHaveBeenCalledWith(rt.botToken, 500000001, 6602);
    expect(requestClaimMock).not.toHaveBeenCalled();
    for (const m of sent) {
      expect(m.text ?? "").not.toContain("s3cret-hunter2");
      const urls = (m.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.web_app?.url ?? b.url ?? "");
      for (const u of urls) expect(u).not.toContain("s3cret-hunter2");
    }
  });

  it("deep link /start claim_<code> reaches a mainnet payment for a testnet-selected user", async () => {
    const { rt, sent, tableRows } = mkRt();
    linkSam(tableRows, "testnet");
    tableRows.set(payments, [mainnetStockRow()]);
    await handleTelegramWebhookUpdate(rt as never, dmMsg(6701, "/start claim_6017018"));
    expect(sent[0]?.text).toContain("0.00101156 SPACEX");
    expect(sent[0]?.text).toContain("Choose where to claim it");
    expect(sent[0]?.text).not.toContain("Testnet only");
  });

  it("empty state names no asset; stale pick and raced claim fail cleanly", async () => {
    const { rt, sent, tableRows } = mkRt();
    linkSam(tableRows, "testnet");
    await handleTelegramWebhookUpdate(rt as never, dmMsg(6801, "/claim"));
    expect(sent[0]?.text).toContain("no pending payments to claim");
    expect(sent[0]?.text).not.toContain("USDC");

    // Stale clm:pick for a payment that vanished: generic not-yours answer, no session.
    await handleTelegramWebhookUpdate(rt as never, cb(6802, "clm:pick:6017018"));
    expect(sent.at(-1)?.text).toBe("No claimable payment #6017018 for your Telegram account.");

    // The row is there but requestClaim refuses under its row lock (claimed/refunded meanwhile).
    tableRows.set(payments, [mainnetStockRow()]);
    requestClaimMock.mockResolvedValueOnce({ ok: false, reason: "not_claimable" });
    await handleTelegramWebhookUpdate(rt as never, cb(6803, `clm:fazer:${MAINNET_PAYMENT_ID}`));
    expect(sent.at(-1)?.text).toContain("Couldn't claim this payment");
  });

  it("claim_in_progress on a second tap never double-submits", async () => {
    const { rt, sent, tableRows } = mkRt();
    linkSam(tableRows, "testnet");
    tableRows.set(payments, [mainnetStockRow()]);
    requestClaimMock
      .mockResolvedValueOnce({ ok: true, claim: { deadline: 1n, signature: "0x" } })
      .mockResolvedValueOnce({ ok: false, reason: "claim_in_progress" });
    await handleTelegramWebhookUpdate(rt as never, cb(6901, `clm:fazer:${MAINNET_PAYMENT_ID}`));
    await handleTelegramWebhookUpdate(rt as never, cb(6902, `clm:fazer:${MAINNET_PAYMENT_ID}`));
    expect(requestClaimMock).toHaveBeenCalledTimes(2);
    expect(sent.at(-1)?.text).toContain("already being submitted");
  });

  it("an expired session falls back cleanly and another user's tap never consumes my session", async () => {
    const { rt, sessions, sent, tableRows } = mkRt();
    tableRows.set(payments, [mainnetStockRow()]);
    sessions.set("500000001", {
      state: "awaiting_address",
      payload: { paymentId: MAINNET_PAYMENT_ID, chain: "base" },
      expiresAt: new Date(NOW.getTime() - 1000),
    });
    await handleTelegramWebhookUpdate(rt as never, dmText(7001, BASE_TO));
    expect(sent.at(-1)?.text).toContain("Type /claim");
    expect(requestClaimMock).not.toHaveBeenCalled();

    // User B's callback creates only B's session; A's is untouched.
    sessions.set("500000001", {
      state: "awaiting_address",
      payload: { paymentId: MAINNET_PAYMENT_ID, chain: "base" },
      expiresAt: new Date(NOW.getTime() + 60_000),
    });
    await handleTelegramWebhookUpdate(rt as never, cb(7002, `clm:ext:${MAINNET_PAYMENT_ID}`, { id: 999000111 }));
    expect(sessions.get("999000111")?.state).toBe("awaiting_address");
    expect(sessions.get("500000001")?.payload.chain).toBe("base");
  });

  it("a stale clm:ch:<other> tap on a mainnet payment is refused, no bridge buttons anywhere", async () => {
    const { rt, sent, tableRows } = mkRt();
    linkSam(tableRows, "mainnet");
    tableRows.set(payments, [mainnetStockRow()]);
    await handleTelegramWebhookUpdate(rt as never, cb(7101, `clm:ch:arbitrum:${MAINNET_PAYMENT_ID}`));
    expect(sent.at(-1)?.text).toContain("isn't available");
    expect(requestClaimMock).not.toHaveBeenCalled();
  });
});
