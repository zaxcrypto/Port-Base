import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { telegramBotSessions } from "@/db/schema";
import { handleTelegramWebhookUpdate } from "./telegram-bot";
import type { Database } from "@/db/client";

const consumeTokenMock = vi.fn();
const createOtpMock = vi.fn();

vi.mock("@/lib/two-step", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/two-step")>();
  return {
    ...mod,
    consumeSetupTokenForTelegram: (...args: unknown[]) => consumeTokenMock(...args),
    createTwoStepOtp: (...args: unknown[]) => createOtpMock(...args),
  };
});
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => ({ ok: true })) }));

const NOW = new Date("2027-01-02T12:00:00.000Z");

type SentBody = { chat_id: number | string; text: string };

function mkFakeDb(sessions: Map<string, unknown>) {
  const thenable = (rows: unknown[]) => {
    const p = Promise.resolve(rows) as Promise<unknown[]> & Record<string, unknown>;
    p.where = () => p;
    p.limit = async (n: number) => rows.slice(0, n);
    p.orderBy = () => p;
    return p;
  };
  const dbObj = {
    insert: () => ({
      values: (vals: Record<string, unknown>) => ({
        onConflictDoNothing: () => ({ returning: async () => [{ updateId: vals.updateId }] }),
        onConflictDoUpdate: () => ({ returning: async () => [{ count: 1 }] }),
        returning: async () => [{ ...vals }],
      }),
    }),
    select: () => ({
      from: (tbl: unknown) => thenable(tbl === telegramBotSessions ? [...sessions.values()] : []),
    }),
    update: () => ({ set: () => ({ where: async () => ({ returning: async () => [] }) }) }),
    delete: () => ({ where: async () => { sessions.clear(); } }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(dbObj),
  };
  return dbObj as unknown as Database;
}

function mkRt() {
  const sessions = new Map<string, unknown>();
  const sent: SentBody[] = [];
  const sendMessage = vi.fn(async (_t: string, body: SentBody) => {
    sent.push(body);
    return { sent: true, status: 200 };
  });
  const sendPhoto = vi.fn(async (_t: string, body: SentBody & { caption?: string }) => {
    sent.push({ ...body, text: body.caption ?? body.text });
    return { sent: true, status: 200, messageId: 7 };
  });
  const rt = {
    db: mkFakeDb(sessions),
    botToken: "999888777:AAH-fake_token_for_tests_only_0123456789",
    botUsername: "Usefazer_Bot",
    site: "https://million-d.vercel.app",
    now: () => NOW,
    sendMessage,
    sendPhoto,
    editMessage: vi.fn(async () => ({ sent: true, status: 200 })),
    editCaption: vi.fn(async () => ({ sent: true, status: 200 })),
    deleteMessage: vi.fn(async () => ({ deleted: true, status: 200 })),
  };
  return { rt, sent };
}

const startMsg = (id: number, payload?: string) => ({
  update_id: id,
  message: {
    message_id: id,
    date: Math.floor(NOW.getTime() / 1000),
    chat: { id: 500000001, type: "private" as const },
    from: { id: 500000001, first_name: "Sam", is_bot: false, username: "sam_x" },
    text: payload ? `/start ${payload}` : "/start",
    entities: [{ type: "bot_command", offset: 0, length: 6 }],
  },
});

describe("Telegram /start 2sv_<token> deep links", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://million-d.vercel.app");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "google");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    consumeTokenMock.mockReset();
    createOtpMock.mockReset();
    createOtpMock.mockResolvedValue({ otp: "483920" });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("a bare /start sends the welcome card and NEVER consumes a token or sends a 2SV OTP", async () => {
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, startMsg(7001));
    expect(sent.length).toBeGreaterThan(0);
    expect(consumeTokenMock).not.toHaveBeenCalled();
    expect(createOtpMock).not.toHaveBeenCalled();
    expect(sent.some((m) => /verification code/i.test(m.text))).toBe(false);
  });

  it("/start claim_<uuid> runs the claim flow and NEVER consumes a token or sends a 2SV OTP", async () => {
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, startMsg(7002, "claim_123e4567-e89b-42d3-a456-426614174000"));
    expect(consumeTokenMock).not.toHaveBeenCalled();
    expect(createOtpMock).not.toHaveBeenCalled();
    expect(sent.some((m) => /verification code/i.test(m.text))).toBe(false);
  });

  it("a valid 2sv token burns once, captures the numeric from.id, and sends the 6-digit OTP", async () => {
    consumeTokenMock.mockResolvedValue({
      ok: true,
      token: { id: "tok1", userId: "user-1", purpose: "setup" },
    });
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, startMsg(7003, "2sv_abcdefghijklmnopqrstuvwxyz"));

    expect(consumeTokenMock).toHaveBeenCalledTimes(1);
    const consumeArgs = consumeTokenMock.mock.calls[0][1] as Record<string, unknown>;
    // The permanent numeric user id - never the username - is what gets bound.
    expect(consumeArgs.telegramUserId).toBe("500000001");
    expect(consumeArgs.token).toBe("abcdefghijklmnopqrstuvwxyz");

    expect(createOtpMock).toHaveBeenCalledTimes(1);
    const otpArgs = createOtpMock.mock.calls[0][1] as Record<string, unknown>;
    expect(otpArgs.userId).toBe("user-1");
    expect(otpArgs.telegramUserId).toBe("500000001");
    expect(otpArgs.purpose).toBe("setup");

    const otpMsg = sent.find((m) => /verification code/i.test(m.text));
    expect(otpMsg).toBeDefined();
    expect(otpMsg!.text).toContain("483920");
    expect(otpMsg!.text).toContain("5 minutes");
    expect(otpMsg!.chat_id).toBe(500000001);
  });

  it("an invalid or expired token answers cleanly and NEVER sends an OTP", async () => {
    consumeTokenMock.mockResolvedValue({ ok: false, reason: "expired" });
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, startMsg(7004, "2sv_abcdefghijklmnopqrstuvwxyz"));
    expect(createOtpMock).not.toHaveBeenCalled();
    expect(sent.some((m) => /verification code/i.test(m.text))).toBe(false);
    expect(sent.some((m) => /invalid or expired/i.test(m.text))).toBe(true);
  });

  it("a reused token answers 'already used' and NEVER sends another OTP", async () => {
    consumeTokenMock.mockResolvedValue({ ok: false, reason: "used" });
    const { rt, sent } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, startMsg(7005, "2sv_abcdefghijklmnopqrstuvwxyz"));
    expect(createOtpMock).not.toHaveBeenCalled();
    expect(sent.some((m) => /verification code/i.test(m.text))).toBe(false);
    expect(sent.some((m) => /already used/i.test(m.text))).toBe(true);
  });

  it("non-token /start payloads never reach the 2SV flow", async () => {
    const { rt } = mkRt();
    await handleTelegramWebhookUpdate(rt as never, startMsg(7006, "2sv_short"));
    await handleTelegramWebhookUpdate(rt as never, startMsg(7007, "randompayload123"));
    expect(consumeTokenMock).not.toHaveBeenCalled();
  });
});
