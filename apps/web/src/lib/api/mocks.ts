import { formatUsdc, parseUsdc } from "../chain";
import { mockMode } from "../mock-mode";
import { defaultNetworkMode } from "../network-mode";
import { discordAccountCreatedAt } from "../discord";
import { fazerFee } from "../fees";
import { canonicalGoogleEmail, googleEmailAccountId } from "../google";
import { passwordProblem } from "../password-rules";
import { PLATFORM_INFO, PLATFORM_NAMES, PLATFORMS, type Platform } from "../platforms";
import { checkSpend, DEFAULT_POLICY } from "../policy";
import type {
  AccountResolveResponse,
  ApiErrorBody,
  ApiErrorCode,
  ApprovalsResponse,
  ClaimableResponse,
  ClaimCheckResponse,
  ClaimRequest,
  ClaimResponse,
  FarcasterResolveResponse,
  LinkedAccountResponse,
  LinkedClaimableResponse,
  LinkedClaimRequest,
  MeResponse,
  NotificationItemDto,
  NotificationsReadRequest,
  NotificationsReadResponse,
  NotificationsResponse,
  PasskeyGrantRequest,
  PasskeyGrantResponse,
  PasswordSetRequest,
  Payment,
  PaymentsResponse,
  SendRequest,
  SendResponse,
  SettingsResponse,
  SettingsUpdateRequest,
  WalletResponse,
  XResolveResponse,
} from "./contract";

/**
 * Fixture responses so the frontend can build screens before the routes are wired (issue #2).
 * Turn on with FAZER_API_MOCKS=1 (or legacy DOTS_API_MOCKS=1) in apps/web/.env.local. Never active in production.
 */

export { mockMode };

export interface MockResult {
  status: number;
  body: unknown;
}

const ORIGIN = "http://localhost:3000";

const PEOPLE: Record<string, XResolveResponse> = {
  jack: {
    handle: "jack",
    userId: "12",
    name: "jack",
    avatarUrl: null,
    accountCreatedAt: "2006-03-21T20:50:14.000Z",
    onDots: true,
  },
  newuser: {
    handle: "newuser",
    userId: "1712345678901234567",
    name: "New User",
    avatarUrl: null,
    accountCreatedAt: "2025-01-02T03:04:05.000Z",
    onDots: false,
  },
};

const payment = (p: Partial<Payment> & Pick<Payment, "id" | "route" | "status">): Payment => {
  const merged = {
    direction: "sent",
    amount: "10",
    counterparty: { platform: "x" as const, handle: "jack", accountId: "12" },
    createdAt: "2026-10-09T10:00:00.000Z",
    txHash: null,
    claimUrl: null,
    expiresAt: null,
    ...p,
  };
  return { ...merged, fee: formatUsdc(fazerFee(parseUsdc(merged.amount))) } as Payment;
};

/** A Fazer-ID transfer in mock history: peer is a Fazer profile, fee is 0, no claim fields. */
const fazerPayment = (p: Partial<Payment> & Pick<Payment, "id" | "status" | "direction">): Payment =>
  ({
    route: "fazer",
    amount: "10",
    fee: "0",
    counterparty: null,
    peer: { username: "jack", avatarUrl: "/ai-avatars/grok-bot.svg" },
    chain: "arc",
    createdAt: "2026-10-09T10:00:00.000Z",
    txHash: TX,
    ...p,
  }) as Payment;

/** A send to a plain wallet address in mock history: the viewer's own send on a named chain. */
const walletPayment = (
  p: Partial<Payment> & Pick<Payment, "id" | "status"> & { chain: string; to: string },
): Payment =>
  ({
    route: "wallet",
    direction: "sent",
    amount: "10",
    fee: "0",
    counterparty: null,
    peer: null,
    createdAt: "2026-10-09T10:00:00.000Z",
    txHash: TX,
    ...p,
  }) as Payment;

const escrowFields = (id: string) => ({
  counterparty: { platform: "x" as const, handle: "newuser", accountId: "1712345678901234567" },
  claimUrl: `${ORIGIN}/claim/${id}`,
  expiresAt: "2026-11-08T10:00:00.000Z",
});

const TX = `0x${"ab".repeat(32)}`;

/** The mock user's password, which approves in mock mode. Any other password is wrong. */
export const MOCK_PASSWORD = "correct horse battery";

/** Dynamic mock wallet generated fresh on every login */
let dynamicMockWalletAddress = "0x1111111111111111111111111111111111111111";

