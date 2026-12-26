import { z } from "zod";
import { PASSWORD_MAX_LENGTH } from "../password-rules";
import { FARCASTER_USERNAME, HANDLE_PATTERNS, PLATFORM_INFO, PLATFORMS, SHOWN_HANDLE_PATTERNS, type Platform } from "../platforms";
import { MAX_REFUND_DAYS, MIN_REFUND_DAYS } from "../refund-days";
import { X_USERNAME, X_USER_ID } from "../x-handle";

/**
 * Request and response shapes for every route the frontend calls. The routes and the mocks both return
 * these types, and `client.ts` validates responses against them.
 *
 * Money crosses the API as an exact decimal USDC string ("12.5"), never a JS number. The backend converts
 * it with parseUsdc() and keeps integer base units from there on.
 */

/** A positive USDC amount with at most 6 decimal places and no leading zeros, signs or exponents. */
export const usdcAmount = z
  .string()
  .regex(/^(0|[1-9]\d*)(\.\d{1,6})?$/, "expected a USDC amount like 12.5")
  .refine((s) => /[1-9]/.test(s), "amount must be greater than zero");

/** A balance may be zero, unlike an amount to send. */
export const usdcBalance = z.string().regex(/^(0|[1-9]\d*)(\.\d{1,6})?$/, "expected a USDC balance");

/** A positive amount in any escrowable asset: USDC has 6 decimals, B20 stocks 8, native ETH 18. */
const assetAmount = z
  .string()
  .regex(/^(0|[1-9]\d*)(\.\d{1,18})?$/, "expected an amount like 12.5")
  .refine((s) => /[1-9]/.test(s), "amount must be greater than zero");
/** An asset balance may be zero, unlike an amount to send. */
const assetBalance = z.string().regex(/^(0|[1-9]\d*)(\.\d{1,18})?$/, "expected a balance");

export const xHandle = z.string().regex(X_USERNAME, "expected an X handle without @");
export const xUserId = z.string().regex(X_USER_ID, "expected a numeric X user ID");

/** Where a recipient's account is (lib/platforms.ts). */
export const platform = z.enum(PLATFORMS);
export const farcasterUsername = z.string().regex(FARCASTER_USERNAME, "expected a Farcaster username without @");
/** An account's numeric ID on its platform: an X user ID or a Farcaster FID. */
export const accountId = z.string().regex(X_USER_ID, "expected a numeric account ID");

/** A handle a sender typed, which has to be valid on the platform beside it in the same object. */
const handleOnPlatform = <T extends { platform: Platform; handle: string }>(value: T, ctx: z.RefinementCtx) => {
  if (!HANDLE_PATTERNS[value.platform].test(value.handle)) {
    const info = PLATFORM_INFO[value.platform];
    ctx.addIssue({ code: "custom", path: ["handle"], message: `expected a ${info.name} ${info.handleWord} without @` });
  }
};

/** An account's handle as Fazer shows it (a Discord username, where senders type an ID), valid on the platform beside it. */
const shownHandleOnPlatform = <T extends { platform: Platform; handle: string }>(value: T, ctx: z.RefinementCtx) => {
  if (!SHOWN_HANDLE_PATTERNS[value.platform].test(value.handle)) {
    ctx.addIssue({ code: "custom", path: ["handle"], message: `expected a ${PLATFORM_INFO[value.platform].name} username without @` });
  }
};
/** A password typed to approve something. A new password's rules (password-rules.ts) are the server's to check, with an answer people can read. */
const approvalPassword = z.string().min(1).max(PASSWORD_MAX_LENGTH);
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected a 0x address");
/** EVM transaction hashes are `0x` + 32 bytes; Solana signatures are base58 strings. */
const txHash = z
  .string()
  .regex(/^(?:0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{64,88})$/, "expected a transaction hash");
const isoDate = z.iso.datetime();

// --- Errors -------------------------------------------------------------------------------------

export const apiErrorCode = z.enum([
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "CONFLICT",
  "TRANSFER_PAUSED",
  "SECONDARY_STOCK_DIRECT_ONLY",
  "TOKEN_NOT_ESCROW_ALLOWLISTED",
  "QUOTE_EXPIRED",
  "HANDLE_NOT_FOUND",
  "X_UNAVAILABLE",
  "X_NOT_LINKED",
  "OVER_DAILY_LIMIT",
  "APPROVAL_REQUIRED",
  "PASSKEY_REQUIRED",
  "PASSKEY_INVALID",
  "PASSKEY_NOT_REGISTERED",
  "PASSWORD_INVALID",
  "CHAT_LOCKED",
  "CHAT_LOCK_PIN_REQUIRED",
  "PASSWORD_LOCKED",
  "PASSWORD_NOT_SET",
  "PASSWORD_TOO_WEAK",
  "PIN_TOO_WEAK",
  "PIN_UNCHANGED",
  "PIN_ALREADY_SET",
  "PIN_NOT_SET",
  "PIN_LOCKED",
  "PIN_INVALID",
  "VERIFICATION_FAILED",
  "CLAIM_PASSWORD_REQUIRED",
  "FRESH_SIGN_IN_REQUIRED",
  "INSUFFICIENT_BALANCE",
  "INSUFFICIENT_GAS",
  "NO_ROUTE",
  "MARKET_NOT_ALLOWED",
  "UPSTREAM",
  "SERVICE_UNAVAILABLE",
  "RATE_LIMITED",
  "X_ACCOUNT_TOO_NEW",
  "CLAIM_SESSION_REQUIRED",
  "NOT_CLAIMABLE",
  "CLAIM_WINDOW_CLOSING",
  "CLAIM_IN_PROGRESS",
  "NOT_IMPLEMENTED",
  "CROSS_SITE_REQUEST",
  "INTERNAL",
  "USERNAME_PAYMENT_RULES",
  "ESCROW_OPTIONS_NOT_APPLICABLE_TO_LINKED_RECIPIENT",
  "BLOCKED",
  "CALLS_DISABLED",
  "BUSY",
  "PRIVATE",
  "INIT_DATA_INVALID",
  "WRONG_TELEGRAM_ACCOUNT",
  "NOT_TELEGRAM",
  "FAZER_ACCOUNT_REQUIRED",
  "MFA_REQUIRED",
  "TWO_STEP_REQUIRED",
  "APP_LOCK_REQUIRED",
  "WALLET_NOT_ACCESSIBLE",
  "ONBOARDING_REQUIRED",
  "MAINNET_BETA_ACCESS_REQUIRED",
  "BETA_CODE_INVALID",
  "STEP_UP_2FA_REQUIRED",
  "MFA_INVALID_CODE",
  "MFA_LOCKED",
  "SOCIAL_PAYMENTS_BLOCKED_BY_2FA",
  "QUOTE_UPDATED",
  "OUTBOUND_COOLDOWN",
  "FORBIDDEN",
  "INTENT_ALREADY_USED",
  "INTENT_EXPIRED",
  "INTENT_NOT_PENDING",
  "NO_WALLET",
  "QUOTE_CHANGED",
  "PAYMENT_REJECTED",
  "NO_PASSKEY",
  "RECIPIENT_UNAVAILABLE",
  "ASSET_NOT_ALLOWED",
  "QUOTE_UNAVAILABLE",
  "NETWORK_MODE_MISMATCH",
  "PAYLOAD_TOO_LARGE",
  "MANUAL_CLAIM_REQUIRED",
  "BELOW_RELAYER_MINIMUM",
  "REPLY_CLAIM_MIN_AMOUNT",
  "PRICE_IMPACT_TOO_HIGH",
  "SLIPPAGE_EXCEEDED",
]);
export type ApiErrorCode = z.infer<typeof apiErrorCode>;

