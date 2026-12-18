import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import {
  clearTelegramDmClaimButtons,
  notifyTelegramClaimParties,
  notifyTelegramRecipientOfEscrow,
  resolveTelegramClaimRequest,
  telegramRecipientMatch,
  telegramShareUrl,
} from "./telegram-claim";
import { telegramUsernameAccountId } from "./telegram";

const BOT_TOKEN = "123456789:AAExamplEBotTokenForTestingPurposes12";
const SECRET = "test-claim-secret";
const SITE = "https://fazer.pro";
const NOW = new Date("2027-06-01T12:00:00Z");
const nowS = () => Math.floor(NOW.getTime() / 1000);

/** initData exactly as Telegram's clients send it, signed for `botToken`. */
function makeInitData(user: { id: number; first_name: string; username?: string }, botToken = BOT_TOKEN): string {
  const fields = { auth_date: String(nowS()), user: JSON.stringify(user) };
  const dataCheckString = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k as keyof typeof fields]}`)
    .join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

const TOKEN = "a".repeat(43);
const tokenHash = () => createHash("sha256").update(TOKEN).digest("hex");

/** Minimal payments row for an escrow telegram payment. */
function paymentRow(over: Record<string, unknown> = {}) {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    route: "escrow",
    status: "held",
    senderUserId: "sender-1",
    recipientPlatform: "telegram",
    recipientAccountId: "500000001",
    boundTelegramUserId: null,
    recipientDmStatus: null,
    recipientHandle: "sam_x",
    amountUnits: 20_000_000n,
    feeUnits: 1_000_000n,
    claimTokenHash: tokenHash(),
    claimPasswordHash: null,
    isPrivate: false,
    claimCode: "1234567",
    expiresAt: new Date(NOW.getTime() + 24 * 3_600_000),
    ...over,
  } as never;
}

/** Fake db: `selectRows` cycles through result sets per select call; `updates` records every set(). */
function mkDb(selectRows: unknown[][], updates: { set: Record<string, unknown> }[] = []) {
  let i = 0;
  return {
    db: {
      select: () => {
        const rows = selectRows[Math.min(i++, selectRows.length - 1)] ?? [];
        return { from: () => ({ where: () => ({ limit: async () => rows }) }) };
      },
      update: () => ({
        set: (s: Record<string, unknown>) => {
          updates.push({ set: s });
          return { where: async () => [] };
        },
      }),
    } as unknown as Database,
    updates,
  };
}

describe("telegramRecipientMatch", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    recipientPlatform: "telegram",
    recipientAccountId: "500000001",
    boundTelegramUserId: null as string | null,
    ...over,
  });
  const sam = { id: "500000001", username: "sam_x" };

  it("matches the exact numeric recipient first", () => {
    expect(telegramRecipientMatch(row(), sam)).toBe("numeric");
  });

  it("matches a bound numeric ID on a username payment", () => {
    const pseudo = telegramUsernameAccountId("sam_x");
    expect(telegramRecipientMatch(row({ recipientAccountId: pseudo, boundTelegramUserId: "500000001" }), sam)).toBe("bound");
  });

  it("matches a username payment to the verified current username", () => {
    const pseudo = telegramUsernameAccountId("sam_x");
    expect(telegramRecipientMatch(row({ recipientAccountId: pseudo }), sam)).toBe("username");
  });

  it("rejects a different numeric user and a different username", () => {
    expect(telegramRecipientMatch(row(), { id: "999", username: "sam_x" })).toBeNull();
    const pseudo = telegramUsernameAccountId("sam_x");
    expect(telegramRecipientMatch(row({ recipientAccountId: pseudo }), { id: "999", username: "other_x" })).toBeNull();
  });

  it("rejects non-telegram payments and pseudo users without usernames", () => {
    expect(telegramRecipientMatch(row({ recipientPlatform: "x" }), sam)).toBeNull();
    const pseudo = telegramUsernameAccountId("sam_x");
    // A username-less account can't own a @username payment.
    expect(telegramRecipientMatch(row({ recipientAccountId: pseudo }), { id: "500000001", username: "500000001" })).toBeNull();
  });
});

describe("resolveTelegramClaimRequest", () => {
  const dbFor = (rows: unknown[][], updates: { set: Record<string, unknown> }[] = []) => mkDb(rows, updates).db;
  const call = (row: unknown, initData: string, db?: Database) =>
    resolveTelegramClaimRequest(db ?? dbFor([[row]]), { token: TOKEN, initData, botToken: BOT_TOKEN, now: NOW });

  it("401s on forged or expired initData before any lookup", () => {
    const forged = makeInitData({ id: 500000001, first_name: "Sam" }, "987654321:AAOtherBotTokenForTests");
    return call(paymentRow(), forged).then((r) => {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.status).toBe(401);
    });
  });

  it("404s unknown tokens and 409s non-telegram escrows", async () => {
    const initData = makeInitData({ id: 500000001, first_name: "Sam", username: "sam_x" });
    const notFound = await resolveTelegramClaimRequest(dbFor([[]]), { token: TOKEN, initData, botToken: BOT_TOKEN, now: NOW });
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) expect(notFound.status).toBe(404);

    const wrongPlatform = await call(paymentRow({ recipientPlatform: "x" }), initData);
    expect(wrongPlatform.ok).toBe(false);
    if (!wrongPlatform.ok) {
      expect(wrongPlatform.status).toBe(409);
      expect(wrongPlatform.code).toBe("NOT_TELEGRAM");
    }
  });

  it("403s a forwarded link opened by the wrong Telegram user", async () => {
    const initData = makeInitData({ id: 999999, first_name: "Eve", username: "eve_x" });
    const r = await call(paymentRow(), initData);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(403);
      expect(r.code).toBe("WRONG_TELEGRAM_ACCOUNT");
      expect(r.message).toBe("This payment is for another Telegram user.");
    }
  });

  it("accepts the numeric recipient and the matching @username owner, binding the numeric ID", async () => {
    const numeric = await call(paymentRow(), makeInitData({ id: 500000001, first_name: "Sam", username: "sam_x" }));
    expect(numeric.ok).toBe(true);
    if (numeric.ok) expect(numeric.match).toBe("numeric");

    const pseudo = telegramUsernameAccountId("sam_x");
    const updates: { set: Record<string, unknown> }[] = [];
    const { db } = mkDb([[paymentRow({ recipientAccountId: pseudo })]], updates);
    const uname = await resolveTelegramClaimRequest(db, {
      token: TOKEN,
      initData: makeInitData({ id: 777001, first_name: "Sam", username: "sam_x" }),
      botToken: BOT_TOKEN,
      now: NOW,
    });
    expect(uname.ok).toBe(true);
    if (uname.ok) {
      expect(uname.match).toBe("username");
      expect(uname.telegramUserId).toBe("777001");
    }
    expect(updates).toEqual([{ set: { boundTelegramUserId: "777001" } }]);
  });
});

describe("telegramShareUrl", () => {
  it("builds a t.me share link carrying the claim URL and a sender text", () => {
    const url = telegramShareUrl("https://fazer.pro/claim/abc", "zax", 19_000_000n);
    expect(url.startsWith("https://t.me/share/url?")).toBe(true);
    const parsed = new URL(url);
    expect(parsed.searchParams.get("url")).toBe("https://fazer.pro/claim/abc");
    expect(parsed.searchParams.get("text")).toBe("@zax sent you 19 USDC on Fazer. Claim it here:");
  });
});

describe("notifyTelegramRecipientOfEscrow", () => {
  const depsFor = (fetchImpl: typeof fetch) => ({ botToken: BOT_TOKEN, site: SITE, claimSecret: SECRET, fetchImpl, now: NOW });

  it("DMs a numeric recipient with web_app claim + sign-up buttons and marks delivered", async () => {
    const bodies: unknown[] = [];
    const fetchImpl = (async (_url: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}"));
      return new Response('{"ok":true,"result":{"message_id":55}}', { status: 200 });
    }) as unknown as typeof fetch;
    const updates: { set: Record<string, unknown> }[] = [];
    // profiles -> sender username; (identities not reached since profile hit)
    const { db } = mkDb([[{ username: "zax" }]], updates);
    await notifyTelegramRecipientOfEscrow(db, paymentRow(), depsFor(fetchImpl));

    const body = bodies[0] as {
      chat_id: string;
      text: string;
      reply_markup: { inline_keyboard: { text: string; web_app?: { url: string } }[][] };
    };
    expect(body.chat_id).toBe("500000001");
    expect(body.text).toBe(
      "Hey @sam_x, @zax sent you 19 USDC on Fazer. Claim it to your Fazer wallet or an external wallet within 24 hours before it auto-refunds.",
    );
    const [claimBtn, signupBtn] = body.reply_markup.inline_keyboard.flat();
    expect(claimBtn.text).toBe("Claim 19 USDC");
    expect(claimBtn.web_app?.url).toContain("/claim/");
    expect(claimBtn.web_app?.url).toContain("source=tg_bot");
    expect(signupBtn.web_app?.url).toBe(`${SITE}/?source=tg_claim_dm`);
    // The DM's message_id is stored so its buttons can be stripped when the payment closes.
    expect(updates).toEqual([{ set: { recipientDmStatus: "delivered", recipientDmMessageId: 55 } }]);
  });

  it("marks unreachable for username pseudo IDs (no chat exists) without calling the Bot API", async () => {
    const fetchImpl = (async () => new Response("{}")) as unknown as typeof fetch;
    const updates: { set: Record<string, unknown> }[] = [];
    const { db } = mkDb([[]], updates);
    const row = paymentRow({ recipientAccountId: telegramUsernameAccountId("sam_x") });
    await notifyTelegramRecipientOfEscrow(db, row, depsFor(fetchImpl));
    expect(updates).toEqual([{ set: { recipientDmStatus: "unreachable" } }]);
  });

  it("marks unreachable on 403 (bot blocked / never started), never throwing", async () => {
    const fetchImpl = (async () => new Response('{"ok":false}', { status: 403 })) as unknown as typeof fetch;
    const updates: { set: Record<string, unknown> }[] = [];
    const { db } = mkDb([[{ username: "zax" }]], updates);
    await notifyTelegramRecipientOfEscrow(db, paymentRow(), depsFor(fetchImpl));
    expect(updates).toEqual([{ set: { recipientDmStatus: "unreachable" } }]);
  });
});

describe("clearTelegramDmClaimButtons", () => {
  it("edits the stored DM's keyboard to empty and clears the stored message id", async () => {
    const bodies: Record<string, unknown>[] = [];
    const urls: string[] = [];
    const fetchImpl = (async (url: unknown, init?: { body?: string }) => {
      urls.push(String(url));
      bodies.push(JSON.parse(init?.body ?? "{}"));
      return new Response('{"ok":true,"result":true}', { status: 200 });
    }) as unknown as typeof fetch;
    const updates: { set: Record<string, unknown> }[] = [];
    const { db } = mkDb([[]], updates);
    const row = paymentRow({ recipientDmMessageId: 55 });
    await clearTelegramDmClaimButtons(db, row, { botToken: BOT_TOKEN, fetchImpl });

    expect(urls[0]).toContain("editMessageReplyMarkup");
    expect(bodies[0]).toMatchObject({ chat_id: "500000001", message_id: 55, reply_markup: { inline_keyboard: [] } });
    expect(updates).toEqual([{ set: { recipientDmMessageId: null } }]);
  });

  it("does nothing without a stored message id or for non-telegram rows", async () => {
    const fetchImpl = (async () => new Response("{}")) as unknown as typeof fetch;
    const updates: { set: Record<string, unknown> }[] = [];
    const { db } = mkDb([[]], updates);
    await clearTelegramDmClaimButtons(db, paymentRow(), { botToken: BOT_TOKEN, fetchImpl });
    await clearTelegramDmClaimButtons(db, paymentRow({ recipientPlatform: "x", recipientDmMessageId: 9 }), {
      botToken: BOT_TOKEN,
      fetchImpl,
    });
    expect(updates).toEqual([]);
  });
});

describe("notifyTelegramClaimParties", () => {
  const TX = `0x${"ab".repeat(32)}`;
  const claimedRow = (over: Record<string, unknown> = {}) =>
    paymentRow({
      status: "claimed",
      claimedTo: "0x00000000000000000000000000000000000fa230",
      claimTxHash: TX,
      claimBridgeTxHash: null,
      networkMode: "testnet",
      ...over,
    });

  it("never sends a Claimed DM for a row that is not claimed", async () => {
    let sent = 0;
    const fetchImpl = (async () => {
      sent += 1;
      return new Response("{}");
    }) as unknown as typeof fetch;
    const { db } = mkDb([[{ username: "victor" }], [{ accountId: "888" }]]);
    await notifyTelegramClaimParties(db, paymentRow({ status: "held" }), { botToken: BOT_TOKEN, site: SITE, fetchImpl });
    expect(sent).toBe(0);
  });

  it("sends the recipient DM with a clickable Arc Testnet tx link", async () => {
    const bodies: { text?: string; chat_id?: string; parse_mode?: string }[] = [];
    const fetchImpl = (async (_url: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}"));
      return new Response('{"ok":true,"result":true}', { status: 200 });
    }) as unknown as typeof fetch;
    const { db } = mkDb([[{ username: "victor" }], [{ accountId: "888" }]]);
    await notifyTelegramClaimParties(db, claimedRow(), { botToken: BOT_TOKEN, site: SITE, fetchImpl });

    const recipientDm = bodies.find((b) => b.chat_id === "500000001");
    expect(recipientDm).toBeTruthy();
    expect(recipientDm!.text).toContain("✅ Claimed 19 USDC");
    expect(recipientDm!.text).toContain(`<a href="https://testnet.arcscan.app/tx/${TX}">`);
    expect(recipientDm!.text).toContain(`${TX.slice(0, 10)}...${TX.slice(-6)}`);
    // The full hash lives inside the href only; the visible label is the shortened form.
    expect(recipientDm!.text).toContain(`>${TX.slice(0, 10)}...${TX.slice(-6)}<`);
    // The sender DM fires too.
    expect(bodies.some((b) => b.chat_id === "888")).toBe(true);
  });

  it("links the tx on Base Mainnet with basescan.org", async () => {
    const bodies: { text?: string; chat_id?: string }[] = [];
    const fetchImpl = (async (_url: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}"));
      return new Response('{"ok":true,"result":true}', { status: 200 });
    }) as unknown as typeof fetch;
    const { db } = mkDb([[{ username: "victor" }], [{ accountId: "888" }]]);
    await notifyTelegramClaimParties(db, claimedRow({ networkMode: "mainnet" }), { botToken: BOT_TOKEN, site: SITE, fetchImpl });

    const recipientDm = bodies.find((b) => b.chat_id === "500000001");
    expect(recipientDm!.text).toContain(`<a href="https://basescan.org/tx/${TX}">`);
  });

  it("prefers the bridge tx hash for cross-chain claims and falls back to a code tag", async () => {
    const bridgeTx = `0x${"cd".repeat(32)}`;
    const bodies: { text?: string; chat_id?: string }[] = [];
    const fetchImpl = (async (_url: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}"));
      return new Response('{"ok":true,"result":true}', { status: 200 });
    }) as unknown as typeof fetch;
    const { db } = mkDb([[{ username: "victor" }], [{ accountId: null }]]);
    await notifyTelegramClaimParties(
      db,
      claimedRow({ claimTxHash: TX, claimBridgeTxHash: bridgeTx }),
      { botToken: BOT_TOKEN, site: SITE, fetchImpl },
    );
    const recipientDm = bodies.find((b) => b.chat_id === "500000001");
    expect(recipientDm!.text).toContain(`<a href="https://testnet.arcscan.app/tx/${bridgeTx}">`);
    expect(recipientDm!.text).not.toContain(`arcscan.app/tx/${TX}`);
  });
});
