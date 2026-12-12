import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const createHandoffMock = vi.fn(async () => "t".repeat(43));
const consumeHandoffMock = vi.fn();
const mintSessionCookieMock = vi.fn(async () => "better-auth.session_token=x; Path=/");

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: async () => null, clientIp: () => "203.0.113.7" }));
vi.mock("@/db/client", () => ({ db: () => ({}), ensureDbWarm: async () => true }));
vi.mock("@/lib/session", () => ({ mintSessionCookie: (...args: unknown[]) => mintSessionCookieMock(...(args as [])) }));
vi.mock("@/lib/tma-handoffs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tma-handoffs")>()),
  createHandoff: (...args: unknown[]) => createHandoffMock(...(args as [])),
  consumeHandoff: (...args: unknown[]) => consumeHandoffMock(...args),
}));

const { POST: handoff } = await import("./handoff/route");
const { POST: exchange } = await import("./exchange/route");

const BOT_TOKEN = "123456789:AAExamplEBotTokenForTestingPurposes12";
const CODE = "c".repeat(43);

/** Init data Telegram would sign for this bot, for Telegram user `id`, issued now. */
function initDataFor(id: number, botToken = BOT_TOKEN): string {
  const fields: Record<string, string> = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: "T" }) };
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  return new URLSearchParams({ ...fields, hash: createHmac("sha256", secret).update(check).digest("hex") }).toString();
}

const post = (body: unknown) =>
  new Request("http://localhost:3000/api/auth/tma", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const saved = process.env.TELEGRAM_BOT_TOKEN;
beforeAll(() => {
  process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN;
});
afterAll(() => {
  if (saved === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
  else process.env.TELEGRAM_BOT_TOKEN = saved;
});
beforeEach(() => {
  createHandoffMock.mockClear();
  consumeHandoffMock.mockReset();
  mintSessionCookieMock.mockClear();
});

describe("POST /api/auth/tma/handoff", () => {
  it("401s without init data, or with init data that doesn't verify, and makes no handoff", async () => {
    for (const body of [{}, { initData: "" }, { initData: "auth_date=1&hash=00" }, { initData: initDataFor(42, "987654321:AAOtherBotTokenForTestingPurposes") }]) {
      const res = await handoff(post(body));
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("UNAUTHORIZED");
    }
    expect(createHandoffMock).not.toHaveBeenCalled();
  });

  it("makes a handoff for the Telegram user the init data proves", async () => {
    const res = await handoff(post({ initData: initDataFor(1087968824) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ token: "t".repeat(43) });
    expect(createHandoffMock).toHaveBeenCalledWith(expect.anything(), "1087968824");
  });
});

describe("POST /api/auth/tma/exchange", () => {
  it("401s without valid init data or a well-formed code, never touching the handoff", async () => {
    for (const body of [{ code: CODE }, { code: CODE, initData: "auth_date=1&hash=00" }, { initData: initDataFor(1087968824) }, { code: "short", initData: initDataFor(1087968824) }]) {
      expect((await exchange(post(body))).status).toBe(401);
    }
    expect(consumeHandoffMock).not.toHaveBeenCalled();
    expect(mintSessionCookieMock).not.toHaveBeenCalled();
  });

  it("checks the code against the verified Telegram user, and mints no session for the wrong one", async () => {
    consumeHandoffMock.mockResolvedValueOnce({ ok: false, reason: "wrong_telegram_user" });
    const res = await exchange(post({ code: CODE, initData: initDataFor(5550001234) }));
    expect(res.status).toBe(401);
    expect(consumeHandoffMock).toHaveBeenCalledWith(expect.anything(), CODE, "5550001234");
    expect(mintSessionCookieMock).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("mints the (Google, not viaTelegram) session for the right Telegram user", async () => {
    consumeHandoffMock.mockResolvedValueOnce({ ok: true, userId: "user-1" });
    const res = await exchange(post({ code: CODE, initData: initDataFor(1087968824) }));
    expect(res.status).toBe(200);
    expect(consumeHandoffMock).toHaveBeenCalledWith(expect.anything(), CODE, "1087968824");
    expect(mintSessionCookieMock).toHaveBeenCalledWith("user-1");
    expect(res.headers.get("set-cookie")).toContain("better-auth.session_token=");
  });
});