export const apiErrorBody = z.object({
  error: z.looseObject({ code: apiErrorCode, message: z.string() }),
});
export type ApiErrorBody = z.infer<typeof apiErrorBody>;

// --- M1: session and wallet ---------------------------------------------------------------------

export const userSchema = z.object({
  id: z.string().min(1),
  email: z.email(),
  name: z.string(),
  avatarUrl: z.url().nullable(),
});
export type User = z.infer<typeof userSchema>;

/**
 * GET /api/me. `security.password` is false until the user sets the password that approves payments
 * (#122), which pages ask for before anything else; `resetAfter` is set while a password reset waits.
 */
export const profileSummarySchema = z.object({
  username: z.string().min(1),
  displayName: z.string().min(1),
  avatarUrl: z.string().min(1),
  bio: z.string().nullable().optional(),
  discoverable: z.boolean().optional(),
  isPrivate: z.boolean().optional(),
  /** Opt-in public wallet view; absent reads as hidden. */
  walletPublic: z.boolean().optional(),
});

export const meResponse = z.object({
  user: userSchema,
  security: z.object({
    password: z.boolean(),
    pin: z.boolean().optional(),
    resetAfter: isoDate.nullable(),
  }),
  profile: profileSummarySchema.nullable().optional(),
  /** The account's server-persisted network mode preference, so every surface can hydrate it at boot. */
  selectedNetworkMode: z.enum(["mainnet", "testnet"]).optional(),
  /** True while the private beta gate holds this user: the shell mounts the invite-code gate everywhere. */
  betaRequired: z.boolean().optional(),
  /** Whether voice calls are enabled for this user under the active runtime toggles. */
  callsEnabled: z.boolean().optional(),
});
export type MeResponse = z.infer<typeof meResponse>;

export const walletSchema = z.object({
  address,
  blockchain: z.enum(["BASE", "BASE-SEPOLIA", "ARC", "ARC-TESTNET"]),
  networkMode: z.enum(["mainnet", "testnet"]).optional(),
  balance: usdcBalance,
  solanaAddress: z.string().optional(),
  solanaStatus: z.enum(["ready", "pending", "unavailable"]).optional(),
  evmChainAddress: z.string().optional(),
  unconfigured: z.boolean().optional(),
  /**
   * Epoch milliseconds when the chain read behind `balance` was initiated. Clients keep a
   * high-water mark per wallet and ignore older reads, so a slow pre-deposit response or a
   * stale cache entry can never overwrite a newer balance that already arrived (the
   * "101 -> 102 -> 101" revert). Optional for backward compatibility during rolling deploys.
   */
  balanceReadAt: z.number().optional(),
  /** True when the server served a Last-Known-Good cached balance while live RPC was unreachable. */
  stale: z.boolean().optional(),
  /** Where this balance came from: live RPC read or server LKG cache fallback. */
  source: z.enum(["live", "cache"]).optional(),
  /** Base mainnet gas-token balance, populated on the mainnet rail only. */
  ethBalance: z.string().optional(),
  ethPrice: z.number().optional(),
  ethUsdValue: z.number().optional(),
});
export type Wallet = z.infer<typeof walletSchema>;

/** GET /api/wallet and POST /api/wallet (creation is idempotent and returns the same wallet). */
export const walletResponse = z.object({
  wallet: walletSchema.nullable(),
  unconfigured: z.boolean().optional(),
  networkMode: z.enum(["mainnet", "testnet"]).optional(),
});
export type WalletResponse = z.infer<typeof walletResponse>;

/** A wallet row kept only because its network is unconfigured is never spendable or displayable. */
export function configuredWalletOrNull(wallet: Wallet | null): Wallet | null {
  return wallet?.unconfigured === true ? null : wallet;
}

export const walletProvisionRailSchema = z.object({
  status: z.enum(["ready", "failed", "locked"]),
  blockchain: z.enum(["ARC", "ARC-TESTNET", "BASE"]),
  alreadyExisted: z.boolean().optional(),
  error: z.string().optional(),
});
export type WalletProvisionRail = z.infer<typeof walletProvisionRailSchema>;

/** POST /api/wallet/provision: idempotently provisions both testnet (Arc/Circle) and mainnet (Base/CDP) rails. */
export const walletProvisionResponse = z.object({
  ready: z.boolean(),
  rails: z.object({
    testnet: walletProvisionRailSchema,
    mainnet: walletProvisionRailSchema,
  }),
});
export type WalletProvisionResponse = z.infer<typeof walletProvisionResponse>;

// --- M2: linked accounts and signing in on a platform --------------------------------------------

/** An account linked to the signed-in user, on the platform the route names. */
export const linkedAccountSchema = z.object({ accountId, username: z.string().min(1) });
export type LinkedAccount = z.infer<typeof linkedAccountSchema>;

/**
 * GET /api/accounts/[platform]: the signed-in user's linked account on that platform, or
 * `{ account: null }`. DELETE unlinks it, keeping the record, and answers `{ account: null }`.
 */
export const linkedAccountResponse = z.object({ account: linkedAccountSchema.nullable() });
export type LinkedAccountResponse = z.infer<typeof linkedAccountResponse>;

/** GET /api/accounts: every linked account the connected-accounts drawer shows, in one call. */
export const linkedAccountsResponse = z.object({
  accounts: z.object({
    x: linkedAccountSchema.nullable(),
    github: linkedAccountSchema.nullable(),
    discord: linkedAccountSchema.nullable(),
    telegram: linkedAccountSchema.nullable(),
    google: linkedAccountSchema.nullable(),
  }),
});
export type LinkedAccountsResponse = z.infer<typeof linkedAccountsResponse>;

/**
 * Signing in on an OAuth platform (X, and each one after it) is a browser navigation. To link, the
 * Settings row goes to GET /api/oauth/[platform]/start, and the platform sends the user back to its
 * callback, which redirects to LINK_RETURN_PATH with ?<platform>=linked or ?<platform>_error=<oauthError>.
 * To claim, GET /api/oauth/[platform]/claim/start?return=/claim[/<token>] comes back with
 * ?<platform>=verified or ?<platform>_error=<oauthError>.
 */