export function generateRandomWalletAddress(): string {
  const hex = Array.from({ length: 40 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `0x${hex}`;
}

export function resetDynamicMockWallet(address?: string): string {
  dynamicMockWalletAddress = address || generateRandomWalletAddress();
  MOCK.wallet.wallet.address = dynamicMockWalletAddress;
  return dynamicMockWalletAddress;
}

/**
 * The local-demo SSE stream: real RPC fan-outs do not exist against fixtures, so mock mode emits
 * one honest snapshot - the Arc balance plus a spread of multi-chain test-USDC (or the Base
 * portfolio on mainnet) - then heartbeats until the client rotates, mirroring the real stream's
 * shape exactly so every row settles instead of skeletoning forever.
 */
export function mockWalletStreamResponse(request: Request, mode: "mainnet" | "testnet"): Response {
  const encoder = new TextEncoder();
  const readAt = Date.now();
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };
      const walletPayload = {
        networkMode: mode,
        wallet: {
          address: getDynamicMockWallet(),
          blockchain: mode === "mainnet" ? "BASE" : "ARC-TESTNET",
          balance: "125.5",
          balanceReadAt: readAt,
          ...(mode === "mainnet" ? { ethBalance: "0.0234", ethPrice: 3312.5, ethUsdValue: 77.51 } : {}),
        },
      };
      const multichain =
        mode === "mainnet"
          ? { base: { usdc: 125.5, gas: 0.0234 } }
          : {
              arc: { usdc: 125.5, gas: 0 },
              base: { usdc: 64.25, gas: 0 },
              arbitrum: { usdc: 38.9, gas: 0 },
              solana: { usdc: 15.6, gas: 0 },
              polygon: { usdc: 12.75, gas: 0 },
              optimism: { usdc: 8.4, gas: 0 },
              avalanche: { usdc: 5.2, gas: 0 },
              unichain: { usdc: 3.1, gas: 0 },
              monad: { usdc: 2.05, gas: 0 },
            };
      send(`event: balance\ndata: ${JSON.stringify(walletPayload)}\n\n`);
      send(`event: multichain\ndata: ${JSON.stringify({ networkMode: mode, balances: multichain })}\n\n`);
      const heartbeat = setInterval(() => send(": heartbeat\n\n"), 25_000);
      const lifetime = setTimeout(() => {
        closed = true;
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // already closed
        }
      }, 180_000);
      request.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(heartbeat);
        clearTimeout(lifetime);
      });
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export function getDynamicMockWallet() {
  return dynamicMockWalletAddress;
}

