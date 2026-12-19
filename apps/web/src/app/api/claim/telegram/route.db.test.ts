import { randomUUID } from "node:crypto";
import { createHash, createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { identities, payments, users, wallets } from "@/db/schema";
import { describeDb, freshDatabase } from "@/db/testing";
import { USDC_ADDRESS } from "@/lib/chain";
import { claimToken, recipientKey } from "@/lib/escrow";
import { telegramUsernameAccountId } from "@/lib/telegram";
import type { Hex } from "viem";

/**
 * Route-level coverage of the Telegram Mini App claim flow against a real database:
 * initData forgery, forwarded links, the claim-password lockout, destination validation,
 * and the atomic claim signature path (concurrent claims sign idempotently, never twice).
 */

const BOT_TOKEN = "123456789:AAExamplEBotTokenForTestingPurposes12";
const ESCROW = "0x00000000000000000000000000000000000e5c21";

// Each seeded deposit needs its own id within the shared escrow - the table
// keys (escrow_address, escrow_deposit_id) and isolation is per file, not per test.
let depositId = 7n;
const nextDepositId = () => depositId++;
const SIGNER_KEY = `0x${"ab".repeat(32)}` as const;
const RELAYER = "0x00000000000000000000000000000000000beef0";
const FAZER_WALLET = "0x00000000000000000000000000000000000fa230";
const NOW = new Date("2027-06-01T12:00:00Z");

let testDb: Database;
const senderId = randomUUID();
const linkedUserId = randomUUID();
let sessionUserId: string | null = null;

vi.mock("@/db/client", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/db/client")>();
  return { ...mod, db: () => testDb };
});
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => (sessionUserId ? { id: sessionUserId } : new Response(null, { status: 401 }))),
  requireUserAllowingSetup: vi.fn(async () => (sessionUserId ? { id: sessionUserId } : new Response(null, { status: 401 }))),
  currentUser: vi.fn(async () => (sessionUserId ? { id: sessionUserId } : null)),
}));
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...mod, limitRequest: vi.fn(async () => null) };
});
vi.mock("@/lib/claim-bridge", () => ({
  submitAndSettleClaim: vi.fn(async () => {}),
  nudgePendingDeposits: vi.fn(async () => {}),
  nudgeClaimSettlement: vi.fn(async () => {}),
}));
vi.mock("@/lib/circle", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/circle")>();
  return {
    ...mod,
    circleWalletProvider: { validateStoredWallet: undefined },
    getRelayerArcAddress: vi.fn(async () => RELAYER),
  };
});
vi.mock("@/lib/wallets", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/wallets")>();
  return { ...mod, ensureWallet: vi.fn(async () => ({ address: FAZER_WALLET, userId: linkedUserId })) };
});

import { POST as previewPost } from "./preview/route";
import { POST as verifyPost } from "./verify-password/route";
import { POST as claimPost } from "./route";
import { GET as statusGet } from "../status/[id]/route";

// Routes invoke the real handlers here, not through Next's pipeline, so after() has no request
// scope. The chain settlement it schedules is post-response work the tests never wait for.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: () => undefined };
});

const req = (path: string, body: unknown, networkMode = "testnet") =>
  new NextRequest(`https://fazer.example${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-fazer-network-mode": networkMode },
    body: JSON.stringify(body),
  });

const preview = (body: unknown) => previewPost(req("/api/claim/telegram/preview", body));
const verifyPwd = (body: unknown) => verifyPost(req("/api/claim/telegram/verify-password", body));
const claim = (body: unknown) => claimPost(req("/api/claim/telegram", body));
const claimOn = (body: unknown, networkMode: string) => claimPost(req("/api/claim/telegram", body, networkMode));

function makeInitData(user: { id: number; first_name: string; username?: string }, authDate = Math.floor(NOW.getTime() / 1000)): string {
  const fields = { auth_date: String(authDate), user: JSON.stringify(user) };
  const dataCheckString = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k as keyof typeof fields]}`)
    .join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

const CLAIM_SECRET = "claim-link-secret-for-tests-0123456789";

