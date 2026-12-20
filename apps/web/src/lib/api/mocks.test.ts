import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimableResponse,
  claimResponse,
  linkedAccountResponse,
  linkedClaimableResponse,
  meResponse,
  paymentsResponse,
  sendResponse,
  settingsResponse,
  walletResponse,
  xResolveResponse,
  apiErrorBody,
  approvalsResponse,
  passkeyGrantResponse,
} from "./contract";
import { afterFee } from "../amount";
import { formatUsdc, parseUsdc } from "../chain";
import { fazerFee } from "../fees";
import { PLATFORMS } from "../platforms";
import { DEFAULT_POLICY } from "../policy";
import {
  MOCK,
  MOCK_PASSWORD,
  mockClaim,
  mockClaimable,
  mockMode,
  mockPasskeyGrant,
  mockPayment,
  mockResolve,
  mockSend,
  mockSetPassword,
  mockStartReset,
  mockUpdateSettings,
} from "./mocks";

// Amounts relative to the real policy, so changing the defaults (issue #9) never breaks these tests.
const SMALL = "2.5";
// Every payment authenticates now, so the smallest send there is exercises the approval path.
const TINY = "0.01";
const ABOVE_PASSKEY = TINY;
const OVER_DAILY = formatUsdc(DEFAULT_POLICY.dailyLimit + 1n);

const NOW = new Date("2026-10-10T06:00:00.000Z");

describe("mockMode", () => {
  it("is on only when DOTS_API_MOCKS=1 outside production", () => {
    expect(mockMode({ DOTS_API_MOCKS: "1", NODE_ENV: "development" })).toBe(true);
    expect(mockMode({ DOTS_API_MOCKS: "1", NODE_ENV: "test" })).toBe(true);
    expect(mockMode({ NODE_ENV: "development" })).toBe(false);
    expect(mockMode({ DOTS_API_MOCKS: "true", NODE_ENV: "development" })).toBe(false);
  });

  it("fails closed in production even when the flag is set", () => {
    expect(mockMode({ DOTS_API_MOCKS: "1", NODE_ENV: "production" })).toBe(false);
    expect(mockMode({ DOTS_API_MOCKS: "1", NODE_ENV: "test", VERCEL_ENV: "production" })).toBe(false);
  });
});

describe("fixtures", () => {
  it("match the response types the real routes return", () => {
    expect(() => meResponse.parse(MOCK.me)).not.toThrow();
    expect(() => approvalsResponse.parse(MOCK.approvals)).not.toThrow();
    expect(() => walletResponse.parse(MOCK.wallet)).not.toThrow();
    for (const linked of Object.values(MOCK.linked)) expect(() => linkedAccountResponse.parse(linked)).not.toThrow();
    expect(() => paymentsResponse.parse(MOCK.payments)).not.toThrow();
    expect(() => settingsResponse.parse(MOCK.settings)).not.toThrow();
  });

  it("charges 0% platform fee on Arc payments", () => {
    for (const p of MOCK.payments.payments) expect(p.fee, p.id).toBe(formatUsdc(fazerFee(parseUsdc(p.amount))));
    expect(MOCK.payments.payments.find((p) => p.id === "pay_held")?.fee).toBe("0");
  });

  it("cover every payment status the activity page has to render", () => {
    const seen = new Set(MOCK.payments.payments.map((p) => `${p.route}:${p.status}`));
    for (const s of ["direct:completed", "direct:pending", "escrow:held", "escrow:claimed", "escrow:refunded", "escrow:failed"]) {
      expect(seen.has(s), s).toBe(true);
    }
  });
});

describe("mockResolve", () => {
  it("returns a Fazer user and a non-Fazer user", () => {
    const onDots = mockResolve("jack");
    const offDots = mockResolve("newuser");
    expect(xResolveResponse.parse(onDots.body).onDots).toBe(true);
    expect(xResolveResponse.parse(offDots.body).onDots).toBe(false);
  });

  it("matches handles case-insensitively, as X does", () => {
    expect(mockResolve("JACK").status).toBe(200);
  });

  it("returns HANDLE_NOT_FOUND for handles that start with nobody", () => {
    const res = mockResolve("nobody_here");
    expect(res.status).toBe(404);
    expect(apiErrorBody.parse(res.body).error.code).toBe("HANDLE_NOT_FOUND");
  });

  it("treats anyone else as new to Fazer, with a stable made-up user ID", () => {
    const first = xResolveResponse.parse(mockResolve("Nibel_eth").body);
    expect(first).toMatchObject({ handle: "Nibel_eth", name: "Nibel_eth", avatarUrl: null, onDots: false });
    expect(xResolveResponse.parse(mockResolve("Nibel_eth").body).userId).toBe(first.userId);
    expect(xResolveResponse.parse(mockResolve("someone_else").body).userId).not.toBe(first.userId);
    expect(first.userId).not.toBe("12");
  });

  it("isn't fooled by handles that are also object property names", () => {
    const res = mockResolve("constructor");
    expect(res.status).toBe(200);
    expect(xResolveResponse.parse(res.body).onDots).toBe(false);
  });
});

