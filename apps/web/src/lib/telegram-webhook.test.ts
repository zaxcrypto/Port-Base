import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const handleUpdateMock = vi.fn();

vi.mock("@/db/client", () => ({
  db: () => ({}),
  ensureDbWarm: async () => true,
}));

vi.mock("@/lib/telegram-bot", () => ({
  handleTelegramWebhookUpdate: (...args: unknown[]) => handleUpdateMock(...args),
}));

import { POST } from "@/app/api/webhooks/telegram/route";

describe("the Telegram webhook route", () => {
  const SECRET = "w".repeat(40);

  beforeEach(() => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:AAH-fake_token_for_tests_only_0123456789");
    vi.stubEnv("TELEGRAM_BOT_USERNAME", "DotsPayBot");
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", SECRET);
    vi.stubEnv("BETTER_AUTH_URL", "https://million-d.vercel.app");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "google");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    handleUpdateMock.mockReset();
    handleUpdateMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const sampleUpdate = (text = "/send 10 usdc") => ({
    update_id: 99,
    message: {
      message_id: 42,
      date: Math.floor(Date.now() / 1000),
      chat: { id: -1001, type: "supergroup" },
      from: { id: 5000000002, is_bot: false, first_name: "Sam" },
      text,
      entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }],
      reply_to_message: {
        message_id: 41,
        chat: { id: -1001, type: "supergroup" },
        from: { id: 123456789, is_bot: false, first_name: "Alice", username: "alice" },
        text: "lunch?",
      },
    },
  });

  const post = (body: unknown, secret: string | null = SECRET) =>
    POST(
      new Request("https://million-d.vercel.app/api/webhooks/telegram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}),
        },
        body: JSON.stringify(body),
      }),
    );

  it("refuses an update without the webhook's secret, and runs nothing", async () => {
    expect((await post(sampleUpdate(), null)).status).toBe(401);
    expect((await post(sampleUpdate(), "w".repeat(39) + "x")).status).toBe(401);
    expect(handleUpdateMock).not.toHaveBeenCalled();
  });

  it("forwards a verified update to the bot handler and answers 200", async () => {
    const update = sampleUpdate("/send 10 usdc");
    const res = await post(update);
    expect(res.status).toBe(200);
    expect(handleUpdateMock).toHaveBeenCalledTimes(1);
    expect(handleUpdateMock.mock.calls[0][1]).toEqual(update);
  });

  it("returns 200 even if downstream bot processing throws so Telegram does not infinitely retry", async () => {
    handleUpdateMock.mockRejectedValueOnce(new Error("transient rpc error"));
    const res = await post(sampleUpdate("/send 10 usdc"));
    expect(res.status).toBe(200);
  });
});