export const MOCK = {
  me: {
    user: { id: "usr_mock", email: "tester@example.com", name: "Test User", avatarUrl: null },
    security: { password: true, resetAfter: null },
    selectedNetworkMode: defaultNetworkMode(),
  } satisfies MeResponse,
  /** The mock user has set a password and added one passkey, the one `passkeys` lists. */
  approvals: { password: { set: true, lockedUntil: null, resetAfter: null }, passkeys: 1 } satisfies ApprovalsResponse,
  wallet: {
    wallet: { address: "0x1111111111111111111111111111111111111111", blockchain: "ARC-TESTNET", balance: "125.5" },
  } satisfies WalletResponse,
  /** The mock user's linked accounts: X and Telegram for demo testing. */
  linked: {
    x: { account: { accountId: "1449000000000000000", username: "dev" } },
    farcaster: { account: null },
    github: { account: null },
    discord: { account: null },
    telegram: { account: { accountId: "777888999", username: "dev" } },
    google: { account: null },
  } satisfies Record<Platform, LinkedAccountResponse>,
  /** Pay from X replies is set up, with a stand-in bot name, and off for the mock user. */
  settings: {
    settings: {
      dailyLimit: "500",
      // Deprecated, pinned to "0": every transfer authenticates, like Google Pay.
      passkeyThreshold: "0",
      socialPayLimit: "20",
      xReplies: false,
      applyLimitsInternal: false,
      telegramBot: false,
    },
    xBot: "FazerBot",
    xLinked: true,
    telegramLinked: true,
  } satisfies SettingsResponse,
  /** Settings' passkey list, which comes from Better Auth: one passkey, on this device. */
  passkeys: [{ id: "pk_mock", name: "This device", createdAt: "2026-10-09T10:00:00.000Z", deviceType: "multiDevice" }],
  payments: {
    payments: [
      payment({ id: "pay_direct_done", route: "direct", status: "completed", txHash: TX }),
      payment({
        id: "pay_direct_pending",
        route: "direct",
        status: "pending",
        amount: "2.25",
        counterparty: { platform: "discord", handle: "jack", accountId: "80351110224678912" },
      }),
      payment({
        id: "pay_held",
        route: "escrow",
        status: "held",
        amount: "25",
        txHash: TX,
        counterparty: { platform: "telegram", handle: "newuser", accountId: "123456789" },
        claimUrl: `${ORIGIN}/claim/pay_held`,
        expiresAt: "2026-11-08T10:00:00.000Z",
      }),
      payment({ id: "pay_claimed", route: "escrow", status: "claimed", amount: "5", txHash: TX, ...escrowFields("pay_claimed") }),
      payment({ id: "pay_refunded", route: "escrow", status: "refunded", amount: "7", txHash: TX, ...escrowFields("pay_refunded") }),
      payment({ id: "pay_failed", route: "escrow", status: "failed", amount: "3", ...escrowFields("pay_failed") }),
      payment({ id: "pay_received", route: "direct", status: "completed", direction: "received", amount: "40", txHash: TX, peer: { username: "jack", avatarUrl: "/ai-avatars/grok-bot.svg" } }),
      payment({ id: "pay_claimed_in", route: "escrow", status: "claimed", direction: "received", amount: "25", txHash: TX, counterparty: null, expiresAt: "2026-11-08T10:00:00.000Z" }),
      fazerPayment({ id: "pay_fazer_sent", direction: "sent", status: "completed", amount: "12.50", peer: { username: "sam", avatarUrl: null }, chain: "arc" }),
      fazerPayment({ id: "pay_fazer_received", direction: "received", status: "completed", amount: "8", peer: { username: "rita", avatarUrl: "/ai-avatars/grok-bot.svg" }, chain: "base" }),
      fazerPayment({ id: "pay_fazer_pending", direction: "sent", status: "pending", amount: "4.75", peer: { username: "kai", avatarUrl: null }, chain: "solana", txHash: null }),
      payment({ id: "pay_direct2", route: "direct", status: "completed", amount: "18.30", txHash: TX, counterparty: { platform: "github", handle: "dev", accountId: "4421" } }),
      payment({ id: "pay_held2", route: "escrow", status: "held", amount: "60", txHash: TX, ...escrowFields("pay_held2") }),
      payment({ id: "pay_received2", route: "direct", status: "completed", direction: "received", amount: "3.20", txHash: TX, peer: { username: "mia", avatarUrl: null } }),
      walletPayment({ id: "pay_wallet_evm", status: "completed", amount: "15", chain: "base", to: "0x742d35Cc6634C0532925a3b844Bc9e7595f8b2E1", txHash: TX }),
      walletPayment({ id: "pay_wallet_sol", status: "pending", amount: "2.5", chain: "solana", to: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", txHash: null }),
    ],
    total: 16,
    page: 1,
    pageSize: 10,
  } satisfies PaymentsResponse,
};

function error(status: number, code: ApiErrorCode, message: string): MockResult {
  return { status, body: { error: { code, message } } satisfies ApiErrorBody };
}

// Handles that start with "nobody" have no X account, so tests can reach that path.
const MISSING = /^nobody/i;

/** jack and newuser, the people with fixed data. */
export function isMockFixture(handle: string): boolean {
  return Object.hasOwn(PEOPLE, handle.toLowerCase());
}

/** A stable made-up X user ID for a handle outside the fixtures: 16 digits, so never a fixture's. */
function madeUpUserId(handle: string): string {
  let id = 7n;
  for (const char of handle.toLowerCase()) id = (id * 131n + BigInt(char.charCodeAt(0))) % 10n ** 15n;
  return (10n ** 15n + id).toString();
}

/**
 * Who a handle is in mock mode: jack is on Fazer, newuser isn't, handles starting with "nobody" don't
 * exist, and anyone else is someone new to Fazer, so the extension works on real X profiles locally.
 */
export function mockPerson(handle: string): XResolveResponse | null {
  if (isMockFixture(handle)) return PEOPLE[handle.toLowerCase()];
  if (MISSING.test(handle)) return null;
  return {
    handle,
    userId: madeUpUserId(handle),
    name: handle,
    avatarUrl: null,
    accountCreatedAt: "2020-01-01T00:00:00.000Z",
    onDots: false,
  };
}

export function mockResolve(handle: string): MockResult {
  const person = mockPerson(handle);
  if (!person) return error(404, "HANDLE_NOT_FOUND", `No X account found for @${handle}`);
  return { status: 200, body: person };
}

/**
 * Who a Farcaster username is in mock mode: dwr is Farcaster's own @dwr (FID 3), not on Fazer; v (FID 2)
 * has linked Farcaster to Fazer, so a payment lands in their wallet at once; usernames starting with
 * "nobody" don't exist, and anyone else gets a made-up FID and isn't on Fazer.
 */
export function mockFarcasterPerson(username: string): FarcasterResolveResponse | null {
  if (MISSING.test(username)) return null;
  if (username === "dwr") return { handle: "dwr", userId: "3", name: "Dan Romero", avatarUrl: null, onDots: false };
  if (username === "v") return { handle: "v", userId: "2", name: "Varun Srinivasan", avatarUrl: null, onDots: true };
  return { handle: username, userId: madeUpUserId(`farcaster:${username}`), name: username, avatarUrl: null, onDots: false };
}

/**
 * Who a GitHub username is in mock mode: octocat is GitHub's own (user ID 583231), not on Fazer; usernames
 * starting with "nobody" don't exist, and anyone else gets a made-up ID and isn't on Fazer.
 */
export function mockGitHubPerson(username: string): AccountResolveResponse | null {
  if (MISSING.test(username)) return null;
  if (username.toLowerCase() === "octocat") {
    return { handle: "octocat", userId: "583231", name: "The Octocat", avatarUrl: null, accountCreatedAt: "2011-01-25T18:44:36.000Z", onDots: false };
  }
  return { handle: username, userId: madeUpUserId(`github:${username}`), name: username, avatarUrl: null, onDots: false };
}

/**
 * Who a Discord user ID is in mock mode: 80351110224678912 is Nelly, from Discord's own docs, not on Fazer;
 * IDs ending in 0000 don't exist, and any other ID is someone new to Fazer.
 */
export function mockDiscordPerson(id: string): AccountResolveResponse | null {
  if (id.endsWith("0000")) return null;
  const createdAt = discordAccountCreatedAt(id).toISOString();
  if (id === "80351110224678912") return { handle: "nelly", userId: id, name: "Nelly", avatarUrl: null, accountCreatedAt: createdAt, onDots: false };
  return { handle: `user${id.slice(-4)}`, userId: id, name: `Discord user ${id.slice(-4)}`, avatarUrl: null, accountCreatedAt: createdAt, onDots: false };
}

/**
 * Who a Telegram user ID is in mock mode: 123456789 is Alice (@alice), not on Fazer; 5000000001 has no
 * username, so Fazer shows their ID; IDs ending in 0000 are people the bot can't see, and any other ID is
 * someone new to Fazer. Telegram says nothing of account ages.
 */
export function mockTelegramPerson(id: string): AccountResolveResponse | null {
  if (id.endsWith("0000")) return null;
  if (id === "123456789") return { handle: "alice", userId: id, name: "Alice", avatarUrl: null, onDots: false };
  if (id === "5000000001") return { handle: id, userId: id, name: "Bea", avatarUrl: null, onDots: false };
  return { handle: `tg${id.slice(-4)}`, userId: id, name: `Telegram user ${id.slice(-4)}`, avatarUrl: null, onDots: false };
}

export function mockGooglePerson(email: string): AccountResolveResponse | null {
  const canonical = canonicalGoogleEmail(email);
  if (!canonical) return null;
  const clean = email.trim().toLowerCase();
  return {
    handle: clean,
    userId: googleEmailAccountId(canonical),
    name: clean.split("@")[0] || clean,
    avatarUrl: null,
    onDots: canonical === "tester@example.com",
  };
}

/** Who a username is in mock mode, on its platform. */
export function mockPersonOn(platform: Platform, handle: string): AccountResolveResponse | null {
  switch (platform) {
    case "x":
      return mockPerson(handle);
    case "farcaster":
      return mockFarcasterPerson(handle);
    case "github":
      return mockGitHubPerson(handle);
    case "discord":
      return mockDiscordPerson(handle);
    case "telegram":
      return mockTelegramPerson(handle);
    case "google":
      return mockGooglePerson(handle);
  }
}

/** The resolve route's mock answer for a username on its platform. */
export function mockResolveOn(platform: Platform, handle: string): MockResult {
  const person = mockPersonOn(platform, handle);
  if (person) return { status: 200, body: person };
  const message = `No ${PLATFORM_NAMES[platform]} account found for @${handle}`;
  // Telegram's answer names the bot, which someone it hasn't met can start: a stand-in name, like the X bot's.
  if (platform !== "telegram") return error(404, "HANDLE_NOT_FOUND", message);
  return { status: 404, body: { error: { code: "HANDLE_NOT_FOUND", message, bot: MOCK.settings.xBot } } satisfies ApiErrorBody };
}

export function mockFarcasterResolve(username: string): MockResult {
  const person = mockFarcasterPerson(username);
  if (!person) return error(404, "HANDLE_NOT_FOUND", `No Farcaster account found for @${username}`);
  return { status: 200, body: person };
}

/**
 * Mirrors verifyApproval: any passkey assertion approves (the mock step-up asks for any passkey on this
 * site), and so does MOCK_PASSWORD, except where only a passkey will do. Null when it's approved.
 */
function mockApproval(
  approval: { passkeyAssertion?: string; password?: string },
  { what, passkeyOnly = false }: { what: "payment" | "change"; passkeyOnly?: boolean },
): MockResult | null {
  if (approval.passkeyAssertion) return null;
  if (approval.password !== undefined && !passkeyOnly) {
    return approval.password === MOCK_PASSWORD
      ? null
      : error(403, "PASSWORD_INVALID", "That password isn't right. 4 tries left before it locks for a while.");
  }
  return passkeyOnly
    ? error(403, "PASSKEY_REQUIRED", `Confirm this ${what} with your passkey`)
    : error(403, "APPROVAL_REQUIRED", `Approve this ${what} with your passkey or password`);
}

/** Mirrors PUT /api/settings: tightening the mock user's settings just saves, and loosening them needs an approval. */
export function mockUpdateSettings(req: SettingsUpdateRequest): MockResult {
  const { passkeyAssertion, password, ...next } = req;
  const current = MOCK.settings.settings;
  const social = next.socialPayLimit !== undefined ? parseUsdc(next.socialPayLimit) : parseUsdc(current.socialPayLimit ?? "20");
  const loosens =
    parseUsdc(next.dailyLimit) > parseUsdc(current.dailyLimit) ||
    social > parseUsdc(current.socialPayLimit ?? "20") ||
    (next.xReplies === true && !current.xReplies) ||
    (next.telegramBot === true && !current.telegramBot) ||
    (next.applyLimitsInternal === false && Boolean(current.applyLimitsInternal));
  const refused = loosens ? mockApproval({ passkeyAssertion, password }, { what: "change" }) : null;
  return (
    refused ?? {
      status: 200,
      body: {
        settings: {
          ...next,
          // Deprecated: the server pins the stored threshold to "0" either way.
          passkeyThreshold: "0",
          socialPayLimit: next.socialPayLimit ?? current.socialPayLimit ?? "20",
          xReplies: next.xReplies ?? current.xReplies,
          ...(next.xReplyLimit !== undefined && next.xReplyLimit !== null ? { xReplyLimit: next.xReplyLimit } : {}),
          ...(next.telegramPerTxLimit !== undefined && next.telegramPerTxLimit !== null
            ? { telegramPerTxLimit: next.telegramPerTxLimit }
            : {}),
        },
        xBot: MOCK.settings.xBot,
        xLinked: true,
      } satisfies SettingsResponse,
    }
  );
}

/** Mirrors PUT /api/password for the mock user, who has a password: changing it needs it, or a passkey. */
export function mockSetPassword(req: PasswordSetRequest): MockResult {
  const problem = passwordProblem(req.password);
  if (problem) return error(400, "PASSWORD_TOO_WEAK", problem);
  const refused = mockApproval({ passkeyAssertion: req.passkeyAssertion, password: req.currentPassword }, { what: "change" });
  return refused ?? { status: 200, body: MOCK.approvals };
}

/** Mirrors POST /api/password/reset: the new password can be set a day later. */
export function mockStartReset(now: Date = new Date()): MockResult {
  const resetAfter = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  return { status: 200, body: { ...MOCK.approvals, password: { ...MOCK.approvals.password, resetAfter } } satisfies ApprovalsResponse };
}

/** Mirrors POST /api/passkey/grant: the password or a passkey lets the mock user change their passkeys for 5 minutes. */
export function mockPasskeyGrant(req: PasskeyGrantRequest, now: Date = new Date()): MockResult {
  const refused = mockApproval(req, { what: "change" });
  return refused ?? { status: 200, body: { expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString() } satisfies PasskeyGrantResponse };
}

/** Payments made through mockSend in this server process, so the status screen can follow them. */
const sent = new Map<string, Payment>();
const byKey = new Map<string, { fingerprint: string; payment: Payment }>();

/** Mirrors the real send route: policy first, then direct to a Fazer user or escrow for everyone else. */
export function mockSend(req: SendRequest, now: Date = new Date()): MockResult {
  // Same key and same request: return the original payment. Same key, different request: refuse.
  const platform = req.platform ?? "x";
  const fingerprint = `${platform}:${req.handle.toLowerCase()}|${parseUsdc(req.amount)}|${req.refundDays}|${req.replyClaim}`;
  const previous = byKey.get(req.idempotencyKey);
  if (previous) {
    return previous.fingerprint === fingerprint
      ? { status: 200, body: { payment: previous.payment } satisfies SendResponse }
      : error(409, "CONFLICT", "This idempotency key was already used for a different payment");
  }

  if (!PLATFORM_INFO[platform].replyClaims && req.replyClaim) return error(400, "BAD_REQUEST", "Claim by reply works only for payments to X accounts");
  const person = mockPersonOn(platform, req.handle);
  if (!person) return error(404, "HANDLE_NOT_FOUND", `No ${PLATFORM_NAMES[platform]} account found for @${req.handle}`);

  const decision = checkSpend(DEFAULT_POLICY, parseUsdc(req.amount), 0n);
  if (!decision.ok) {
    return decision.reason === "over_daily_limit"
      ? error(422, "OVER_DAILY_LIMIT", "This payment would go over your daily limit")
      : error(400, "BAD_REQUEST", "Amount must be greater than zero");
  }
  if (decision.needsPasskey || req.onAnotherSite) {
    const refused = mockApproval(req, { what: "payment", passkeyOnly: req.onAnotherSite === true });
    if (refused) return refused;
  }

  const id = `pay_mock_${req.idempotencyKey}`;
  const common = {
    id,
    direction: "sent" as const,
    amount: req.amount,
    fee: formatUsdc(fazerFee(parseUsdc(req.amount))),
    counterparty: { platform, handle: person.handle, accountId: person.userId },
    createdAt: now.toISOString(),
    txHash: null,
    status: "pending" as const,
  };
  const result: Payment = person.onDots
    ? { ...common, route: "direct", claimUrl: null, expiresAt: null }
    : {
        ...common,
        route: "escrow",
        claimUrl: `${ORIGIN}/claim/${id}`,
        expiresAt: new Date(now.getTime() + req.refundDays * 24 * 60 * 60 * 1000).toISOString(),
      };
  sent.set(id, result);
  byKey.set(req.idempotencyKey, { fingerprint, payment: result });
  return { status: 200, body: { payment: result } satisfies SendResponse };
}

/**
 * Claims in mock mode: the browser has already proved the linked X account, and two payments sent to it
 * before it joined Fazer are waiting in escrow. X sign-in itself can't run locally.
 */
const mockClaimAmounts = (amount: string) => {
  const total = parseUsdc(amount);
  const fee = fazerFee(total);
  return { amount, fee: formatUsdc(fee), receive: formatUsdc(total - fee) };
};

const CLAIMABLE: ClaimableResponse["payments"] = [
  {
    id: "x_pay_elon_50",
    ...mockClaimAmounts("50"),
    createdAt: "2026-11-07T12:00:00.000Z",
    expiresAt: "2026-11-08T11:00:00.000Z",
    sender: { handle: "elon", platform: "x", avatarUrl: "/demo/elon-pfp.jpg" },
    network: "Arc",
    token: "USDC",
    txHash: "0x89f4b7a12e34567890abcdef1234567890abcdef1234567890abcdef12345678",
    requiresPassword: false,
    refundHours: 23,
  },
  {
    id: "x_pay_kevin_50",
    ...mockClaimAmounts("50"),
    createdAt: "2026-11-07T17:00:00.000Z",
    expiresAt: "2026-11-08T11:00:00.000Z",
    sender: { handle: "kevin", platform: "x", avatarUrl: "/demo/kevin-pfp.jpg" },
    network: "Arc",
    token: "USDC",
    txHash: "0x78a12e34567890abcdef1234567890abcdef1234567890abcdef1234567890ab",
    requiresPassword: true,
    refundHours: 18,
  },
  {
    // Mock-only fixture: a held payment in a B20 tokenized stock (8 decimals) on Base, so the
    // instantclaim lookup and claim lists can be checked against a non-USDC row.
    id: "x_pay_elon_stock",
    amount: "2.50000000",
    fee: "0.01000000",
    receive: "2.49000000",
    claimFeeBps: 0,
    claimFeeUnits: "0",
    createdAt: "2026-11-07T18:00:00.000Z",
    expiresAt: "2026-11-08T11:00:00.000Z",
    sender: { handle: "elon", platform: "x", avatarUrl: "/demo/elon-pfp.jpg" },
    network: "Base",
    token: "AMZN",
    txHash: "0x55c2a03d4e5f67890abcdef1234567890abcdef1234567890abcdef1234567ff",
    requiresPassword: false,
    refundHours: 12,
  },
];

const CLAIMABLE_TELEGRAM: ClaimableResponse["payments"] = [
  {
    id: "tg_pay_elon_50",
    ...mockClaimAmounts("50"),
    createdAt: "2026-11-07T12:00:00.000Z",
    expiresAt: "2026-11-08T11:00:00.000Z",
    sender: { handle: "elon", platform: "telegram", avatarUrl: "/demo/elon-pfp.jpg" },
    network: "Arc",
    token: "USDC",
    txHash: "0x89f4b7a12e34567890abcdef1234567890abcdef1234567890abcdef12345678",
    requiresPassword: false,
    refundHours: 23,
  },
  {
    id: "tg_pay_kevin_50",
    ...mockClaimAmounts("50"),
    createdAt: "2026-11-07T17:00:00.000Z",
    expiresAt: "2026-11-08T11:00:00.000Z",
    sender: { handle: "kevin", platform: "telegram", avatarUrl: "/demo/kevin-pfp.jpg" },
    network: "Arc",
    token: "USDC",
    txHash: "0x78a12e34567890abcdef1234567890abcdef1234567890abcdef1234567890ab",
    requiresPassword: true,
    refundHours: 18,
  },
];

/** Payments claimed through mockClaim in this server process, so they leave the list. */
const claimed = new Set<string>();

export function resetMockClaimed(): void {
  claimed.clear();
}

/** The platform most recently signed in with during a mock claim session (defaults to "x"). */
let mockClaimPlatform: Platform = "x";
let mockClaimHandle: string | null = null;

export function setMockClaimPlatform(platform: Platform, handle?: string | null): void {
  mockClaimPlatform = platform;
  if (handle) {
    mockClaimHandle = handle;
    if (platform === "x") {
      MOCK.linked.x.account.username = handle;
      MOCK.linked.x.account.accountId = madeUpUserId(handle);
    }
  }
}

export function mockClaimable(cookiePlatform?: Platform | null, cookieHandle?: string | null): MockResult {
  const activePlat = cookiePlatform ?? mockClaimPlatform;
  const username = cookieHandle ?? mockClaimHandle ?? (activePlat === "x" ? MOCK.linked.x.account.username : MOCK.linked.telegram.account.username);
  const accountId =
    activePlat === "x"
      ? (cookieHandle || mockClaimHandle ? madeUpUserId(username) : MOCK.linked.x.account.accountId)
      : activePlat === "farcaster"
        ? "3"
        : activePlat === "github"
          ? "583231"
          : activePlat === "discord"
            ? "80351110224678912"
            : MOCK.linked.telegram.account.accountId;
  const source = activePlat === "telegram" ? CLAIMABLE_TELEGRAM : CLAIMABLE;
  // In mock demo mode, specifically on X, payments are available for dev (fixtures) or dev2 (demo)
  const hasPayments = activePlat !== "x" || username.toLowerCase() === "dev2" || username.toLowerCase() === "dev";
  return {
    status: 200,
    body: {
      account: { platform: activePlat, accountId, username },
      payments: hasPayments ? source.filter((p) => !claimed.has(p.id)) : [],
    } satisfies ClaimableResponse,
  };
}

/** Pre-auth check of waiting escrow payments for a handle/ID on a platform. */
export function mockClaimCheck(platform: Platform, handle: string): MockResult {
  const person = mockPersonOn(platform, handle);
  if (!person) {
    const message = `No ${PLATFORM_NAMES[platform]} account found for @${handle}`;
    if (platform !== "telegram") return error(404, "HANDLE_NOT_FOUND", message);
    return { status: 404, body: { error: { code: "HANDLE_NOT_FOUND", message, bot: MOCK.settings.xBot } } satisfies ApiErrorBody };
  }
  const clean = handle.toLowerCase().replace(/^@/, "").trim();
  // Specifically: on X, only dev2 has the 2 demo payments waiting in escrow (any other handle like dev has 0 waiting payments)
  const isTargetDemoHandle = platform === "x" ? clean === "dev2" : true;
  const source = platform === "telegram" ? CLAIMABLE_TELEGRAM : CLAIMABLE;
  const payments = isTargetDemoHandle ? source.filter((p) => !claimed.has(p.id)) : [];
  return {
    status: 200,
    body: {
      profile: person,
      payments,
    } satisfies ClaimCheckResponse,
  };
}

/** Mock answer for GET /api/public-profile/<username>: everyone is a public profile; "private*" is private. */
export function mockPublicProfile(username: string): MockResult {
  if (username.toLowerCase().startsWith("private")) {
    return { status: 200, body: { exists: true, visibility: "private", username } };
  }
  return {
    status: 200,
    body: { exists: true, visibility: "public", username, handle: username, displayName: username, avatarUrl: null, verified: true },
  };
}

/** Mirrors POST /api/claim: into the Fazer wallet unless an address is given, and each payment once. */
export function mockClaim(req: ClaimRequest, now: Date = new Date()): MockResult {
  const all = [...CLAIMABLE, ...CLAIMABLE_TELEGRAM];
  const target = all.find((p) => p.id === req.paymentId);
  if (!target || claimed.has(req.paymentId)) {
    return error(404, "NOT_FOUND", "This payment isn't waiting for your account");
  }
  if (target.requiresPassword && req.password && req.password !== "12345678" && req.password !== "correct horse battery") {
    return error(400, "BAD_REQUEST", "Incorrect claim password. Please try again.");
  }
  claimed.add(req.paymentId);
  const toAddr =
    req.destination && /^0x[0-9a-fA-F]{40}$/.test(req.destination)
      ? req.destination
      : MOCK.wallet.wallet.address;
  return {
    status: 200,
    body: {
      paymentId: req.paymentId,
      to: toAddr,
      deadline: new Date(now.getTime() + 15 * 60_000).toISOString(),
      ...(req.chain ? { chain: req.chain } : {}),
      ...(req.destination && req.chain && req.chain !== "arc" ? { externalAddress: req.destination } : {}),
    } satisfies ClaimResponse,
  };
}

/**
 * What's waiting for the mock user's linked accounts: the same two payments, for their linked X account,
 * and 100 USDC waiting for their linked Telegram account.
 */
export function mockLinkedClaimable(): MockResult {
  const accounts = PLATFORMS.flatMap((platform) => {
    const account = MOCK.linked[platform].account;
    if (!account) return [];
    const payments =
      platform === "x"
        ? CLAIMABLE.filter((p) => !claimed.has(p.id))
        : platform === "telegram"
          ? CLAIMABLE_TELEGRAM.filter((p) => !claimed.has(p.id))
          : [];
    const lastDirect =
      platform === "x"
        ? {
            receive: formatUsdc(parseUsdc("40") - fazerFee(parseUsdc("40"))),
            at: "2026-10-09T10:00:00.000Z",
          }
        : null;
    return [{ platform, accountId: account.accountId, username: account.username, payments, lastDirect }];
  });
  return { status: 200, body: { accounts } satisfies LinkedClaimableResponse };
}

/** Mirrors POST /api/claim/linked: only for an account the mock user linked, and only into their Fazer wallet. */
export function mockLinkedClaim(req: LinkedClaimRequest, now: Date = new Date()): MockResult {
  if (!MOCK.linked[req.platform].account) {
    return error(404, "NOT_FOUND", `No ${PLATFORM_NAMES[req.platform]} account is linked to your Fazer account`);
  }
  return mockClaim({ paymentId: req.paymentId, password: req.password }, now);
}

/** How long a mock payment stays pending before it settles. */
const SETTLE_MS = 3_000;

export function mockPayment(id: string, now: Date = new Date()): MockResult {
  const fixture = MOCK.payments.payments.find((p) => p.id === id);
  if (fixture) return { status: 200, body: { payment: fixture } };

  const p = sent.get(id);
  if (!p) return error(404, "NOT_FOUND", "Payment not found");
  if (now.getTime() - Date.parse(p.createdAt) < SETTLE_MS) return { status: 200, body: { payment: p } };

  const settled: Payment =
    p.route === "escrow" ? { ...p, status: "held", txHash: TX } : { ...p, status: "completed", txHash: TX };
  return { status: 200, body: { payment: settled } };
}

let mockNotificationItems: NotificationItemDto[] = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    type: "payment",
    title: "USDC Received",
    body: "Received 15.00 USDC on Arc Testnet.",
    readAt: null,
    createdAt: "2026-11-20T08:00:00.000Z",
  },
  {
    id: "00000000-0000-4000-8000-000000000002",
    type: "security",
    title: "Approval Password Set",
    body: "Your payment approval password is now active.",
    readAt: "2026-11-19T12:00:00.000Z",
    createdAt: "2026-11-19T10:00:00.000Z",
  },
];