async function seedEscrow(p: {
  accountId: string;
  handle: string;
  password?: string;
  status?: string;
  bound?: string;
}) {
  const id = randomUUID();
  const token = claimToken(id, CLAIM_SECRET);
  const salt = `0x${randomUUID().replaceAll("-", "").padEnd(64, "0")}` as Hex;
  await testDb.insert(payments).values({
    id,
    senderUserId: senderId,
    idempotencyKey: randomUUID(),
    requestFingerprint: `h|${id}`,
    recipientPlatform: "telegram",
    recipientAccountId: p.accountId,
    recipientHandle: p.handle,
    boundTelegramUserId: p.bound ?? null,
    route: "escrow",
    status: (p.status ?? "held") as "held",
    tokenAddress: USDC_ADDRESS,
    amountUnits: 20_000_000n,
    feeUnits: 1_000_000n,
    escrowSalt: salt,
    escrowRecipientKey: recipientKey("telegram", p.accountId, salt),
    escrowAddress: ESCROW,
    escrowDepositId: nextDepositId(),
    refundDays: 1,
    expiresAt: new Date(NOW.getTime() + 24 * 3_600_000),
    claimTokenHash: createHash("sha256").update(token).digest("hex"),
    claimPasswordHash: p.password ? await hashPassword(p.password) : null,
    networkMode: "testnet",
    isPrivate: false,
  });
  return { id, token };
}