describe("mockSend", () => {
  // A fresh key per call unless a test pins one, because the mock remembers keys like the real route.
  // Every send authenticates, so the mock password approves by default; pass `password: undefined`
  // (or a passkeyAssertion) to exercise the unapproved and passkey paths.
  const send = (
    handle: string,
    amount: string,
    extra: { passkeyAssertion?: string; password?: string; onAnotherSite?: boolean; idempotencyKey?: string } = {},
  ) => mockSend({ handle, amount, idempotencyKey: randomUUID(), refundDays: 7, replyClaim: false, password: MOCK_PASSWORD, ...extra }, NOW);

  it("pays a Fazer user directly", () => {
    const res = send("jack", "10");
    expect(res.status).toBe(200);
    const { payment } = sendResponse.parse(res.body);
    expect(payment).toMatchObject({ route: "direct", status: "pending", amount: "10", claimUrl: null, expiresAt: null });
    expect(payment.counterparty?.handle).toBe("jack");
  });

  it("escrows for someone outside the fixtures, like any account new to Fazer", () => {
    const { payment } = sendResponse.parse(send("someone_new", SMALL).body);
    expect(payment).toMatchObject({ route: "escrow", counterparty: { handle: "someone_new" } });
  });

  it("refuses a handle that doesn't exist on X", () => {
    expect(send("nobody", SMALL).status).toBe(404);
  });

  it("escrows for a non-Fazer user with a claim link, expiring after the refund days the sender chose", () => {
    const { payment } = sendResponse.parse(send("newuser", SMALL).body);
    expect(payment.route).toBe("escrow");
    if (payment.route !== "escrow") throw new Error("expected an escrow payment");
    expect(payment.claimUrl).toMatch(/\/claim\//);
    expect(payment.expiresAt).toBe("2026-10-17T06:00:00.000Z");
  });

  it("asks for an approval on every payment, even 0.01 USDC, and takes a passkey or the mock password", () => {
    const blocked = send("jack", ABOVE_PASSKEY, { password: undefined });
    expect(blocked.status).toBe(403);
    expect(apiErrorBody.parse(blocked.body).error.code).toBe("APPROVAL_REQUIRED");
    expect(send("jack", ABOVE_PASSKEY, { passkeyAssertion: "mock" }).status).toBe(200);
    expect(send("jack", ABOVE_PASSKEY, { password: MOCK_PASSWORD }).status).toBe(200);
    expect(apiErrorBody.parse(send("jack", ABOVE_PASSKEY, { password: "not it" }).body).error.code).toBe("PASSWORD_INVALID");
  });

  it("from inside another site, takes only a passkey, at any amount", () => {
    expect(apiErrorBody.parse(send("jack", "1", { onAnotherSite: true }).body).error.code).toBe("PASSKEY_REQUIRED");
    expect(apiErrorBody.parse(send("jack", "1", { onAnotherSite: true, password: MOCK_PASSWORD }).body).error.code).toBe("PASSKEY_REQUIRED");
    expect(send("jack", "1", { onAnotherSite: true, passkeyAssertion: "mock" }).status).toBe(200);
  });

  it("blocks payments past the daily limit, even with a passkey", () => {
    const res = send("jack", OVER_DAILY, { passkeyAssertion: "mock" });
    expect(res.status).toBe(422);
    expect(apiErrorBody.parse(res.body).error.code).toBe("OVER_DAILY_LIMIT");
  });

  it("returns the original payment when the same request is retried with the same key", () => {
    const key = randomUUID();
    const first = sendResponse.parse(send("jack", "1", { idempotencyKey: key }).body).payment;
    const retry = mockSend({ handle: "JACK", amount: "1.0", idempotencyKey: key, refundDays: 7, replyClaim: false }, new Date(NOW.getTime() + 60_000));
    expect(retry.status).toBe(200);
    expect(sendResponse.parse(retry.body).payment).toEqual(first);
  });

  it("refuses a reused key with a different recipient or amount", () => {
    const key = randomUUID();
    send("newuser", SMALL, { idempotencyKey: key });
    for (const [handle, amount] of [["jack", SMALL], ["newuser", "2.6"]] as const) {
      const res = send(handle, amount, { idempotencyKey: key });
      expect(res.status).toBe(409);
      expect(apiErrorBody.parse(res.body).error.code).toBe("CONFLICT");
    }
  });

  it("lets a payment blocked for a passkey be retried with the same key", () => {
    const key = randomUUID();
    expect(send("jack", ABOVE_PASSKEY, { idempotencyKey: key, password: undefined }).status).toBe(403);
    expect(send("jack", ABOVE_PASSKEY, { idempotencyKey: key, passkeyAssertion: "mock" }).status).toBe(200);
  });

  it("gives different keys different payments", () => {
    const a = sendResponse.parse(send("jack", "1").body).payment;
    const b = sendResponse.parse(send("jack", "1").body).payment;
    expect(a.id).not.toBe(b.id);
  });

  it("returns HANDLE_NOT_FOUND instead of guessing a recipient", () => {
    expect(apiErrorBody.parse(send("nobody_here", "1").body).error.code).toBe("HANDLE_NOT_FOUND");
  });
});

describe("mockPayment", () => {
  it("returns fixtures by ID and 404s for unknown IDs", () => {
    expect(mockPayment("pay_held", NOW).status).toBe(200);
    expect(apiErrorBody.parse(mockPayment("pay_nope", NOW).body).error.code).toBe("NOT_FOUND");
  });

  it("finds a payment made through mockSend and settles it after a few seconds", () => {
    const direct = sendResponse.parse(
      mockSend({ handle: "jack", amount: "1", idempotencyKey: randomUUID(), refundDays: 7, replyClaim: false, password: MOCK_PASSWORD }, NOW).body,
    ).payment;
    const escrow = sendResponse.parse(
      mockSend({ handle: "newuser", amount: "1", idempotencyKey: randomUUID(), refundDays: 7, replyClaim: false, password: MOCK_PASSWORD }, NOW).body,
    ).payment;

    expect(sendResponse.parse(mockPayment(direct.id, NOW).body).payment.status).toBe("pending");
    const later = new Date(NOW.getTime() + 5_000);
    const settledDirect = sendResponse.parse(mockPayment(direct.id, later).body).payment;
    const settledEscrow = sendResponse.parse(mockPayment(escrow.id, later).body).payment;
    expect(settledDirect.status).toBe("completed");
    expect(settledDirect.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(settledEscrow.status).toBe("held");
  });
});

describe("mockClaim", () => {
  it("lists the linked X account's waiting payments in the claim API's shape, each with the real fee", () => {
    const { status, body } = mockClaimable();
    expect(status).toBe(200);
    const claimable = claimableResponse.parse(body);
    expect(claimable.account).toEqual({ platform: "x", ...MOCK.linked.x.account });
    for (const p of claimable.payments.filter((x) => (x.token ?? "USDC") === "USDC")) {
      expect(p.fee).toBe(formatUsdc(fazerFee(parseUsdc(p.amount))));
      expect(p.receive).toBe(formatUsdc(parseUsdc(p.amount) - parseUsdc(p.fee)));
    }
  });

  it("claims into the Fazer wallet unless given an address, once per payment, and drops it from the list", () => {
    const [first, second] = claimableResponse.parse(mockClaimable().body).payments;
    const into = claimResponse.parse(mockClaim({ paymentId: first.id }, NOW).body);
    expect(into).toEqual({ paymentId: first.id, to: MOCK.wallet.wallet.address, deadline: "2026-10-10T06:15:00.000Z" });

    const elsewhere = "0x2222222222222222222222222222222222222222";
    expect(claimResponse.parse(mockClaim({ paymentId: second.id, destination: elsewhere }, NOW).body).to).toBe(elsewhere);

    expect(mockClaim({ paymentId: first.id }, NOW).status).toBe(404);
    expect(mockClaim({ paymentId: randomUUID() }, NOW).status).toBe(404);
    expect(claimableResponse.parse(mockClaimable().body).payments.map((p) => p.id)).not.toContain(first.id);
  });
});

describe("mockLinkedClaim", () => {
  // A fresh copy of the mocks, with nothing claimed by the tests above.
  let m: typeof import("./mocks");
  beforeEach(async () => {
    vi.resetModules();
    m = await import("./mocks");
  });

  it("lists what's waiting for each linked account, and only those, in the linked claim API's shape", () => {
    const { status, body } = m.mockLinkedClaimable();
    expect(status).toBe(200);
    const { accounts } = linkedClaimableResponse.parse(body);
    expect(accounts.map((a) => a.platform)).toEqual(PLATFORMS.filter((p) => m.MOCK.linked[p].account));
    expect(accounts[0]).toMatchObject({ platform: "x", ...m.MOCK.linked.x.account });
    // The same payments the X claim session sees, so claiming either way takes them off both lists.
    expect(accounts[0].payments).toHaveLength(3);
    expect(accounts[0].payments).toEqual(claimableResponse.parse(m.mockClaimable().body).payments);
    // Its last direct payment is the one the activity fixtures show received, at what arrived.
    const received = m.MOCK.payments.payments.find((p) => p.id === "pay_received")!;
    expect(accounts[0].lastDirect).toEqual({ receive: afterFee(received.amount, received.fee), at: received.createdAt });
  });

  it("claims only for a linked account, and only into the Fazer wallet", () => {
    const [waiting] = linkedClaimableResponse.parse(m.mockLinkedClaimable().body).accounts[0].payments;
    expect(claimResponse.parse(m.mockLinkedClaim({ platform: "x", paymentId: waiting.id }, NOW).body).to).toBe(m.MOCK.wallet.wallet.address);
    expect(m.mockLinkedClaim({ platform: "x", paymentId: waiting.id }, NOW).status).toBe(404);
    expect(m.mockLinkedClaim({ platform: "github", paymentId: randomUUID() }, NOW).status).toBe(404);
    expect(linkedClaimableResponse.parse(m.mockLinkedClaimable().body).accounts[0].payments.map((p) => p.id)).not.toContain(waiting.id);
  });
});

describe("mock approvals", () => {
  it("saves tighter settings, and asks for an approval for looser ones", () => {
    const tighter = { dailyLimit: "100", passkeyThreshold: "5" };
    // The deprecated threshold is ignored and always reported back as "0".
    expect(settingsResponse.parse(mockUpdateSettings(tighter).body).settings).toMatchObject({
      dailyLimit: "100",
      passkeyThreshold: "0",
    });
    const looser = { dailyLimit: "600", passkeyThreshold: "10" };
    expect(apiErrorBody.parse(mockUpdateSettings(looser).body).error.code).toBe("APPROVAL_REQUIRED");
    expect(mockUpdateSettings({ ...looser, password: MOCK_PASSWORD }).status).toBe(200);
    expect(apiErrorBody.parse(mockUpdateSettings({ dailyLimit: "500", passkeyThreshold: "10", xReplies: true }).body).error.code).toBe("APPROVAL_REQUIRED");
  });

  it("changes the password with the current one or a passkey, and refuses a weak new one", () => {
    expect(apiErrorBody.parse(mockSetPassword({ password: "a fine new phrase" }).body).error.code).toBe("APPROVAL_REQUIRED");
    expect(apiErrorBody.parse(mockSetPassword({ password: "a fine new phrase", currentPassword: "not it" }).body).error.code).toBe("PASSWORD_INVALID");
    expect(approvalsResponse.parse(mockSetPassword({ password: "a fine new phrase", currentPassword: MOCK_PASSWORD }).body).password.set).toBe(true);
    expect(mockSetPassword({ password: "a fine new phrase", passkeyAssertion: "mock" }).status).toBe(200);
    expect(apiErrorBody.parse(mockSetPassword({ password: "short", currentPassword: MOCK_PASSWORD }).body).error.code).toBe("PASSWORD_TOO_WEAK");
  });

  it("starts a reset that waits a day", () => {
    const { password } = approvalsResponse.parse(mockStartReset(NOW).body);
    expect(password.resetAfter).toBe("2026-10-11T06:00:00.000Z");
  });

  it("grants a passkey change for the password or a passkey", () => {
    expect(apiErrorBody.parse(mockPasskeyGrant({}, NOW).body).error.code).toBe("APPROVAL_REQUIRED");
    expect(passkeyGrantResponse.parse(mockPasskeyGrant({ password: MOCK_PASSWORD }, NOW).body).expiresAt).toBe("2026-10-10T06:05:00.000Z");
    expect(mockPasskeyGrant({ passkeyAssertion: "mock" }, NOW).status).toBe(200);
  });
});