export const LINK_RETURN_PATH = "/settings";
export const oauthError = z.enum([
  "no_flow", // the callback came back in a different browser, or the sign-in was started too long ago
  "state_mismatch",
  "expired",
  "already_used",
  "wrong_user", // signed out, or signed in as someone else, before returning from the platform
  "cancelled", // the user declined on the platform
  "provider_failed", // the platform didn't confirm the account
  "linked_elsewhere", // that account belongs to another Fazer user
  "already_linked", // unlink the current account on that platform first
  "unavailable", // this server isn't set up to sign in on that platform yet
]);
export type OAuthError = z.infer<typeof oauthError>;

/**
 * GET /api/resolve/[platform]?handle=: who a username is on its platform, for the send screen's preview.
 * Signed-in only. The account's age comes along where the platform says (X). The send route looks the
 * username up again, fresh, before any money moves.
 */
export const accountResolveResponse = z.object({
  handle: z.string().min(1),
  userId: accountId,
  name: z.string(),
  avatarUrl: z.url().nullable(),
  accountCreatedAt: isoDate.optional(),
  /** True when the platform couldn't describe the account (Telegram's bot hasn't met them), only the ID is known. */
  unverifiedProfile: z.boolean().optional(),
  /** True when paying this account escrows to an unlinked @username (pseudo ID + protection rules). */
  usernameBound: z.boolean().optional(),
  /** True when the account is linked to a Fazer profile, so a payment lands in their wallet at once. */
  onDots: z.boolean(),
});
export type AccountResolveResponse = z.infer<typeof accountResolveResponse>;

/** What the resolve route answers for an X handle. */
export const xResolveResponse = z.object({
  handle: xHandle,
  userId: xUserId,
  name: z.string(),
  avatarUrl: z.url().nullable(),
  accountCreatedAt: isoDate,
  /** True when the account is linked to a Fazer profile, so a payment lands in their wallet at once. */
  onDots: z.boolean(),
});
export type XResolveResponse = z.infer<typeof xResolveResponse>;

// --- M3: send and activity ------------------------------------------------------------------------

/** POST /api/send. `platform` is where the recipient's account is; X unless it says otherwise. */
export const sendRequest = z
  .object({
  platform: platform.default("x"),
  handle: z.string(),
  /** Numeric/canonical account ID previewed by the sender; if the handle changed owner before submit, the server rejects with recipient_changed (#135). */
  expectedAccountId: z.string().min(1).max(128).optional(),
  amount: z.string().regex(/^(0|[1-9]\d*)(\.\d{1,18})?$/, "expected a USDC amount like 12.5"),
  /** Asset symbol for a Base mainnet send: ETH or a live B20 tokenized stock. Absent means USDC. */
  token: z.string().optional(),
  /** Made once per payment attempt by the client and reused on retry, so a retry never pays twice. */
  idempotencyKey: z.uuid(),
  /** If the payment waits in escrow: days the recipient has to claim before it can come back to the sender. */
  refundDays: z.number().int().min(MIN_REFUND_DAYS).max(MAX_REFUND_DAYS),
  /** If the payment waits in escrow: the recipient may also claim by replying on X with an address. X recipients only. */
  replyClaim: z.boolean(),
  /** Optional secret password (8-64 chars) the recipient must enter to claim this escrowed payment; hashed with scrypt on the server. */
  claimPassword: z.string().min(8, "Claim password must be at least 8 characters").max(64, "Claim password must be at most 64 characters").optional(),
  /** When true, hides this payment from public handle searches and unauthenticated claim links until platform OAuth proves ownership. */
  isPrivate: z.boolean().optional(),
  /** Approves the payment: a WebAuthn assertion (stepUpRequest) or the sender's password/PIN. */
  passkeyAssertion: z.string().min(1).optional(),
  password: approvalPassword.optional(),
  /**
   * Sent from the wallet drawn inside another site's page, like the extension's wallet on X. That page
   * could cover the wallet to fake a click, or draw a password box of its own, so these payments need a
   * passkey at any amount, and a password doesn't approve them.
   */
  onAnotherSite: z.boolean().optional(),
})
  .superRefine(handleOnPlatform)
  // Non-USDC assets carry up to 18 decimals (the route rejects over-precision for the token's own
  // decimals); USDC keeps the exact 6-decimal validation it always had.
  .refine((v) => (v.token && v.token !== "USDC") || usdcAmount.safeParse(v.amount).success, {
    path: ["amount"],
    message: "expected a USDC amount like 12.5",
  })
  .refine((v) => /[1-9]/.test(v.amount), { path: ["amount"], message: "amount must be greater than zero" })
  .refine((v) => PLATFORM_INFO[v.platform].replyClaims || !v.replyClaim, { path: ["replyClaim"], message: "claim by reply is for X recipients only" })
  .refine((v) => (!v.claimPassword && !v.isPrivate) || !v.replyClaim, {
    path: ["replyClaim"],
    message: "claim by reply is not available with password or private protection",
  });
export type SendRequest = z.input<typeof sendRequest>;

/** GET /api/settings and the PUT response. Amounts are decimal USDC. */
const networkModeSchema = z.enum(["mainnet", "testnet"]);

export const settingsSchema = z.object({
  /** Explicit user-selected environment used by server-side social automation. */
  selectedNetworkMode: networkModeSchema.optional(),
  dailyLimit: usdcBalance,
  /** @deprecated Every transfer authenticates; always reported as "0". */
  passkeyThreshold: usdcBalance,
  /** Global per-payment cap (USDC) for social channels: X replies, Telegram bot, future ones. */
  socialPayLimit: usdcBalance.optional(),
  /** Pay from X replies (#117): replying "@<bot> 5" to a post on X pays its author. */
  xReplies: z.boolean(),
  /** Whether daily limit & approval threshold also apply to internal Fazer transfers (Bridge/Gateway/Vaults to self). */
  applyLimitsInternal: z.boolean().optional(),
  /** Per-payment cap override (USDC) for Pay from X replies; null or absent inherits `socialPayLimit`. */
  xReplyLimit: usdcBalance.nullable().optional(),
  /** Telegram Bot payments enabled flag. */
  telegramBot: z.boolean().optional(),
  /** Per-payment cap override (USDC) for Telegram bot /send; null or absent inherits `socialPayLimit`. */
  telegramPerTxLimit: usdcBalance.nullable().optional(),
  /** Max rolling 24h USDC via Telegram bot /send commands. */
  telegramDailyLimit: usdcBalance.optional(),
  /** Telegram /send commands above this amount require 1-tap web approval. */
  telegramRequireWebApprovalAbove: usdcBalance.optional(),
  /** App Lock master switch: when off, only the app-entry/idle lock screen is skipped - payment verification stays mandatory. */
  appLockEnabled: z.boolean().optional(),
  /** Inactivity window before App Lock re-engages, in minutes: 30, 60, 120, or 300. */
  appLockTimeoutMinutes: z.union([z.literal(30), z.literal(60), z.literal(120), z.literal(300)]).optional(),
  /** When false, pending X funds are reported as hidden on the public x-profile endpoint (extension widget). */
  showPublicPendingOnX: z.boolean().optional(),
});
export type Settings = z.infer<typeof settingsSchema>;