describeDb("claim/telegram mini app routes", () => {
  let t: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://fazer.example");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("GOOGLE_CLIENT_ID", "test-google-client-id");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-google-client-secret");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", BOT_TOKEN);
    vi.stubEnv("ESCROW_LIVE_ADDRESS", ESCROW);
    vi.stubEnv("ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY", SIGNER_KEY);
    vi.stubEnv("CLAIM_LINK_SECRET", CLAIM_SECRET);
    vi.stubEnv("ESCROW_LIVE_DEPLOY_BLOCK", "1");
    vi.stubEnv("ESCROW_TESTNET_ADDRESS", ESCROW);
    vi.stubEnv("ESCROW_TESTNET_CLAIM_SIGNER_PRIVATE_KEY", SIGNER_KEY);
    vi.stubEnv("ESCROW_TESTNET_DEPLOY_BLOCK", "1");
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    t = await freshDatabase();
    testDb = t.db;
    await t.db.insert(users).values({ id: senderId, name: "Sender", email: "sender@example.com" });
    await t.db.insert(users).values({ id: linkedUserId, name: "Linked", email: "linked@example.com" });
    await t.db.insert(wallets).values({
      userId: linkedUserId,
      circleWalletId: "cw-1",
      circleIdempotencyKey: randomUUID(),
      address: FAZER_WALLET,
    });
    await t.db.insert(identities).values({
      userId: linkedUserId,
      platform: "telegram",
      accountId: "5513112588",
      username: "linked_tg",
    });
  });
  afterAll(async () => {
    vi.useRealTimers();
    await t?.drop();
    vi.unstubAllEnvs();
  });

  it("rejects forged initData with 401 before any lookup", async () => {
    const { token } = await seedEscrow({ accountId: "5513112588", handle: "linked_tg" });
    const fields = { auth_date: String(Math.floor(NOW.getTime() / 1000)), user: JSON.stringify({ id: 5513112588, first_name: "Eve" }) };
    const forged = new URLSearchParams({ ...fields, hash: "0".repeat(64) }).toString();
    const res = await preview({ token, initData: forged });
    expect(res.status).toBe(401);
  });

  it("rejects a forwarded link opened by the wrong Telegram user with a generic 403", async () => {
    const { token } = await seedEscrow({ accountId: "5513112588", handle: "linked_tg" });
    const res = await preview({ token, initData: makeInitData({ id: 999999, first_name: "Eve", username: "eve_x" }) });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("WRONG_TELEGRAM_ACCOUNT");
  });

  it("lets the numeric recipient preview, and binds a @username payment to the proven ID", async () => {
    const { token } = await seedEscrow({ accountId: "5513112588", handle: "linked_tg" });
    const res = await preview({ token, initData: makeInitData({ id: 5513112588, first_name: "Sam", username: "linked_tg" }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { payment?: { receive?: string; senderHandle?: string }; canClaimToFazer?: boolean };
    expect(body.payment?.receive).toBe("19");
    expect(body.canClaimToFazer).toBe(true);

    // A @username payment: the verified holder of that username claims, binding their numeric ID.
    const pseudo = telegramUsernameAccountId("newbie_tg");
    const { id, token: token2 } = await seedEscrow({ accountId: pseudo, handle: "newbie_tg" });
    const res2 = await preview({ token: token2, initData: makeInitData({ id: 777001, first_name: "New", username: "newbie_tg" }) });
    expect(res2.status).toBe(200);
    const [row] = await testDb.select({ bound: payments.boundTelegramUserId }).from(payments).where(eq(payments.id, id));
    expect(row.bound).toBe("777001");

    // A later sign-in by the same bound ID (even after a username change) still matches.
    const res3 = await preview({ token: token2, initData: makeInitData({ id: 777001, first_name: "New", username: "renamed_tg" }) });
    expect(res3.status).toBe(200);

    // The recycled-username attack: the username changes hands after binding, and its new holder
    // presents a fresh, perfectly valid sign-in. It must match nothing - not the preview, not the
    // claim - because the payment already belongs to the original numeric owner.
    const res4 = await preview({ token: token2, initData: makeInitData({ id: 777999, first_name: "Squatter", username: "newbie_tg" }) });
    expect(res4.status).toBe(403);
  });

  it("verifies the claim password with lockout after 5 wrong guesses", async () => {
    const { token } = await seedEscrow({ accountId: "777002", handle: "pwd_tg", password: "right-password-9" });
    const initData = makeInitData({ id: 777002, first_name: "Pwd" });

    for (let i = 0; i < 5; i++) {
      const res = await verifyPwd({ token, initData, password: "wrong-password" });
      expect([403, 429]).toContain(res.status);
    }
    const locked = await verifyPwd({ token, initData, password: "right-password-9" });
    expect(locked.status).toBe(429);
    const lockedBody = (await locked.json()) as { error?: { code?: string } };
    expect(lockedBody.error?.code).toBe("PASSWORD_LOCKED");
  });

  it("claims to an external 0x destination atomically; a second destination claim can't win", async () => {
    const { id, token } = await seedEscrow({ accountId: "777003", handle: "ext_tg" });
    const initData = makeInitData({ id: 777003, first_name: "Ext" });
    const dest = "0x1111111111111111111111111111111111111111";

    const bad = await claim({ token, initData, destination: "not-an-address" });
    expect(bad.status).toBe(400);
    const zero = await claim({ token, initData, destination: "0x0000000000000000000000000000000000000000" });
    expect(zero.status).toBe(400);

    const ok = await claim({ token, initData, destination: dest });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { to?: string; paymentId?: string };
    expect(body.to?.toLowerCase()).toBe(dest);
    expect(body.paymentId).toBe(id);

    const [row] = await testDb
      .select({ claimedTo: payments.claimedTo, signature: payments.claimSignature })
      .from(payments)
      .where(eq(payments.id, id));
    expect(row.claimedTo?.toLowerCase()).toBe(dest);
    expect(row.signature).toMatch(/^0x[0-9a-f]{130}$/);

    // A concurrent-style second claim to a different destination loses to the signature already held.
    const second = await claim({ token, initData, destination: "0x2222222222222222222222222222222222222222" });
    expect(second.status).toBe(409);
  });

  it("requires a Fazer wallet link or session for the wallet claim, and claims for the linked user", async () => {
    const { id, token } = await seedEscrow({ accountId: "777004", handle: "wallet_tg" });
    const initData = makeInitData({ id: 777004, first_name: "W" });

    sessionUserId = null;
    const denied = await claim({ token, initData });
    expect(denied.status).toBe(403);
    const deniedBody = (await denied.json()) as { error?: { code?: string } };
    expect(deniedBody.error?.code).toBe("FAZER_ACCOUNT_REQUIRED");

    // The linked Telegram account claims into its Fazer wallet.
    const { token: token2 } = await seedEscrow({ accountId: "5513112588", handle: "linked_tg" });
    const linked = await claim({ token: token2, initData: makeInitData({ id: 5513112588, first_name: "Sam" }) });
    expect(linked.status).toBe(200);
    const linkedBody = (await linked.json()) as { to?: string };
    expect(linkedBody.to?.toLowerCase()).toBe(FAZER_WALLET);
    expect(id).not.toBe(token2);
  });

  it("denies a signed-in but unlinked Telegram user a Fazer wallet claim", async () => {
    // Regression: an ambient Fazer session used to satisfy the wallet claim even when the
    // Telegram account was linked to nobody, claiming into a stranger's signed-in wallet.
    const { token } = await seedEscrow({ accountId: "777005", handle: "stray_tg" });
    const initData = makeInitData({ id: 777005, first_name: "Stray" });

    sessionUserId = senderId;
    try {
      const prev = await preview({ token, initData });
      expect(prev.status).toBe(200);
      const prevBody = (await prev.json()) as { canClaimToFazer?: boolean; signedIn?: boolean };
      expect(prevBody.canClaimToFazer).toBe(false);
      expect(prevBody.signedIn).toBe(true);

      const denied = await claim({ token, initData });
      expect(denied.status).toBe(403);
      const deniedBody = (await denied.json()) as { error?: { code?: string } };
      expect(deniedBody.error?.code).toBe("FAZER_ACCOUNT_REQUIRED");
    } finally {
      sessionUserId = null;
    }
  });

  it("never gates on the request network header - the payment row's own mode drives the claim", async () => {
    // Regression: the Mini App used to 403 whenever the header said mainnet, which also blocked
    // mainnet rows entirely. Now the row drives everything, so even a mismatched header (a user whose
    // app setting is mainnet opening a testnet claim link) claims fine, signed for the row's chain.
    const { token } = await seedEscrow({ accountId: "5513112588", handle: "any_mode_tg" });
    const initData = makeInitData({ id: 5513112588, first_name: "Sam" });
    const res = await claimOn({ token, initData }, "mainnet");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { to?: string };
    expect(body.to?.toLowerCase()).toBe(FAZER_WALLET);
  });

  const statusCheck = (id: string, initData?: string) =>
    statusGet(
      new NextRequest(`https://fazer.example/api/claim/status/${id}`, {
        headers: initData ? { "x-telegram-init-data": initData } : {},
      }),
      { params: Promise.resolve({ id }) },
    );

  it("authorizes claim/status by signed initData and reports failureReason + claimPending", async () => {
    const { id } = await seedEscrow({ accountId: "5513112588", handle: "status_tg" });
    await testDb
      .update(payments)
      .set({ claimRequestedAt: new Date(NOW.getTime()), status: "held" })
      .where(eq(payments.id, id));

    // The Mini App carries no session cookie, so signed initData is the only proof it needs.
    const res = await statusCheck(id, makeInitData({ id: 5513112588, first_name: "Sam" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status?: string;
      settled?: boolean;
      failureReason?: string | null;
      claimPending?: boolean;
    };
    expect(body.status).toBe("held");
    expect(body.settled).toBe(false);
    expect(body.claimPending).toBe(true);
    expect(body.failureReason).toBeNull();

    // A recorded settlement failure is surfaced verbatim with claimPending cleared.
    await testDb
      .update(payments)
      .set({ failureReason: "Circle FAILED: ESTIMATION_ERROR at 0x0C22a556" })
      .where(eq(payments.id, id));
    const failed = await statusCheck(id, makeInitData({ id: 5513112588, first_name: "Sam" }));
    const failedBody = (await failed.json()) as { failureReason?: string | null; claimPending?: boolean };
    expect(failed.status).toBe(200);
    expect(failedBody.failureReason).toBe("Circle FAILED: ESTIMATION_ERROR at 0x0C22a556");
    expect(failedBody.claimPending).toBe(false);

    // The wrong Telegram account and a missing header both stay refused.
    const wrong = await statusCheck(id, makeInitData({ id: 999999, first_name: "Eve" }));
    expect(wrong.status).toBe(401);
    const unsigned = await statusCheck(id);
    expect(unsigned.status).toBe(401);
  });

  it("returns settlement proof (claimedTo, txHash, explorerUrl) for claimed payments", async () => {
    const tx = `0x${"ab".repeat(32)}`;
    const dest = "0x00000000000000000000000000000000000fa230";
    const { id, token } = await seedEscrow({ accountId: "5513112588", handle: "claimed_tg" });
    // payments_claim_destination requires a destination whenever status is claimed.
    await testDb
      .update(payments)
      .set({ status: "claimed", claimTxHash: tx, claimedTo: dest })
      .where(eq(payments.id, id));

    const res = await preview({ token, initData: makeInitData({ id: 5513112588, first_name: "Sam" }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      payment?: { status?: string; claimedTo?: string | null; txHash?: string | null; explorerUrl?: string | null };
    };
    expect(body.payment?.status).toBe("claimed");
    expect(body.payment?.claimedTo).toBe(dest);
    expect(body.payment?.txHash).toBe(tx);
    expect(body.payment?.explorerUrl).toBe(`https://testnet.arcscan.app/tx/${tx}`);
  });
});
