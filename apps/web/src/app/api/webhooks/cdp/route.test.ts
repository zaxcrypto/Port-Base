import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const emitWalletBalanceEventMock = vi.fn().mockResolvedValue(undefined);
const notifyUserEmailMock = vi.fn();

vi.mock("next/server", () => ({ connection: async () => {} }));

vi.mock("@/db/client", () => ({
  ensureDbWarm: async () => true,
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [{ userId: "user-1" }] }),
      }),
    }),
  }),
}));

vi.mock("@/lib/wallet-events", () => ({
  emitWalletBalanceEvent: (...args: unknown[]) => emitWalletBalanceEventMock(...args),
}));

vi.mock("@/lib/transactional-emails", () => ({
  notifyUserEmail: (...args: unknown[]) => notifyUserEmailMock(...args),
  renderIncomingDepositEmail: () => ({}),
}));

vi.mock("@/lib/log", () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST } from "./route";

const SECRET = "cdp-route-test-secret";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const body = JSON.stringify({
  contract_address: USDC,
  parameters: { from: "0x1111111111111111111111111111111111111111", to: "0x2222222222222222222222222222222222222222", value: "1000000" },
  transaction_hash: "0x" + "ab".repeat(32),
  log_index: 0,
});

const v0Header = (text: string, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v0=${createHmac("sha256", SECRET).update(`${t}.${text}`).digest("hex")}`;

const request = (text: string, signature?: string) =>
  new Request("https://fazer.pro/api/webhooks/cdp", {
    method: "POST",
    headers: { "content-type": "application/json", ...(signature ? { "x-webhook-signature": signature } : {}) },
    body: text,
  });

describe("/api/webhooks/cdp POST", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CDP_WEBHOOK_SECRET", SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("accepts a properly signed v0 delivery", async () => {
    const res = await POST(request(body, v0Header(body)));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, matched: 1 });
    expect(emitWalletBalanceEventMock).toHaveBeenCalledWith("user-1");
  });

  it("rejects an unsigned or forged delivery with 401", async () => {
    expect((await POST(request(body))).status).toBe(401);
    expect((await POST(request(body, "t=1,v0=deadbeef"))).status).toBe(401);
    expect((await POST(request(body + "tampered", v0Header(body)))).status).toBe(401);
    expect(emitWalletBalanceEventMock).not.toHaveBeenCalled();
  });
});