/**
 * The editable settings payload one save carries, shared verbatim by the PUT contract and the passkey
 * step-up action. The client signs exactly what it saves, so the two schemas must accept the same keys:
 * a field the save carries but the step-up rejects strands every passkey approval with a bad-request
 * before the ceremony can even start.
 */
const settingsUpdateBase = settingsSchema
  .omit({ selectedNetworkMode: true })
  .extend({
    /** Left out, X replies stay as they are. */
    xReplies: z.boolean().optional(),
    applyLimitsInternal: z.boolean().optional(),
    /** @deprecated Accepted and ignored: every transfer authenticates, so the stored value is always 0. */
    passkeyThreshold: usdcBalance.optional(),
  });

/**
 * POST /api/passkey/step-up: WebAuthn options for approving one action with a passkey. Pass them to
 * navigator.credentials.get() (or @simplewebauthn/browser's startAuthentication) and send the result,
 * JSON-stringified, as `passkeyAssertion` with exactly the same action. Approvals expire after 3 minutes
 * and work once. "password" approves setting a new password, and "passkeys" adding or removing a passkey.
 */
export const stepUpRequest = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("payment"),
      platform: platform.default("x"),
      handle: z.string(),
      amount: z.string().regex(/^(0|[1-9]\d*)(\.\d{1,18})?$/, "expected a USDC amount like 12.5"),
      token: z.string().optional(),
      idempotencyKey: z.uuid(),
    })
    .superRefine(handleOnPlatform)
    .refine((v) => (v.token && v.token !== "USDC") || usdcAmount.safeParse(v.amount).success, {
      path: ["amount"],
      message: "expected a USDC amount like 12.5",
    }),
  z.object({
    type: z.literal("transfer"),
    kind: z.enum(["crypto_send", "bridge", "gateway_deposit", "gateway_mint", "fazer_send", "vault", "swap"]),
    chain: z.string().min(1),
    recipient: z.string().min(1),
    // Up to 18 decimals so a native ETH amount fits; the exact precision of the asset is enforced
    // when the action is built, not here. Absent a token the amount is USDC (6).
    amount: z.string().regex(/^(0|[1-9]\d*)(\.\d{1,18})?$/, "expected an amount like 12.5"),
    /** Asset symbol for non-USDC-denominated actions (a swap's sell token); absent means USDC. */
    token: z.string().max(12).optional(),
    idempotencyKey: z.uuid(),
  }),
  // Exactly what one settings save carries, no hand-copied subset: strict, but derived from the same
  // base as the PUT contract so a new settings field can never again pass the save yet fail the approval.
  settingsUpdateBase.extend({ type: z.literal("settings") }).strict(),
  z.object({ type: z.literal("password") }),
  z.object({ type: z.literal("passkeys") }),
  /** Turning on Two-Factor Authentication: the approval proves the existing payment credential, so a hijacked session alone can never bootstrap a 2FA security password into payment-approval power. */
  z.object({ type: z.literal("two_factor_setup") }),
  /** Switching the account between public and private: bound to the exact direction asked for. */
  z.object({ type: z.literal("profile_privacy"), isPrivate: z.boolean() }),
  /** Opting the public wallet view on or off: bound to the exact direction asked for. */
  z.object({ type: z.literal("wallet_privacy"), walletPublic: z.boolean() }),
  /** Turning on Two-Step Verification (or re-binding its Telegram account): irreversible-by-design for the victim, so the approval is exact-action-bound. */
  z.object({ type: z.literal("two_step_setup") }),
  /** Unlinking a social account: bound to the exact platform, so a hijacked session alone cannot cut the identity payments route through. */
  z.object({ type: z.literal("account_unlink"), platform: z.enum(["x", "farcaster", "github", "discord", "telegram"]) }),
]);
export type StepUpRequest = z.input<typeof stepUpRequest>;

/** The WebAuthn PublicKeyCredentialRequestOptionsJSON, passed through to the browser untouched. */
export const stepUpResponse = z.object({ options: z.looseObject({ challenge: z.string() }) });
export type StepUpResponse = z.infer<typeof stepUpResponse>;

/** `xBot`: the Fazer bot's X username when pay from X replies is set up on this site, otherwise null. */
export const settingsResponse = z.object({
  settings: settingsSchema,
  xBot: z.string().nullable(),
  xLinked: z.boolean().optional(),
  telegramBotUsername: z.string().nullable().optional(),
  telegramLinked: z.boolean().optional(),
  /** True while the account has 2FA on, bot/reply channels stay locked off (they can't answer a prompt). */
  twoFactorEnabled: z.boolean().optional(),
  spentToday: usdcBalance.optional(),
});
export type SettingsResponse = z.infer<typeof settingsResponse>;

/**
 * PUT /api/settings: the full new settings. Changing any limit or loosening security needs an approval:
 * a passkey for exactly these values (stepUpRequest type "settings"), or the password.
 */
export const settingsUpdateRequest = settingsUpdateBase
  .extend({
    passkeyAssertion: z.string().min(1).optional(),
    password: approvalPassword.optional(),
    /** A consumed 2FA step-up token may travel in the body as well as the x-fazer-step-up-token header. */
    stepUpToken: z.string().min(1).optional(),
  })
  .strict();
export type SettingsUpdateRequest = z.infer<typeof settingsUpdateRequest>;

export const networkModeRequest = z.object({ networkMode: networkModeSchema }).strict();
export const networkModeResponse = z.object({ networkMode: networkModeSchema }).strict();
export type NetworkModeResponse = z.infer<typeof networkModeResponse>;

/** PUT /api/profile/privacy: switch the account public ↔ private, approval-gated like settings. */
export const profilePrivacyRequest = z
  .object({
    isPrivate: z.boolean().optional(),
    walletPublic: z.boolean().optional(),
    passkeyAssertion: z.string().min(1).optional(),
    password: approvalPassword.optional(),
  })
  .strict()
  .refine((v) => v.isPrivate !== undefined || v.walletPublic !== undefined, { message: "isPrivate or walletPublic is required" });
export type ProfilePrivacyRequest = z.infer<typeof profilePrivacyRequest>;

// --- Approvals: the password beside passkeys (#122) -------------------------------------------------

/**
 * GET /api/approvals: what can approve the signed-in user's payments and changes. The password is locked
 * until `lockedUntil` after too many wrong guesses, and while a reset waits, a new one can be set without
 * the old from `resetAfter` on.
 */