export function mockListNotifications(params?: {
  page?: number;
  limit?: number;
  filter?: "all" | "payments" | "security" | "people";
}): MockResult {
  const filter = params?.filter ?? "all";
  const pageSize = Math.min(10, Math.max(1, params?.limit ?? 10));
  const page = Math.max(1, params?.page ?? 1);
  const filtered = mockNotificationItems.filter((n) => {
    if (filter === "all") return true;
    if (filter === "payments") return n.type === "payment";
    if (filter === "security") return n.type === "security";
    return n.type === "system";
  });
  const totalCount = filtered.length;
  const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / pageSize);
  const offset = (page - 1) * pageSize;
  const items = filtered.slice(offset, offset + pageSize);
  const unreadCount = mockNotificationItems.filter((n) => n.readAt === null).length;
  return {
    status: 200,
    body: {
      items,
      notifications: items,
      unreadCount,
      page,
      pageSize,
      totalCount,
      totalPages,
      hasPrevious: page > 1,
      hasNext: page < totalPages,
    } satisfies NotificationsResponse,
  };
}

export function mockDeleteAllNotifications(): MockResult {
  const deletedCount = mockNotificationItems.length;
  mockNotificationItems = [];
  return {
    status: 200,
    body: { deletedCount, unreadCount: 0 },
  };
}

export function mockMarkNotificationsRead(req: NotificationsReadRequest, now: Date = new Date()): MockResult {
  const iso = now.toISOString();
  mockNotificationItems = mockNotificationItems.map((n) => {
    if (n.readAt !== null) return n;
    if ("all" in req || n.id === req.id) return { ...n, readAt: iso };
    return n;
  });
  const unreadCount = mockNotificationItems.filter((n) => n.readAt === null).length;
  return {
    status: 200,
    body: { unreadCount } satisfies NotificationsReadResponse,
  };
}