export const approvalsResponse = z.object({
  password: z.object({
    set: z.boolean(),
    kind: z.enum(["pin", "password"]).nullable().optional(),
    lockedUntil: isoDate.nullable(),
    resetAfter: isoDate.nullable(),
    outboundCooldownUntil: isoDate.nullable().optional(),
  }),
  pin: z.boolean().optional(),
  outboundCooldownUntil: isoDate.nullable().optional(),
  passkeys: z.number().int().min(0),
});
export type ApprovalsResponse = z.infer<typeof approvalsResponse>;

/**
 * PUT /api/password: sets the password. Changing it needs `currentPassword` or a passkey (stepUpRequest
 * type "password"), unless a reset has waited its day. A first one needs a passkey when there is one, or a
 * Google sign-in from the last day (403 FRESH_SIGN_IN_REQUIRED). Response: `approvalsResponse`.
 */
export const passwordSetRequest = z.object({
  password: z.string().max(PASSWORD_MAX_LENGTH),
  currentPassword: approvalPassword.optional(),
  passkeyAssertion: z.string().min(1).optional(),
});
export type PasswordSetRequest = z.infer<typeof passwordSetRequest>;

/**
 * POST /api/password/reset starts replacing a forgotten password without a passkey: it needs a Google
 * sign-in from the last 15 minutes, and the new password can be set a day later. DELETE cancels it.
 * Both answer `approvalsResponse`.
 */

/**
 * POST /api/passkey/grant: the password or a passkey (stepUpRequest type "passkeys") approves adding or
 * removing a passkey in the next few minutes, through Better Auth's passkey routes.
 */
export const passkeyGrantRequest = z.object({
  password: approvalPassword.optional(),
  passkeyAssertion: z.string().min(1).optional(),
});
export type PasskeyGrantRequest = z.infer<typeof passkeyGrantRequest>;
export const passkeyGrantResponse = z.object({ expiresAt: isoDate });
export type PasskeyGrantResponse = z.infer<typeof passkeyGrantResponse>;

const paymentBase = z.object({
  id: z.string().min(1),
  direction: z.enum(["sent", "received"]),
  /** What the sender sent, in the asset's own precision (the token field carries the symbol). */
  amount: assetAmount,
  /** Transferred asset symbol; omitted means USDC. */
  token: z.string().optional(),
  /** The Fazer fee deducted from amount, in the asset's own precision. */
  fee: assetBalance,
  /** The other side: the recipient for sent payments, the sender for received ones (null if they have no linked X). */
  counterparty: z.object({ platform, handle: z.string(), accountId }).superRefine(shownHandleOnPlatform).nullable(),
  /** The sender's Fazer profile for received payments (and the other user for Fazer-ID transfers). */
  peer: z.object({ username: z.string(), avatarUrl: z.string().nullable() }).nullable().optional(),
  createdAt: isoDate,
  txHash: txHash.nullable(),
});

export const paymentSchema = z.discriminatedUnion("route", [
  paymentBase.extend({
    route: z.literal("direct"),
    status: z.enum(["pending", "completed", "failed"]),
    claimUrl: z.null(),
    expiresAt: z.null(),
  }),
  paymentBase.extend({
    route: z.literal("escrow"),
    status: z.enum(["pending", "held", "claimed", "refunded", "failed"]),
    claimUrl: z.url().nullable(),
    /** When an unclaimed deposit can be refunded to the sender. */
    expiresAt: isoDate,
    replyClaim: z.boolean().optional(),
    claimCode: z.string().regex(/^[0-9]{7,8}$/).nullable().optional(),
    requiresPassword: z.boolean().optional(),
    isPrivate: z.boolean().optional(),
    /** Telegram escrows: whether the bot's claim-link DM reached the recipient (null = not tried yet). */
    recipientDmStatus: z.enum(["delivered", "unreachable"]).nullable().optional(),
    /** Sender-only fallback when the DM can't be delivered: a t.me share link carrying the claim URL. */
    telegramShareUrl: z.url().optional(),
    claimTxHash: txHash.nullable().optional(),
    claimChain: z.string().nullable().optional(),
    claimBridgeTxHash: z.string().nullable().optional(),
  }),
  // A Fazer-ID transfer to/from another Fazer user (fazer_transfers): direct wallet-to-wallet on a
  // named chain, no claim flow, and the other side is always a Fazer profile, never addresses.
  paymentBase.extend({
    route: z.literal("fazer"),
    status: z.enum(["pending", "completed", "failed"]),
    chain: z.string(),
    peer: z.object({ username: z.string(), avatarUrl: z.string().nullable() }),
  }),
  // A send to a plain wallet address (crypto_transfers): always the viewer's own send, so `to` is an
  // address they chose, it never appears in anyone else's history or public activity.
  paymentBase.extend({
    route: z.literal("wallet"),
    direction: z.literal("sent"),
    status: z.enum(["pending", "completed", "failed"]),
    chain: z.string(),
    to: z.string(),
    counterparty: z.null(),
    peer: z.null(),
  }),
  // A Base-native asset swap. `amount` and `token` are the sold asset; buyToken/buyAmount are received.
  paymentBase.extend({
    route: z.literal("swap"),
    direction: z.literal("sent"),
    status: z.enum(["pending", "completed", "failed"]),
    chain: z.string(),
    buyToken: z.string(),
    buyAmount: assetAmount,
    counterparty: z.null(),
    peer: z.null(),
  }),
]);
export type Payment = z.infer<typeof paymentSchema>;
export type PaymentStatus = Payment["status"];

export const sendResponse = z.object({
  payment: paymentSchema,
  /** Authoritative fee breakdown of the send in the asset's own display units, for the receipt. */
  fees: z
    .object({
      feeMode: z.enum(["sponsored", "added_on_top", "deducted_from_amount"]),
      platformFeeBps: z.number(),
      platformFeeUsdc: z.string(),
      recipientReceiveUsdc: z.string(),
      walletDebitUsdc: z.string(),
      totalFeeUsdc: z.string(),
      sourceGasFeeUsdc: z.string(),
      sourceGasFeeUnits: z.string(),
    })
    .optional(),
});
export type SendResponse = z.infer<typeof sendResponse>;

/**
 * GET /api/payments: what the signed-in user sent, what was paid to them directly, what they claimed
 * into their Fazer wallet (as received, once the claim has landed), and their Fazer-ID transfers.
 * Newest first, paginated with `page` (≥1) and `pageSize` (1..50).
 */
export const paymentsResponse = z.object({
  payments: z.array(paymentSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(50),
});
export type PaymentsResponse = z.infer<typeof paymentsResponse>;

/** GET /api/payments/[id] */
export const paymentResponse = z.object({ payment: paymentSchema });
export type PaymentResponse = z.infer<typeof paymentResponse>;

/**
 * GET /api/refunds: the signed-in sender's escrow deposits bucketed by live on-chain
 * status - `ready` (refundable now), `pending` (still inside the recipient's claim
 * window), `refunded` (settled back to the sender). POST /api/refunds/claim reuses
 * `paymentResponse`.
 */
export const refundItemSchema = z.object({
  id: z.string().min(1),
  /** Asset symbol; omitted means USDC. */
  token: z.string().optional(),
  /** Net USDC returned to the sender, comma-formatted for display ("6,090.5"). */
  amount: z.string(),
  /** Same amount as integer base units (string), for client-side totals. */
  units: z.string().regex(/^\d+$/),
  /** Base-unit decimals for `units`; omitted means USDC's 6. */
  decimals: z.number().int().positive().optional(),
  recipientPlatform: platform,
  recipientHandle: z.string(),
  fazerUsername: z.string().nullable(),
  sentAt: isoDate,
  expiresAt: isoDate.nullable(),
  chainId: z.number().int(),
  escrowAddress: z.string().nullable(),
  depositId: z.string().nullable(),
  senderAddress: z.string().nullable(),
  depositTxHash: z.string().nullable(),
  refundTxHash: z.string().nullable(),
  refundedAt: isoDate.nullable(),
  claimCode: z.string().nullable().optional(),
  claimUrl: z.string().nullable().optional(),
});
export type RefundItem = z.infer<typeof refundItemSchema>;

export const refundBucketSchema = z.enum(["ready", "waiting", "refunded"]);
export const refundPageItemSchema = refundItemSchema.extend({ bucket: refundBucketSchema });
export type RefundPageItem = z.infer<typeof refundPageItemSchema>;

/** GET /api/refunds - paginated (status, q, platforms, limit, offset) with an always-accurate summary. */
export const refundsResponse = z.object({
  items: z.array(refundPageItemSchema),
  /** Every ready item (unfiltered) - powers Claim All. */
  readyItems: z.array(refundItemSchema),
  summary: z.object({
    readyTotalUsdc: z.string(),
    readyCount: z.number().int().nonnegative(),
    waitingTotalUsdc: z.string(),
    waitingCount: z.number().int().nonnegative(),
    refundedCount: z.number().int().nonnegative(),
    allCount: z.number().int().nonnegative(),
  }),
  pagination: z.object({
    hasMore: z.boolean(),
    nextOffset: z.number().int().nonnegative(),
  }),
  appliedStatus: z.enum(["all", "ready", "waiting", "refunded"]),
});
export type RefundsResponse = z.infer<typeof refundsResponse>;

// --- M4: claim ------------------------------------------------------------------------------------

/**
 * Claiming: the recipient signs in on the platform the payment went to, with X (GET
 * /api/x/claim/start?return=/claim/<token>) or another OAuth platform. That opens a short claim session for the account's numeric ID, and
 * then they list and claim what is waiting for it. Someone signed in to Fazer can instead claim what is
 * waiting for the accounts they've linked (/api/claim/linked), into their own wallet only.
 */

export const CLAIM_CHAINS = [
  "arc",
  "base",
  "arbitrum",
  "optimism",
  "polygon",
  "avalanche",
  "unichain",
  "monad",
  "solana",
] as const;
export const claimChainSchema = z.enum(CLAIM_CHAINS);
export type ClaimChain = z.infer<typeof claimChainSchema>;
const solanaAddressPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** GET /api/claim/link/[token]: what a shared claim link is for, before anyone signs in. */
export const claimLinkResponse = z.object({
  payment: z
    .object({
      id: z.string().min(1),
      /** Where the account the payment was sent to is, and its handle there. */
      platform,
      handle: z.string(),
      amount: assetBalance,
      fee: assetBalance,
      /** What the recipient gets: amount minus fee. */
      receive: assetBalance,
      status: z.enum(["pending", "held", "claimed", "refunded", "failed"]),
      createdAt: isoDate.optional(),
      expiresAt: isoDate,
      networkMode: networkModeSchema.optional(),
      claimFeeBps: z.number().int().nonnegative().optional(),
      claimFeeUnits: z.string().optional(),
      network: z.string().optional(),
      token: z.string().optional(),
      txHash: z.string().nullable().optional(),
      refundHours: z.number().optional(),
      sender: z
        .object({
          handle: z.string(),
          displayName: z.string().optional(),
          platform: platform.default("x"),
          avatarUrl: z.string().nullable().optional(),
          walletAddress: z.string().nullable().optional(),
        })
        .optional(),
      requiresPassword: z.boolean().optional(),
      isPrivate: z.boolean().optional(),
      replyClaim: z.boolean().optional(),
      claimCode: z.string().regex(/^[0-9]{7,8}$/).nullable().optional(),
      /** True when the payment is private and the viewer hasn't proven account ownership yet. */
      redacted: z.boolean().optional(),
    })
    .superRefine(shownHandleOnPlatform)
    .refine((v) => v.redacted === true || /[1-9]/.test(v.amount), { path: ["amount"], message: "amount must be greater than zero" }),
});
export type ClaimLinkResponse = z.infer<typeof claimLinkResponse>;

/** A payment waiting in escrow for an account: what was sent, the fee, what the account gets, and when it goes back. */
const claimablePayment = z.object({
  id: z.string().min(1),
  amount: assetAmount,
  fee: assetBalance,
  receive: assetBalance,
  networkMode: networkModeSchema.optional(),
  claimFeeBps: z.number().int().nonnegative().optional(),
  claimFeeUnits: z.string().optional(),
  createdAt: isoDate,
  expiresAt: isoDate,
  sender: z
    .object({
      handle: z.string(),
      displayName: z.string().optional(),
      platform: platform.default("x"),
      avatarUrl: z.string().nullable().optional(),
      walletAddress: z.string().nullable().optional(),
    })
    .optional(),
  network: z.string().optional(),
  token: z.string().optional(),
  txHash: z.string().nullable().optional(),
  requiresPassword: z.boolean().optional(),
  isPrivate: z.boolean().optional(),
  replyClaim: z.boolean().optional(),
  claimCode: z.string().regex(/^[0-9]{7,8}$/).nullable().optional(),
  refundHours: z.number().optional(),
});

/** GET /api/claim: the account this browser proved, on X or Farcaster, and the payments waiting for it. */
export const claimableResponse = z.object({
  account: z.object({ platform, accountId, username: z.string().min(1) }).nullable(),
  payments: z.array(claimablePayment),
});
export type ClaimableResponse = z.infer<typeof claimableResponse>;

/** GET /api/claim/check?platform=<platform>&handle=<handle>: preview profile and claimable payments waiting in escrow for a handle/ID before signing in. */
export const claimCheckResponse = z.object({
  profile: accountResolveResponse,
  payments: z.array(claimablePayment),
  hasMore: z.boolean().optional(),
  nextCursor: z.string().nullable().optional(),
});
export type ClaimCheckResponse = z.infer<typeof claimCheckResponse>;

/** POST /api/claim/verify-password: verifies a payment's claim password after OAuth ownership proof. */
export const claimVerifyPasswordRequest = z.object({
  paymentId: z.string().min(1),
  password: z.string().min(1).max(64),
  platform: platform.optional(),
});
export type ClaimVerifyPasswordRequest = z.infer<typeof claimVerifyPasswordRequest>;

export const claimVerifyPasswordResponse = z.object({
  ok: z.literal(true),
  expiresInSeconds: z.number().int().positive(),
});
export type ClaimVerifyPasswordResponse = z.infer<typeof claimVerifyPasswordResponse>;

/** POST /api/claim. Omit destination to claim into the signed-in user's Fazer wallet. */
export const claimRequest = z
  .object({
    paymentId: z.string().min(1),
    chain: claimChainSchema.optional(),
    destination: z.string().min(1).optional(),
    password: z.string().min(1).max(64).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.destination !== undefined) {
      if (val.chain === "solana") {
        if (!solanaAddressPattern.test(val.destination)) {
          ctx.addIssue({ code: "custom", path: ["destination"], message: "expected a valid Solana address" });
        }
      } else if (!/^0x[0-9a-fA-F]{40}$/.test(val.destination)) {
        ctx.addIssue({ code: "custom", path: ["destination"], message: "expected a 0x address" });
      }
    }
  });
export type ClaimRequest = z.infer<typeof claimRequest>;

/** The claim is signed and queued for the relayer; follow it until status is "claimed". */
export const claimResponse = z.object({
  paymentId: z.string().min(1),
  to: address,
  deadline: isoDate,
  chain: claimChainSchema.optional(),
  externalAddress: z.string().optional(),
  txHash: z.string().nullable().optional(),
  bridgeTxHash: z.string().nullable().optional(),
});
export type ClaimResponse = z.infer<typeof claimResponse>;

/**
 * GET /api/claim/linked: for each account linked to the signed-in user, the payments waiting for it in
 * escrow, held from before it was linked. Linking proved the account, so these claim into the user's own
 * Fazer wallet with no sign-in on the platform. Platforms with no linked account aren't listed.
 */
export const linkedClaimableResponse = z.object({
  accounts: z.array(
    z.object({
      platform,
      accountId,
      username: z.string().min(1),
      payments: z.array(claimablePayment),
      /** The newest payment to this account that went straight into the wallet: what arrived (`receive`) and when. */
      lastDirect: z.object({ receive: usdcBalance, at: isoDate }).nullable(),
    }),
  ),
});
export type LinkedClaimableResponse = z.infer<typeof linkedClaimableResponse>;

/** POST /api/claim/linked: claims one payment waiting for the user's linked account on `platform`, into their Fazer wallet. Response: `claimResponse`. */
export const linkedClaimRequest = z
  .object({
    platform,
    paymentId: z.string().min(1),
    password: z.string().optional(),
    destination: address.optional(),
  })
  // `destination` is accepted for backwards compatibility and deliberately dropped here: a linked
  // claim always pays into the user's own Fazer wallet, so the handler never sees a destination.
  .transform(({ destination: _dropped, ...rest }) => {
    void _dropped;
    return rest;
  });
export type LinkedClaimRequest = z.infer<typeof linkedClaimRequest>;

// --- Farcaster (#84) ------------------------------------------------------------------------------

/** What the resolve route answers for a Farcaster username: like X's, without the account's age. Its FID is what a payment goes to. */
export const farcasterResolveResponse = z.object({
  handle: farcasterUsername,
  userId: accountId,
  name: z.string(),
  avatarUrl: z.url().nullable(),
  /** True when the account is linked to a Fazer profile, so a payment lands in their wallet at once. */
  onDots: z.boolean(),
});
export type FarcasterResolveResponse = z.infer<typeof farcasterResolveResponse>;

/** Where a claim returns to once the account is proven: /claim, /claim/<token>, or /instantclaim. */
export const claimReturnPath = z.string().regex(/^\/(claim(\/[A-Za-z0-9_-]{43})?|instantclaim(\/[a-z]+)?)$/, "expected /claim, /claim/<token>, or /instantclaim");

// --- M3: live notifications ----------------------------------------------------------------------

export const notificationTypeSchema = z.enum(["payment", "security", "system"]);
export type NotificationKind = z.infer<typeof notificationTypeSchema>;

export const notificationMetadataSchema = z.object({
  category: z.enum(["call", "chat", "payment", "bridge", "gateway", "security", "system"]).optional(),
  actionUrl: z.string().min(1).optional(),
  actionLabel: z.string().min(1).optional(),
  sender: z
    .object({
      userId: z.string().min(1).optional(),
      name: z.string().min(1).optional(),
      username: z.string().min(1).optional(),
      avatarUrl: z.string().min(1).nullable().optional(),
    })
    .nullable()
    .optional(),
  conversationId: z.uuid().optional(),
  chain: z.string().min(1).optional(),
  sourceChain: z.string().min(1).optional(),
  destChain: z.string().min(1).optional(),
  amountUsdc: z.string().min(1).optional(),
  /** Canonical asset ticker for payment-like notifications; absent on legacy rows means parse the body, never assume. */
  assetSymbol: z.string().regex(/^[A-Z0-9]{1,12}$/).optional(),
  preview: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  fromSymbol: z.string().regex(/^[A-Z0-9]{1,12}$/).optional(),
  toSymbol: z.string().regex(/^[A-Z0-9]{1,12}$/).optional(),
});
export type NotificationMetadataDto = z.infer<typeof notificationMetadataSchema>;

export const notificationItemSchema = z.object({
  id: z.uuid(),
  type: notificationTypeSchema,
  title: z.string().min(1),
  body: z.string().min(1),
  metadata: notificationMetadataSchema.nullable().optional(),
  readAt: isoDate.nullable(),
  createdAt: isoDate,
});
export type NotificationItemDto = z.infer<typeof notificationItemSchema>;

export const notificationFilterSchema = z.enum(["all", "payments", "security", "people"]);
export type NotificationFilter = z.infer<typeof notificationFilterSchema>;

/** GET /api/notifications?page=<n>&limit=<n>&filter=<all|payments|security|people> */
export const notificationsResponse = z.object({
  items: z.array(notificationItemSchema),
  notifications: z.array(notificationItemSchema),
  unreadCount: z.int().nonnegative(),
  page: z.int().positive(),
  pageSize: z.int().positive(),
  totalCount: z.int().nonnegative(),
  totalPages: z.int().nonnegative(),
  hasPrevious: z.boolean(),
  hasNext: z.boolean(),
});
export type NotificationsResponse = z.infer<typeof notificationsResponse>;

/** DELETE /api/notifications: permanently deletes all notifications for the authenticated user. */
export const notificationsDeleteResponse = z.object({
  deletedCount: z.int().nonnegative(),
  unreadCount: z.int().nonnegative(),
});
export type NotificationsDeleteResponse = z.infer<typeof notificationsDeleteResponse>;

/** POST /api/notifications/read: mark one notification (`{ id }`) or all (`{ all: true }`) read. */
export const notificationsReadRequest = z.union([
  z.object({ id: z.uuid() }),
  z.object({ all: z.literal(true) }),
]);
export type NotificationsReadRequest = z.infer<typeof notificationsReadRequest>;

export const notificationsReadResponse = z.object({
  unreadCount: z.int().nonnegative(),
});
export type NotificationsReadResponse = z.infer<typeof notificationsReadResponse>;

// --- M4: 1:1 E2EE audio calls --------------------------------------------------------------------

export const chatCallStatusSchema = z.enum(["ringing", "accepted", "ended", "declined", "missed", "cancelled", "failed"]);
export type ChatCallStatusDto = z.infer<typeof chatCallStatusSchema>;

/** The call info a system message carries and `call:*` realtime events ship. No SDP ever crosses this boundary. */
export const chatCallInfoSchema = z.object({
  id: z.uuid(),
  status: chatCallStatusSchema,
  callerId: z.string().min(1),
  calleeId: z.string().min(1),
  durationSec: z.int().nonnegative().nullable(),
  endReason: z.string().nullable(),
  createdAt: isoDate,
});
export type ChatCallInfoDto = z.infer<typeof chatCallInfoSchema>;

/** POST /api/chat/calls */
export const chatCallStartRequest = z.object({
  conversationId: z.uuid(),
  callerKeyVersion: z.int().min(1),
  calleeKeyVersion: z.int().min(1),
});
export type ChatCallStartRequest = z.infer<typeof chatCallStartRequest>;

export const chatCallResponse = z.object({
  call: chatCallInfoSchema.extend({
    conversationId: z.uuid(),
    callerKeyVersion: z.int().min(1),
    calleeKeyVersion: z.int().min(1),
    createdAt: isoDate,
    answeredAt: isoDate.nullable(),
    connectedAt: isoDate.nullable(),
  }),
  /** True when the callee's device was online when the call started (caller shows "Ringing…"). */
  calleeOnline: z.boolean().optional(),
});
export type ChatCallResponse = z.infer<typeof chatCallResponse>;

/** POST /api/chat/calls/[id]/connected, the first writer's media-connect stamp + server clock. */
export const chatCallConnectedResponse = z.object({
  connectedAt: isoDate.nullable(),
  serverNow: isoDate,
});
export type ChatCallConnectedResponse = z.infer<typeof chatCallConnectedResponse>;

/** GET /api/chat/calls/active, null when nothing is ringing or in progress. */
export const chatCallActiveResponse = z.object({
  call: chatCallResponse.shape.call.nullable(),
  peer: z
    .object({
      id: z.string().min(1),
      name: z.string(),
      handle: z.string(),
      avatar: z.string(),
      isOnline: z.boolean(),
      activeKeyVersion: z.int().nullable(),
      publicKeys: z.record(z.string(), z.record(z.string(), z.unknown())),
    })
    .nullable(),
});
export type ChatCallActiveResponse = z.infer<typeof chatCallActiveResponse>;

/** Where a call failed, reported by the client and stored as `failed:<detail>` in end_reason. */
export const chatCallFailureDetail = z.enum(["mic", "ice_servers", "ice", "signal", "unknown"]);
export type ChatCallFailureDetail = z.infer<typeof chatCallFailureDetail>;

/** POST /api/chat/calls/[id]/end */
export const chatCallEndRequest = z.object({
  reason: z.enum(["timeout", "hangup", "failed"]).optional(),
  detail: chatCallFailureDetail.optional(),
});
export type ChatCallEndRequest = z.infer<typeof chatCallEndRequest>;

export const chatCallSignalKindSchema = z.enum(["offer", "answer", "ice", "renegotiate"]);
export type ChatCallSignalKindDto = z.infer<typeof chatCallSignalKindSchema>;

/** POST /api/chat/calls/[id]/signal, ciphertext of the E2EE-encrypted SDP/ICE payload. */
export const chatCallSignalRequest = z.object({
  kind: chatCallSignalKindSchema,
  ciphertext: z.string().min(1).max(48_000),
  iv: z.string().min(1).max(64),
});
export type ChatCallSignalRequest = z.infer<typeof chatCallSignalRequest>;

export const chatCallSignalDto = z.object({
  id: z.int(),
  callId: z.uuid(),
  fromUserId: z.string().min(1),
  kind: chatCallSignalKindSchema,
  ciphertext: z.string(),
  iv: z.string(),
  createdAt: isoDate,
});
export type ChatCallSignalDto = z.infer<typeof chatCallSignalDto>;

export const chatCallSignalResponse = z.object({ signal: chatCallSignalDto });
export type ChatCallSignalResponse = z.infer<typeof chatCallSignalResponse>;

/** GET /api/chat/calls/[id]/signals?after=<id> */
export const chatCallSignalsResponse = z.object({ signals: z.array(chatCallSignalDto) });
export type ChatCallSignalsResponse = z.infer<typeof chatCallSignalsResponse>;

/** GET /api/chat/calls/ice, TURN/STUN servers for RTCPeerConnection. */
export const chatCallIceResponse = z.object({
  iceServers: z.array(
    z.looseObject({
      urls: z.union([z.string(), z.array(z.string())]),
      username: z.string().optional(),
      credential: z.string().optional(),
    }),
  ),
});
export type ChatCallIceResponse = z.infer<typeof chatCallIceResponse>;

/** GET /api/chat/conversations/[id]/messages?limit=<n>&before=<cursor> */
export const chatMessageEnvelopeSchema = z.looseObject({
  id: z.uuid(),
  conversationId: z.uuid(),
  senderId: z.string(),
  kind: z.enum(["text", "payment", "system"]),
  ciphertext: z.string().nullable(),
  iv: z.string().nullable(),
  senderKeyVersion: z.int(),
  recipientKeyVersion: z.int(),
  clientId: z.string().nullable().optional(),
  replyToId: z.uuid().nullable().optional(),
  isPinned: z.boolean().optional(),
  isBookmarked: z.boolean().optional(),
  deliveredAt: z.string().nullable().optional(),
  readAt: z.string().nullable().optional(),
  editedAt: z.string().nullable().optional(),
  deletedAt: z.string().nullable().optional(),
  expiresAt: z.string().nullable().optional(),
  createdAt: z.string(),
});

export const chatMessagesPageResponse = z.object({
  messages: z.array(chatMessageEnvelopeSchema),
  /** Keyset cursor for the next older page; null when this was the last page. */
  nextCursor: z.string().nullable(),
});
export type ChatMessagesPageResponse = z.infer<typeof chatMessagesPageResponse>;
