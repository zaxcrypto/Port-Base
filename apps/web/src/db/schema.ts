import { sql } from "drizzle-orm";
import { bigint, boolean, check, customType, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid, type AnyPgColumn as AnyColumn } from "drizzle-orm/pg-core";
import { NETWORK_MODES, type NetworkMode } from "@/lib/network-mode";
import { PLATFORMS } from "@/lib/platforms";

/**
 * Database schema. Money rules live here as constraints too, so a bug in route code cannot write a
 * payment the escrow could never settle.
 *
 * - Token amounts are integer base units in numeric(78, 0), which holds any uint256, read back as bigint.
 * - Recipients are keyed by their account's numeric ID on its platform (an X user ID, a Farcaster FID),
 *   never the handle.
 * - Addresses and hashes are stored lowercase, so equality lookups cannot miss on checksum casing.
 */

const units = customType<{ data: bigint; driverData: string }>({
  dataType: () => "numeric(78, 0)",
  toDriver: (value) => value.toString(),
  fromDriver: (value) => BigInt(value),
});

const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull();

const ADDRESS = `'^0x[0-9a-f]{40}$'`;
const BYTES32 = `'^0x[0-9a-f]{64}$'`;
const X_USER_ID = `'^[0-9]{1,19}$'`;
const networkModeColumn = () => text("network_mode", { enum: NETWORK_MODES }).$type<NetworkMode>().notNull().default("mainnet");
const knownNetworkMode = (column: AnyColumn) => sql`${column} in ('mainnet', 'testnet')`;

/** A platform column's check, from PLATFORMS: adding a platform there regenerates every such constraint. */
const knownPlatform = (column: AnyColumn) => sql`${column} in (${sql.raw(PLATFORMS.map((p) => `'${p}'`).join(", "))})`;

/** Better Auth's core user table, with plural table names. */
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  /** Set when the user passed the private beta invite gate. Null while the gate is unanswered. */
  betaAccessGrantedAt: timestamp("beta_access_granted_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * DB-backed private beta invite codes, complementing the static BETA_ACCESS_CODES env list so
 * invites can be issued and revoked without a redeploy. `code` is stored normalized (trimmed,
 * lowercased); redemption is one atomic conditional UPDATE so a single-use code can never be
 * spent twice under concurrency.
 */
export const betaAccessCodes = pgTable("beta_access_codes", {
  code: text("code").primaryKey(),
  maxUses: integer("max_uses").notNull().default(1),
  usedCount: integer("used_count").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const MAINNET_ACCESS_MODES = ["private", "public"] as const;
export type MainnetAccessMode = (typeof MAINNET_ACCESS_MODES)[number];

/**
 * Deployment runtime toggles editable from /admin without a redeploy. A NULL column means "unset":
 * resolution falls back to the env var exactly as before this table existed, so a fresh or reverted
 * deployment behaves identically to the pre-runtime-config world. Single row, id "default".
 *
 * - defaultNetworkMode: the network mode new users land in until they explicitly choose one.
 * - mainnetAccessMode: "private" keeps mainnet behind the invite-code beta gate; "public" opens
 *   it to every signed-in user.
 */
export const appRuntimeConfig = pgTable(
  "app_runtime_config",
  {
    id: text("id").notNull().default("default").primaryKey(),
    defaultNetworkMode: text("default_network_mode", { enum: NETWORK_MODES }).$type<NetworkMode>(),
    mainnetAccessMode: text("mainnet_access_mode", { enum: MAINNET_ACCESS_MODES }).$type<MainnetAccessMode>(),
    /** Whether voice calls are enabled for all users (default false - coming soon). */
    callsGlobalEnabled: boolean("calls_global_enabled").notNull().default(false),
    /** Whether voice calls are enabled for admin users (default true for admin testing). */
    callsAdminEnabled: boolean("calls_admin_enabled").notNull().default(true),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("app_runtime_config_network_mode_known", sql`${t.defaultNetworkMode} is null or ${t.defaultNetworkMode} in ('mainnet', 'testnet')`),
    check("app_runtime_config_access_mode_known", sql`${t.mainnetAccessMode} is null or ${t.mainnetAccessMode} in ('private', 'public')`),
  ],
);

/** Better Auth sessions. The cookie holds a signed token; the row is the source of truth. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /**
     * Minted from Telegram Mini App init data rather than a Google sign-in (auth.ts additionalFields).
     * Such a session never counts as a fresh sign-in for a first password or a password reset.
     */
    viaTelegram: boolean("via_telegram").notNull().default(false),
    /**
     * False when a user with 2FA enabled signs in via Google, Email OTP, or Telegram until they
     * complete the server-side 2FA gate. Defaults true so users without 2FA are unaffected.
     */
    mfaVerified: boolean("mfa_verified").notNull().default(true),
    /**
     * False when a user with Two-Step Verification (login password) enabled signs in until they
     * pass the server-side 2SV gate. Defaults true so users without 2SV are unaffected.
     */
    twoStepVerified: boolean("two_step_verified").notNull().default(true),
  },
  (t) => [index("sessions_user_id").on(t.userId)],
);

/** Sign-in providers linked to a user (Google). Better Auth owns this table. */
export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("accounts_user_id").on(t.userId), unique("accounts_provider_account").on(t.providerId, t.accountId)],
);

/** Short-lived values such as OAuth state. Better Auth owns this table. */
export const verifications = pgTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verifications_identifier").on(t.identifier)],
);

/** Passkeys registered through Better Auth's passkey plugin (it owns this table and its field names). */
export const passkeys = pgTable(
  "passkeys",
  {
    id: text("id").primaryKey(),
    name: text("name"),
    /** Base64 of the COSE public key. */
    publicKey: text("public_key").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Base64url credential ID. */
    credentialID: text("credential_id").notNull().unique(),
    counter: integer("counter").notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: boolean("backed_up").notNull(),
    transports: text("transports"),
    createdAt: timestamp("created_at", { withTimezone: true }),
    aaguid: text("aaguid"),
  },
  (t) => [index("passkeys_user_id").on(t.userId)],
);

/**
 * One passkey approval for one action (a specific payment, or a settings change), single use and
 * short-lived. The action is stored as a hash, so an approval cannot be replayed for anything else.
 */
export const stepUpChallenges = pgTable(
  "step_up_challenges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    challenge: text("challenge").notNull().unique(),
    actionHash: text("action_hash").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  () => [check("step_up_action_hash_format", sql.raw(`action_hash ~ '^[0-9a-f]{64}$'`))],
);

/**
 * The password that approves payments and settings changes as well as a passkey (#122), kept only as a
 * slow scrypt hash. Wrong guesses in a row lock it for a while (approval-password.ts). A reset with no
 * passkey to approve it waits: the new password can be set from reset_after on.
 */
export const approvalPasswords = pgTable(
  "approval_passwords",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    hash: text("hash"),
    /** Wrong guesses since the last right one. */
    failedAttempts: integer("failed_attempts").default(0).notNull(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    resetAfter: timestamp("reset_after", { withTimezone: true }),
    /** Set to now + 24h after a Payment PIN reset; blocks Tier 2 outbound transfers/external bridges while allowing Tier 1 self-moves & incoming claims. */
    outboundCooldownUntil: timestamp("outbound_cooldown_until", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("approval_passwords_failed_attempts_non_negative", sql`${t.failedAttempts} >= 0`)],
);

/**
 * Better Auth's passkey routes take no approval of their own, so adding or removing a passkey needs one of
 * these first: a short-lived permission from a password or passkey approval the user just gave (auth.ts).
 */
export const approvalGrants = pgTable(
  "approval_grants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    action: text("action", { enum: ["passkeys"] }).notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => [index("approval_grants_user_id").on(t.userId), check("approval_grants_action_known", sql`${t.action} in ('passkeys')`)],
);

/** One Circle developer-controlled wallet binding per user and isolated network mode. */
export const wallets = pgTable(
  "wallets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    networkMode: networkModeColumn(),
    circleWalletId: text("circle_wallet_id").notNull().unique(),
    /** Sent to Circle on createWallets, so a retried sign-in gets the same wallet back. */
    circleIdempotencyKey: uuid("circle_idempotency_key").notNull().unique(),
    address: text("address").notNull(),
    blockchain: text("blockchain").notNull().default("ARC"),
    /** Last USDC balance the backend verified onchain, decimal string; deposit detection + RPC fallback. */
    lastSyncedUsdc: text("last_synced_usdc"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("wallets_user_mode_uidx").on(t.userId, t.networkMode),
    index("wallets_user_mode_idx").on(t.userId, t.networkMode),
    uniqueIndex("wallets_mode_address_uidx").on(t.networkMode, t.address),
    check("wallets_network_mode_known", knownNetworkMode(t.networkMode)),
    check("wallets_address_format", sql.raw(`address ~ ${ADDRESS}`)),
    check("wallets_blockchain_mode", sql`(${t.networkMode} = 'mainnet' and ${t.blockchain} in ('ARC', 'BASE')) or (${t.networkMode} = 'testnet' and ${t.blockchain} = 'ARC-TESTNET')`),
  ],
);

/**
 * Immutable audit copy of every wallet row erased by account deletion: if funds are later
 * discovered on-chain at one of these addresses, support can still attribute them (F-02).
 * No foreign key - the user row is gone by design.
 */
export const deletedWalletRecords = pgTable(
  "deleted_wallet_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id").notNull(),
    networkMode: networkModeColumn(),
    provider: text("provider").notNull(),
    address: text("address").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("deleted_wallet_records_user_idx").on(t.userId)],
);

/**
 * Single-use swap quote IDs (F-06): a row exists iff the quote was claimed by an execution that
 * passed approval, so Postgres' primary key is the cross-instance atomic claim. `expiresAt`
 * mirrors the token's own `exp` so the opportunistic pruner can drop dead rows.
 */
export const usedSwapQuoteJtis = pgTable(
  "used_swap_quote_jtis",
  {
    jti: text("jti").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("used_swap_quote_jtis_expires_idx").on(t.expiresAt)],
);

/**
 * Unique Fazer profile & handle (`@steve`) bound 1-to-1 to a Fazer user (email).
 * Case-insensitive unique index on `username` prevents duplicate or lookalike claims across accounts.
 */
export const profiles = pgTable(
  "profiles",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    username: text("username").notNull(),
    displayName: text("display_name").notNull(),
    avatarUrl: text("avatar_url"),
    bio: text("bio"),
    discoverable: boolean("discoverable").notNull().default(true),
    isPrivate: boolean("is_private").notNull().default(false),
    /** Opt-in: the /api/users/[username]/wallet view. Existing rows stay false = hidden. */
    walletPublic: boolean("wallet_public").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("profiles_username_lower_uidx").on(sql`lower(${t.username})`),
    check("profiles_username_format", sql.raw(`username ~ '^[a-z0-9](?:[a-z0-9_.]{1,18}[a-z0-9])$'`)),
    check("profiles_username_no_consecutive_punct", sql.raw(`username !~ '(\\.\\.|__|\\._|_\\.)'`)),
    check("profiles_bio_max_length", sql`char_length(${t.bio}) <= 120`),
  ],
);

/**
 * Per-chain Circle developer-controlled wallet cache (Base, Arbitrum, Optimism, Polygon, Avalanche,
 * Unichain, Monad, Solana, etc.) so recipient wallet resolution is instant and consistent.
 */
export const chainWallets = pgTable(
  "chain_wallets",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: networkModeColumn(),
    chain: text("chain").notNull(),
    circleWalletId: text("circle_wallet_id").notNull().unique(),
    address: text("address").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.networkMode, t.chain] }),
    index("chain_wallets_mode_address_idx").on(t.networkMode, t.address),
    check("chain_wallets_network_mode_known", knownNetworkMode(t.networkMode)),
  ],
);

export const FAZER_TRANSFER_STATUSES = ["pending", "completed", "failed"] as const;
export type FazerTransferStatus = (typeof FAZER_TRANSFER_STATUSES)[number];

export const SEND_FEE_MODES = ["sponsored", "added_on_top", "deducted_from_amount"] as const;
export type SendFeeMode = (typeof SEND_FEE_MODES)[number];

/**
 * Direct Fazer-to-Fazer USDC transfers across any supported testnet chain.
 * Enforces idempotency per (sender, idempotencyKey) and prohibits self-transfers at the DB level.
 */
export const fazerTransfers = pgTable(
  "fazer_transfers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    senderUserId: text("sender_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    recipientUserId: text("recipient_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    networkMode: networkModeColumn(),
    recipientUsername: text("recipient_username").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    chain: text("chain").notNull(),
    senderAddress: text("sender_address").notNull(),
    recipientAddress: text("recipient_address").notNull(),
    amountUnits: units("amount_units").notNull(),
    recipientUnits: units("recipient_units"),
    walletDebitUnits: units("wallet_debit_units"),
    feeUnits: units("fee_units").notNull().default(sql`'0'`),
    gasFeeUnits: units("gas_fee_units").notNull().default(sql`'0'`),
    platformFeeUnits: units("platform_fee_units").notNull().default(sql`'0'`),
    feeMode: text("fee_mode", { enum: SEND_FEE_MODES }).$type<SendFeeMode>().notNull().default("sponsored"),
    sponsoredGasCents: integer("sponsored_gas_cents").notNull().default(0),
    /** Transferred asset: absent on legacy rows means USDC (6 decimals). */
    tokenSymbol: text("token_symbol").notNull().default("USDC"),
    tokenDecimals: integer("token_decimals").notNull().default(6),
    txHash: text("tx_hash"),
    circleTxId: text("circle_tx_id"),
    status: text("status", { enum: FAZER_TRANSFER_STATUSES })
      .$type<FazerTransferStatus>()
      .notNull()
      .default("pending"),
    errorMessage: text("error_message"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("fazer_transfers_sender_mode_idem_uidx").on(t.senderUserId, t.networkMode, t.idempotencyKey),
    index("fazer_transfers_sender_mode_created_idx").on(t.senderUserId, t.networkMode, t.createdAt),
    index("fazer_transfers_recipient_mode_created_idx").on(t.recipientUserId, t.networkMode, t.createdAt),
    check("fazer_transfers_network_mode_known", knownNetworkMode(t.networkMode)),
    check("fazer_transfers_amount_positive", sql`${t.amountUnits} > 0`),
    check("fazer_transfers_no_self_send", sql`${t.senderUserId} <> ${t.recipientUserId}`),
    check("fazer_transfers_fee_mode_known", sql`${t.feeMode} in ('sponsored', 'added_on_top', 'deducted_from_amount')`),
  ],
);

/**
 * Sends to a plain wallet address on another chain (/api/send/crypto). One row is written before the
 * chain transfer is attempted and dedupes retries on (user_id, idempotency_key), so a retried request
 * can never reserve spend or move money twice. `tx_hash` fills in once the transfer is confirmed.
 */
export const cryptoTransfers = pgTable(
  "crypto_transfers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    networkMode: networkModeColumn(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    chain: text("chain").notNull(),
    fromAddress: text("from_address").notNull(),
    toAddress: text("to_address").notNull(),
    amountUnits: units("amount_units").notNull(),
    recipientUnits: units("recipient_units"),
    walletDebitUnits: units("wallet_debit_units"),
    feeUnits: units("fee_units").notNull().default(sql`'0'`),
    gasFeeUnits: units("gas_fee_units").notNull().default(sql`'0'`),
    platformFeeUnits: units("platform_fee_units").notNull().default(sql`'0'`),
    feeMode: text("fee_mode", { enum: SEND_FEE_MODES }).$type<SendFeeMode>().notNull().default("sponsored"),
    sponsoredGasCents: integer("sponsored_gas_cents").notNull().default(0),
    /** Transferred asset: absent on legacy rows means USDC (6 decimals). */
    tokenSymbol: text("token_symbol").notNull().default("USDC"),
    tokenDecimals: integer("token_decimals").notNull().default(6),
    txHash: text("tx_hash"),
    status: text("status", { enum: FAZER_TRANSFER_STATUSES })
      .$type<FazerTransferStatus>()
      .notNull()
      .default("pending"),
    errorMessage: text("error_message"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("crypto_transfers_user_mode_idem_uidx").on(t.userId, t.networkMode, t.idempotencyKey),
    index("crypto_transfers_user_mode_created_idx").on(t.userId, t.networkMode, t.createdAt),
    check("crypto_transfers_network_mode_known", knownNetworkMode(t.networkMode)),
    check("crypto_transfers_amount_positive", sql`${t.amountUnits} > 0`),
    check("crypto_transfers_fee_mode_known", sql`${t.feeMode} in ('sponsored', 'added_on_top', 'deducted_from_amount')`),
  ],
);

/**
 * Accounts on every platform linked to Fazer users, so payments to a linked account land in its user's
 * wallet at once. Keyed by the account's ID on its platform, never the username, and every lookup matches
 * the platform as well as the ID, so an X user ID and an equal Farcaster FID never meet. One active link
 * per account, and per user and platform. Unlinking sets unlinked_at and keeps the row for the audit trail.
 */
export const identities = pgTable(
  "identities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    platform: text("platform", { enum: PLATFORMS }).notNull(),
    /** The X user ID, the Farcaster FID: whatever number the platform keeps for the account. */
    accountId: text("account_id").notNull(),
    /** The username at link time, for display only. */
    username: text("username").notNull(),
    /** When the account was created, as its platform reported at link time. */
    accountCreatedAt: timestamp("account_created_at", { withTimezone: true }),
    linkedAt: timestamp("linked_at", { withTimezone: true }).defaultNow().notNull(),
    unlinkedAt: timestamp("unlinked_at", { withTimezone: true }),
  },
  (t) => [
    check("identities_platform_known", knownPlatform(t.platform)),
    check("identities_account_id_format", sql.raw(`account_id ~ ${X_USER_ID}`)),
    uniqueIndex("identities_active_account").on(t.platform, t.accountId).where(sql`${t.unlinkedAt} is null`),
    uniqueIndex("identities_active_user").on(t.userId, t.platform).where(sql`${t.unlinkedAt} is null`),
  ],
);

/**
 * In-progress OAuth sign-ins, on X and every OAuth platform after it, to link an account or to claim.
 * Each is bound to one browser by a random cookie (only its hash is stored), to the platform it was
 * started for, and, for a link, to the Google user who started it; single use with a short expiry. The
 * table keeps the name it had when X was the only one.
 */
export const xOauthFlows = pgTable(
  "x_oauth_flows",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    platform: text("platform", { enum: PLATFORMS }).notNull().default("x"),
    cookieHash: text("cookie_hash").notNull().unique(),
    state: text("state").notNull(),
    codeVerifier: text("code_verifier").notNull(),
    /** "link" ties an X account to a Fazer user; "claim" proves X ownership to claim escrowed funds. */
    purpose: text("purpose", { enum: ["link", "claim"] }).notNull().default("link"),
    /** The Google user who started a link flow; claim flows need no Fazer account. */
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    /** Where a claim flow returns to: /claim or /claim/<token>. */
    returnPath: text("return_path"),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => [
    index("x_oauth_flows_expires_at_idx").on(t.expiresAt),
    check("x_oauth_flows_cookie_hash_format", sql.raw(`cookie_hash ~ '^[0-9a-f]{64}$'`)),
    check("x_oauth_flows_platform_known", knownPlatform(t.platform)),
    check("x_oauth_flows_purpose_known", sql`${t.purpose} in ('link', 'claim')`),
    check(
      "x_oauth_flows_purpose_shape",
      sql`(${t.purpose} = 'link' and ${t.userId} is not null and ${t.returnPath} is null) or (${t.purpose} = 'claim' and ${t.userId} is null)`,
    ),
    check("x_oauth_flows_return_path", sql.raw(`return_path is null or return_path ~ '^/(claim(/[A-Za-z0-9_-]{43})?|instantclaim(/[a-z]+)?)$'`)),
  ],
);

/**
 * Proof that this browser controls an account, for claiming escrowed funds: an X account (X OAuth) or a
 * Farcaster account (Sign In with Farcaster). Short-lived. The table and its ID column keep the names
 * they had when X was the only platform.
 */
export const claimSessions = pgTable(
  "x_claim_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** SHA-256 of the session cookie; the cookie value itself is never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    platform: text("platform", { enum: PLATFORMS }).notNull().default("x"),
    /** The X user ID, or the Farcaster FID. */
    accountId: text("x_user_id").notNull(),
    username: text("username").notNull(),
    /** When the account was created: as X reported at sign-in, or when the FID got its first Farcaster name. */
    accountCreatedAt: timestamp("account_created_at", { withTimezone: true }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("x_claim_sessions_expires_at_idx").on(t.expiresAt),
    check("x_claim_sessions_token_hash_format", sql.raw(`token_hash ~ '^[0-9a-f]{64}$'`)),
    check("x_claim_sessions_x_user_id_format", sql.raw(`x_user_id ~ ${X_USER_ID}`)),
    check("x_claim_sessions_platform_known", knownPlatform(t.platform)),
  ],
);

/**
 * In-progress Sign In with Farcaster requests, to claim escrowed funds or to link an account. Each is bound
 * to one browser by a random cookie (only its hash is stored) and to the nonce in the message the
 * Farcaster app signs, and is single use with a short expiry. The relay channel's token stays here, so
 * only the server reads the signed message.
 */
export const farcasterSignIns = pgTable(
  "farcaster_sign_ins",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cookieHash: text("cookie_hash").notNull().unique(),
    nonce: text("nonce").notNull(),
    channelToken: text("channel_token").notNull(),
    /** "claim" proves a Farcaster account to claim escrowed funds; "link" ties it to a Fazer user. */
    purpose: text("purpose", { enum: ["claim", "link"] }).notNull().default("claim"),
    /** The Fazer user who started a link; claims need no Fazer account. */
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    /** Where a claim returns to: /claim or /claim/<token>. A link stays on the page that started it. */
    returnPath: text("return_path"),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => [
    index("farcaster_sign_ins_expires_at_idx").on(t.expiresAt),
    check("farcaster_sign_ins_cookie_hash_format", sql.raw(`cookie_hash ~ '^[0-9a-f]{64}$'`)),
    check("farcaster_sign_ins_nonce_format", sql.raw(`nonce ~ '^[A-Za-z0-9]{16,64}$'`)),
    check("farcaster_sign_ins_purpose_known", sql`${t.purpose} in ('claim', 'link')`),
    check(
      "farcaster_sign_ins_purpose_shape",
      sql`(${t.purpose} = 'claim' and ${t.userId} is null and ${t.returnPath} is not null) or (${t.purpose} = 'link' and ${t.userId} is not null and ${t.returnPath} is null)`,
    ),
    check("farcaster_sign_ins_return_path", sql.raw(`return_path is null or return_path ~ '^/(claim(/[A-Za-z0-9_-]{43})?|instantclaim(/[a-z]+)?)$'`)),
  ],
);

/** Per-user security settings, enforced before Fazer asks Circle to sign. */
export const settings = pgTable(
  "settings",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    dailyLimitUnits: units("daily_limit_units").notNull(),
    passkeyThresholdUnits: units("passkey_threshold_units").notNull(),
    /** Global per-payment cap (USDC base units) for social channels: X replies, Telegram bot, future ones. */
    socialPayLimitUnits: units("social_pay_limit_units").notNull().default(sql`20000000`),
    /** Pay from X replies (#117): on since this time, null when off. Replies posted before it never pay. */
    xRepliesFrom: timestamp("x_replies_from", { withTimezone: true }),
    /** Per-payment cap override for X replies; null inherits socialPayLimitUnits. */
    xReplyLimitUnits: units("x_reply_limit_units"),
    /** When true, daily limit & approval threshold also apply to internal Fazer transfers (Bridge/Gateway/Vaults to self). */
    applyLimitsInternal: boolean("apply_limits_internal").notNull().default(false),
    /** Telegram Bot payments: on since this time, null when off. Messages older than this timestamp are ignored. */
    telegramBotFrom: timestamp("telegram_bot_from", { withTimezone: true }),
    /** Per-payment cap override for Telegram bot /send commands; null inherits socialPayLimitUnits. */
    telegramPerTxLimitUnits: units("telegram_per_tx_limit_units"),
    /** Max rolling 24h USDC base units via Telegram bot /send commands (default 100 USDC). */
    telegramDailyLimitUnits: units("telegram_daily_limit_units").notNull().default(sql`100000000`),
    /** Telegram /send commands above this amount require 1-tap web approval (default 50 USDC). */
    telegramRequireWebApprovalAboveUnits: units("telegram_require_web_approval_above_units").notNull().default(sql`50000000`),
    /** The user-selected cryptographic environment for social automation and server-side jobs. */
    selectedNetworkMode: text("selected_network_mode", { enum: NETWORK_MODES }).$type<NetworkMode>().notNull().default("mainnet"),
    /** App Lock master switch: when false the app-entry/idle lock screen never engages. Payment verification is unaffected. */
    appLockEnabled: boolean("app_lock_enabled").notNull().default(true),
    /** Inactivity window before App Lock re-engages: one of 30, 60, 120, 300 minutes. */
    appLockTimeoutMinutes: integer("app_lock_timeout_minutes").notNull().default(30),
    /** When false, the public X-profile endpoint reports this user's pending funds as hidden (extension widget). */
    showPublicPendingOnX: boolean("show_public_pending_on_x").notNull().default(true),
    /** Per-user asset visibility overrides ({ hidden, shown }), synced across devices. */
    assetVisibilityPrefs: jsonb("asset_visibility_prefs").$type<{ hidden: string[]; shown: string[] }>(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("settings_daily_limit_non_negative", sql`${t.dailyLimitUnits} >= 0`),
    check("settings_passkey_threshold_non_negative", sql`${t.passkeyThresholdUnits} >= 0`),
    check("settings_social_pay_limit_non_negative", sql`${t.socialPayLimitUnits} >= 0`),
    check("settings_x_reply_limit_non_negative", sql`${t.xReplyLimitUnits} is null or ${t.xReplyLimitUnits} >= 0`),
    check("settings_telegram_per_tx_non_negative", sql`${t.telegramPerTxLimitUnits} is null or ${t.telegramPerTxLimitUnits} >= 0`),
    check("settings_telegram_daily_non_negative", sql`${t.telegramDailyLimitUnits} >= 0`),
    check("settings_telegram_web_approval_non_negative", sql`${t.telegramRequireWebApprovalAboveUnits} >= 0`),
    check("settings_selected_network_mode_known", knownNetworkMode(t.selectedNetworkMode)),
    check("settings_app_lock_timeout_known", sql`${t.appLockTimeoutMinutes} in (30, 60, 120, 300)`),
  ],
);

/**
 * Server-authoritative App Lock state, written only by the lock endpoints - never by settings saves.
 * A signed unlock cookie is valid only when minted after `lockedAt`: editing client storage or a stale
 * cookie surviving a WebView kill can never bypass the lock, on any device.
 */
export const userAppLockState = pgTable("user_app_lock_state", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Set by manual Lock Now, inactivity timeout, or Telegram Mini App close. Null means not force-locked. */
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  /** Last successful App Lock factor verification (Passkey, PIN, or TOTP). */
  unlockedAt: timestamp("unlocked_at", { withTimezone: true }),
  /** Last throttled real-activity heartbeat while unlocked. */
  lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
  updatedAt: updatedAt(),
});

/**
 * Atomic per-user daily outbound spend ledger (UTC day YYYY-MM-DD). Locked with `SELECT ... FOR UPDATE`
 * before any fund movement so concurrent requests can never race past the user's daily limit.
 */
export const dailySpend = pgTable(
  "daily_spend",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: networkModeColumn(),
    dayUtc: text("day_utc").notNull(),
    spentUnits: units("spent_units").notNull().default(sql`0`),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.networkMode, t.dayUtc] }),
    check("daily_spend_network_mode_known", knownNetworkMode(t.networkMode)),
    check("daily_spend_non_negative", sql`${t.spentUnits} >= 0`),
  ],
);

/**
 * Audit trail for security-setting changes: every write records the user, each field's old and new
 * value (string base units for money fields), and when. Written inside the same transaction as the
 * settings upsert so a change can never land unlogged.
 */
export const settingsAudit = pgTable(
  "settings_audit",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    changes: jsonb("changes").$type<Record<string, { from: string | boolean | null; to: string | boolean | null }>>().notNull(),
    /** Whether a verified approval (passkey step-up or password) gated this change. */
    approved: boolean("approved").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("settings_audit_user_created").on(t.userId, t.createdAt)],
);

export const PAYMENT_ROUTES = ["direct", "escrow"] as const;
export const DIRECT_STATUSES = ["pending", "completed", "failed"] as const;
export const ESCROW_STATUSES = ["pending", "held", "claimed", "refunded", "failed"] as const;
export type PaymentRoute = (typeof PAYMENT_ROUTES)[number];
export type PaymentStatus = (typeof DIRECT_STATUSES)[number] | (typeof ESCROW_STATUSES)[number];

/**
 * Every payment a user starts. Direct payments go wallet to wallet; escrow payments are deposits in
 * DotsPayEscrow under recipientKey(recipient_platform, recipient account ID, escrow_salt).
 */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    senderUserId: text("sender_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    networkMode: networkModeColumn(),
    /** Client-made key: the same key from the same sender and mode never creates a second payment. */
    idempotencyKey: uuid("idempotency_key").notNull(),
    /** Normalized recipient and amount, so a reused key with a different request is refused. */
    requestFingerprint: text("request_fingerprint").notNull(),

    /** Where the recipient's account is: "x", or "farcaster" since #84. */
    recipientPlatform: text("recipient_platform", { enum: PLATFORMS }).notNull().default("x"),
    /** The recipient's X user ID, or Farcaster FID. The column keeps its name from when X was the only platform. */
    recipientAccountId: text("recipient_x_user_id").notNull(),
    /** The handle the sender typed, for display only. */
    recipientHandle: text("recipient_handle").notNull(),
    /** Telegram escrows: the numeric user ID a username-bound recipient verified as theirs (initData bind). */
    boundTelegramUserId: text("bound_telegram_user_id"),
    /** Telegram escrows: whether the recipient's bot DM went out, "delivered" | "unreachable" | null = not tried. */
    recipientDmStatus: text("recipient_dm_status").$type<"delivered" | "unreachable">(),
    /** Telegram escrows: the DM's message_id, so its claim buttons can be stripped once the payment closes. */
    recipientDmMessageId: bigint("recipient_dm_message_id", { mode: "number" }),
    /** Set for direct payments: the Fazer account the money went to. */
    recipientUserId: text("recipient_user_id").references(() => users.id, { onDelete: "restrict" }),

    route: text("route", { enum: PAYMENT_ROUTES }).notNull(),
    status: text("status", { enum: [...new Set([...DIRECT_STATUSES, ...ESCROW_STATUSES])] as [string, ...string[]] })
      .$type<PaymentStatus>()
      .notNull(),

    tokenAddress: text("token_address").notNull(),
    tokenSymbol: text("token_symbol").notNull().default("USDC"),
    tokenDecimals: integer("token_decimals").notNull().default(6),
    buyToken: text("buy_token"),
    buyAmount: text("buy_amount"),
    amountUnits: units("amount_units").notNull(),
    feeUnits: units("fee_units").notNull().default(sql`0`),
    /** Locked-in claim fee at deposit time; null on legacy rows means no claim fee was recorded. */
    claimFeeUnits: units("claim_fee_units"),

    escrowSalt: text("escrow_salt"),
    escrowRecipientKey: text("escrow_recipient_key"),
    /** Escrow only: the DotsPayEscrow the deposit goes to (lowercase). Null on rows from before it was recorded. */
    escrowAddress: text("escrow_address"),
    /** The deposit's ID in that escrow; IDs restart at 1 in every escrow. */
    escrowDepositId: units("escrow_deposit_id"),
    /** Escrow only: the days the sender gave the recipient to claim (1 to 30), passed to deposit. */
    refundDays: integer("refund_days"),
    /** Escrow only: the sender let the recipient claim by replying on X with an address. */
    replyClaim: boolean("reply_claim").notNull().default(false),
    /** Short numeric order/claim code (e.g. "6473874") for targeted X-reply claiming (`#6473874`). */
    claimCode: text("claim_code"),
    /** When claims stop and the sender can be refunded: the deposit's refundAt once it is mined. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** SHA-256 of the claim-link token; the token itself is never stored. */
    claimTokenHash: text("claim_token_hash"),
    /** Optional scrypt hash of the sender-chosen claim password (never plaintext). */
    claimPasswordHash: text("claim_password_hash"),
    /** Consecutive wrong claim password guesses; locks after 5 tries in a row. */
    claimPasswordAttempts: integer("claim_password_attempts").notNull().default(0),
    /** Set while wrong guesses lock claim password verification on this payment. */
    claimPasswordLockedUntil: timestamp("claim_password_locked_until", { withTimezone: true }),
    /** When true, hidden from public handle search and unauthenticated claim links until OAuth proves ownership. */
    isPrivate: boolean("is_private").notNull().default(false),
    /** Destination chain chosen by the claimer ("arc", "base", "arbitrum", "optimism", "polygon", "avalanche", "ethereum", "solana"). */
    claimChain: text("claim_chain"),
    /** Final external payout address when claiming cross-chain via CCTP V2 (0x EVM or Solana base58). */
    claimExternalAddress: text("claim_external_address"),
    /** CCTP V2 burn transaction hash on Arc when claiming to a non-Arc external chain. */
    claimBridgeTxHash: text("claim_bridge_tx_hash"),

    circleApproveTxId: text("circle_approve_tx_id"),
    circleTxId: text("circle_tx_id"),
    /** While set and in the future, one worker is submitting this payment to Circle. */
    processingUntil: timestamp("processing_until", { withTimezone: true }),
    /** Failed submission attempts; after MAX_SUBMIT_ATTEMPTS the payment is marked failed. */
    submitAttempts: integer("submit_attempts").notNull().default(0),
    txHash: text("tx_hash"),
    /** The claim destination: requested while held, final once claimed. */
    claimedTo: text("claimed_to"),
    /** Backend EIP-712 claim signature for claimedTo, valid until claimDeadline; the relayer submits it. */
    claimSignature: text("claim_signature"),
    claimDeadline: timestamp("claim_deadline", { withTimezone: true }),
    /** When the current claim was signed: counts towards the X account's daily claim limit. */
    claimRequestedAt: timestamp("claim_requested_at", { withTimezone: true }),
    /** The relayer's Circle transaction submitting the claim. */
    claimCircleTxId: text("claim_circle_tx_id"),
    /** The relayer's Circle transaction refunding an expired deposit. */
    refundCircleTxId: text("refund_circle_tx_id"),
    /** Refunds Circle failed; part of the refund's idempotency key, so a retry is a new transaction. */
    refundAttempts: integer("refund_attempts").notNull().default(0),
    claimTxHash: text("claim_tx_hash"),
    refundTxHash: text("refund_tx_hash"),
    failureReason: text("failure_reason"),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("payments_sender_mode_idempotency_key").on(t.senderUserId, t.networkMode, t.idempotencyKey),
    unique("payments_mode_escrow_deposit").on(t.networkMode, t.escrowAddress, t.escrowDepositId),
    uniqueIndex("payments_mode_claim_code_uidx").on(t.networkMode, t.claimCode).where(sql`${t.claimCode} is not null`),
    uniqueIndex("payments_mode_claim_token_uidx").on(t.networkMode, t.claimTokenHash).where(sql`${t.claimTokenHash} is not null`),
    index("payments_sender_mode_created").on(t.senderUserId, t.networkMode, t.createdAt.desc()),
    index("payments_recipient_user_mode").on(t.recipientUserId, t.networkMode),
    index("payments_mode_held_by_account")
      .on(t.networkMode, t.recipientPlatform, t.recipientAccountId)
      .where(sql`${t.route} = 'escrow' and ${t.status} = 'held'`),
    index("payments_mode_escrow_account_created_id_idx")
      .on(t.networkMode, t.recipientPlatform, t.recipientAccountId, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.route} = 'escrow' and ${t.status} in ('pending', 'held')`),
    index("payments_x_handle_pending_idx")
      .on(t.recipientPlatform, sql`lower(${t.recipientHandle})`, t.status)
      .where(sql`${t.route} = 'escrow' and ${t.status} in ('pending', 'held')`),
    index("payments_mode_expiry").on(t.networkMode, t.expiresAt).where(sql`${t.status} = 'held'`),
    index("payments_mode_status_created_idx").on(t.networkMode, t.status, t.createdAt),
    index("payments_mode_recipient_created_idx")
      .on(t.networkMode, t.recipientUserId, t.createdAt)
      .where(sql`${t.recipientUserId} is not null`),
    index("payments_mode_held_expires_idx").on(t.networkMode, t.expiresAt).where(sql`${t.status} = 'held'`),
    check("payments_network_mode_known", knownNetworkMode(t.networkMode)),

    check("payments_route_known", sql`${t.route} in ('direct', 'escrow')`),
    check("payments_amount_positive", sql`${t.amountUnits} > 0`),
    check("payments_fee_non_negative", sql`${t.feeUnits} >= 0`),
    check("payments_recipient_x_user_id_format", sql.raw(`route = 'direct' or recipient_x_user_id ~ ${X_USER_ID}`)),
    check("payments_recipient_platform_known", knownPlatform(t.recipientPlatform)),
    // Claim by reply reads replies on X, so it exists only for X recipients.
    check("payments_reply_claim_on_x", sql`${t.recipientPlatform} = 'x' or not ${t.replyClaim}`),
    check("payments_claim_code_format", sql.raw(`claim_code is null or claim_code ~ '^[0-9]{7,8}$'`)),
    check("payments_token_address_format", sql.raw(`token_address ~ ${ADDRESS}`)),
    check("payments_claimed_to_format", sql.raw(`claimed_to is null or claimed_to ~ ${ADDRESS}`)),
    check("payments_escrow_address_format", sql.raw(`escrow_address is null or escrow_address ~ ${ADDRESS}`)),
    check(
      "payments_hash_formats",
      sql.raw(
        `(escrow_salt is null or escrow_salt ~ ${BYTES32}) and (escrow_recipient_key is null or escrow_recipient_key ~ ${BYTES32})` +
          ` and (tx_hash is null or tx_hash ~ ${BYTES32}) and (claim_tx_hash is null or claim_tx_hash ~ ${BYTES32})` +
          ` and (refund_tx_hash is null or refund_tx_hash ~ ${BYTES32}) and (claim_token_hash is null or claim_token_hash ~ '^[0-9a-f]{64}$')`,
      ),
    ),
    check(
      "payments_direct_shape",
      sql`${t.route} <> 'direct' or (
        ${t.status} in ('pending', 'completed', 'failed')
        and ${t.recipientUserId} is not null
        and ${t.escrowSalt} is null and ${t.escrowRecipientKey} is null and ${t.escrowDepositId} is null
        and ${t.expiresAt} is null and ${t.claimTokenHash} is null and ${t.claimedTo} is null
        and ${t.refundDays} is null and not ${t.replyClaim} and ${t.claimCode} is null and ${t.escrowAddress} is null
        and ${t.claimPasswordHash} is null and not ${t.isPrivate}
        and ${t.claimChain} is null and ${t.claimExternalAddress} is null and ${t.claimBridgeTxHash} is null
      )`,
    ),
    check("payments_password_attempts_non_negative", sql`${t.claimPasswordAttempts} >= 0`),
    check("payments_recipient_dm_status_known", sql`${t.recipientDmStatus} is null or ${t.recipientDmStatus} in ('delivered', 'unreachable')`),
    check(
      "payments_bound_telegram_escrow",
      sql`${t.boundTelegramUserId} is null or (${t.recipientPlatform} = 'telegram' and ${t.route} = 'escrow' and ${t.boundTelegramUserId} ~ '^[0-9]+$')`,
    ),
    check("payments_password_no_reply_claim", sql`${t.claimPasswordHash} is null or not ${t.replyClaim}`),
    check("payments_private_no_reply_claim", sql`not ${t.isPrivate} or not ${t.replyClaim}`),
    check(
      "payments_escrow_shape",
      sql`${t.route} <> 'escrow' or (
        ${t.status} in ('pending', 'held', 'claimed', 'refunded', 'failed')
        and ${t.escrowSalt} is not null and ${t.escrowRecipientKey} is not null and ${t.expiresAt} is not null
        and ${t.refundDays} is not null and ${t.refundDays} between 1 and 30
      )`,
    ),
    check("payments_deposit_recorded", sql`${t.status} not in ('held', 'claimed', 'refunded') or ${t.escrowDepositId} is not null`),
    check("payments_claim_destination", sql`${t.status} <> 'claimed' or ${t.claimedTo} is not null`),
    check("payments_claim_signature_format", sql.raw(`claim_signature is null or claim_signature ~ '^0x[0-9a-f]{130}$'`)),
    check("payments_claim_signature_complete", sql`(${t.claimSignature} is null) = (${t.claimDeadline} is null)`),
    check(
      "payments_claim_chain_known",
      sql`${t.claimChain} is null or ${t.claimChain} in ('arc', 'base', 'arbitrum', 'optimism', 'polygon', 'avalanche', 'unichain', 'monad', 'solana')`,
    ),
    check("payments_claim_bridge_hash_format", sql.raw(`claim_bridge_tx_hash is null or claim_bridge_tx_hash ~ ${BYTES32}`)),
    check(
      "payments_claim_cross_chain_shape",
      sql`(${t.claimChain} is null and ${t.claimExternalAddress} is null and ${t.claimBridgeTxHash} is null) or (${t.claimChain} is not null and ${t.claimChain} <> 'arc' and ${t.claimExternalAddress} is not null)`,
    ),
  ],
);

/** Every event DotsPayEscrow emitted, as indexed from the chain: the source of truth for reconciliation. */
export const escrowEvents = pgTable(
  "escrow_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    networkMode: networkModeColumn(),
    txHash: text("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    blockNumber: bigint("block_number", { mode: "bigint" }).notNull(),
    event: text("event", { enum: ["Deposited", "Claimed", "Refunded", "Paid"] }).notNull(),
    /** The escrow that emitted it (lowercase). Null on events indexed before it was recorded. */
    escrowAddress: text("escrow_address"),
    /** Set for Deposited, Claimed and Refunded. */
    depositId: units("deposit_id"),
    /** The decoded arguments, with integers as decimal strings. */
    args: jsonb("args").$type<Record<string, string>>().notNull(),
    indexedAt: timestamp("indexed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique("escrow_events_mode_log").on(t.networkMode, t.txHash, t.logIndex),
    index("escrow_events_mode_deposit").on(t.networkMode, t.depositId),
    check("escrow_events_network_mode_known", knownNetworkMode(t.networkMode)),
    check("escrow_events_tx_hash_format", sql.raw(`tx_hash ~ ${BYTES32}`)),
    check("escrow_events_event_known", sql`${t.event} in ('Deposited', 'Claimed', 'Refunded', 'Paid')`),
  ],
);

export const X_MENTION_STATUSES = ["pending", "paid", "refused", "ignored"] as const;
export type XMentionStatus = (typeof X_MENTION_STATUSES)[number];

/**
 * Pay from X replies (#117): every reply that mentioned the Fazer bot with an amount, keyed by its post
 * ID, so a post pays at most once however often X shows it. The money goes through `payments` like any
 * other send; this row keeps what the reply asked for and what came of it.
 */
export const xMentions = pgTable(
  "x_mentions",
  {
    /** The reply's X post ID. */
    postId: text("post_id").notNull(),
    networkMode: networkModeColumn(),
    /** Who wrote the reply, by X user ID: the sender, if that account is linked and has this switched on. */
    authorAccountId: text("author_account_id").notNull(),
    /** Their username when the reply was read, for the bot's answer only. */
    authorHandle: text("author_handle").notNull(),
    /** Who wrote the post being replied to: who gets paid. */
    recipientAccountId: text("recipient_account_id").notNull(),
    /** Their username when the reply was read: looked up again before paying, and must still be them. */
    recipientHandle: text("recipient_handle").notNull(),
    amountUnits: units("amount_units").notNull(),
    /** The thread, where the recipient can claim by replying with an address. */
    conversationId: text("conversation_id").notNull(),
    postedAt: timestamp("posted_at", { withTimezone: true }).notNull(),
    status: text("status", { enum: X_MENTION_STATUSES }).$type<XMentionStatus>().notNull().default("pending"),
    /** Why it was refused or ignored: a SendFailure, or "not_on" when the author hasn't switched this on. */
    reason: text("reason"),
    /** Tries that hit a passing outage (X or the chain); after a few the reply is refused. */
    attempts: integer("attempts").notNull().default(0),
    paymentId: uuid("payment_id")
      .references(() => payments.id, { onDelete: "restrict" })
      .unique(),
    /** The bot's answer in the thread, once posted. */
    replyPostId: text("reply_post_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.networkMode] }),
    index("x_mentions_mode_pending").on(t.networkMode, t.createdAt).where(sql`${t.status} = 'pending'`),
    check("x_mentions_network_mode_known", knownNetworkMode(t.networkMode)),
    check("x_mentions_status_known", sql`${t.status} in ('pending', 'paid', 'refused', 'ignored')`),
    check("x_mentions_amount_positive", sql`${t.amountUnits} > 0`),
    check(
      "x_mentions_id_formats",
      sql.raw(
        `post_id ~ ${X_USER_ID} and author_account_id ~ ${X_USER_ID} and recipient_account_id ~ ${X_USER_ID}` +
          ` and conversation_id ~ ${X_USER_ID} and (reply_post_id is null or reply_post_id ~ ${X_USER_ID})`,
      ),
    ),
    check("x_mentions_paid_has_payment", sql`${t.status} <> 'paid' or ${t.paymentId} is not null`),
  ],
);

export const X_CLAIM_MENTION_STATUSES = ["pending", "claiming", "claimed", "refused", "ignored"] as const;
export type XClaimMentionStatus = (typeof X_CLAIM_MENTION_STATUSES)[number];

/**
 * Claim by X mention (@bot claim [usdc] [#code] <0xAddress>): keyed by postId so a tweet mentioning the
 * bot can never trigger duplicate claim attempts across cron passes.
 */
export const xClaimMentions = pgTable(
  "x_claim_mentions",
  {
    postId: text("post_id").notNull(),
    networkMode: networkModeColumn(),
    authorAccountId: text("author_account_id").notNull(),
    authorHandle: text("author_handle").notNull(),
    authorCreatedAt: timestamp("author_created_at", { withTimezone: true }),
    destination: text("destination").notNull(),
    claimCode: text("claim_code"),
    token: text("token").notNull().default("USDC"),
    conversationId: text("conversation_id").notNull(),
    postedAt: timestamp("posted_at", { withTimezone: true }).notNull(),
    status: text("status", { enum: X_CLAIM_MENTION_STATUSES }).$type<XClaimMentionStatus>().notNull().default("pending"),
    reason: text("reason"),
    claimedCount: integer("claimed_count").notNull().default(0),
    claimedTotalUnits: units("claimed_total_units").notNull().default(sql`0`),
    claimedPaymentIds: jsonb("claimed_payment_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    replyPostId: text("reply_post_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.networkMode] }),
    index("x_claim_mentions_mode_pending").on(t.networkMode, t.createdAt).where(sql`${t.status} = 'pending'`),
    index("x_claim_mentions_mode_claiming").on(t.networkMode, t.createdAt).where(sql`${t.status} = 'claiming'`),
    check("x_claim_mentions_network_mode_known", knownNetworkMode(t.networkMode)),
    check("x_claim_mentions_status_known", sql`${t.status} in ('pending', 'claiming', 'claimed', 'refused', 'ignored')`),
    check("x_claim_mentions_destination_format", sql.raw(`destination ~ ${ADDRESS}`)),
    check("x_claim_mentions_claim_code_format", sql.raw(`claim_code is null or claim_code ~ '^[0-9]{7,8}$'`)),
    check(
      "x_claim_mentions_id_formats",
      sql.raw(
        `post_id ~ ${X_USER_ID} and author_account_id ~ ${X_USER_ID}` +
          ` and conversation_id ~ ${X_USER_ID} and (reply_post_id is null or reply_post_id ~ ${X_USER_ID})`,
      ),
    ),
  ],
);

/** Idempotent Circle webhook deliveries, isolated by the endpoint's cryptographic environment. */
export const circleWebhookEvents = pgTable(
  "circle_webhook_events",
  {
    networkMode: networkModeColumn(),
    notificationId: text("notification_id").notNull(),
    subscriptionType: text("subscription_type").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.networkMode, t.notificationId] }),
    check("circle_webhook_events_network_mode_known", knownNetworkMode(t.networkMode)),
  ],
);

/** How far each indexer has read: a block for the escrow, a post ID for X mentions ("x-mentions"). */
export const indexerCursors = pgTable("indexer_cursors", {
  name: text("name").primaryKey(),
  block: bigint("block", { mode: "bigint" }).notNull(),
  updatedAt: updatedAt(),
});

/** Fixed-window request counters, shared by every server instance. Old windows are pruned as they pass. */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.windowStart] }),
    index("rate_limits_window_start_idx").on(t.windowStart),
  ],
);

/**
 * Telegram Mini App sign-in handoffs: Google blocks OAuth inside Telegram's WebView, so the mini app
 * hands the sign-in to the system browser with one of these tokens. When Google finishes there, the
 * browser bounces into Telegram (`t.me/<bot>?startapp=auth_<code>`) with a fresh exchange code, and the
 * mini app trades that code, once, for a session. The token itself is never exchangeable: it sits in a
 * link anyone could be handed. `user_id` and `exchange_code_hash` fill in when the external sign-in
 * completes; `used_at` when the mini app traded the code in.
 */
export const tmaHandoffs = pgTable(
  "tma_handoffs",
  {
    token: text("token").primaryKey(),
    /**
     * The Telegram user whose verified Mini App init data started the handoff. Only that same Telegram
     * user can exchange its code, so a code someone else produced can't sign a victim into their account.
     */
    telegramUserId: text("telegram_user_id").notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    /**
     * SHA-256 (hex) of the one-time exchange code /complete hands to Telegram once the sign-in binds a
     * user. Only this code is exchangeable, never the token, which travels in the public Google link.
     */
    exchangeCodeHash: text("exchange_code_hash").unique(),
  },
  (t) => [
    index("tma_handoffs_expiry").on(t.expiresAt),
    check("tma_handoffs_token_format", sql.raw(`token ~ '^[A-Za-z0-9_-]{43}$'`)),
    check("tma_handoffs_telegram_user_id_format", sql.raw(`telegram_user_id ~ '^[1-9][0-9]{0,15}$'`)),
    check("tma_handoffs_exchange_code_hash_format", sql.raw(`exchange_code_hash is null or exchange_code_hash ~ '^[0-9a-f]{64}$'`)),
  ],
);

/** When each alert was last sent, so a problem that persists alerts at most once an hour. */
export const alertsSent = pgTable("alerts_sent", {
  key: text("key").primaryKey(),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }).notNull(),
});

/** Per-mode CCTP bridge sponsorship & safety configuration (editable from /admin). */
export const bridgeSettings = pgTable(
  "bridge_settings",
  {
    id: text("id").notNull().default("default"),
    networkMode: networkModeColumn(),
    bridgeEnabled: boolean("bridge_enabled").notNull().default(true),
    autoMintEnabled: boolean("auto_mint_enabled").notNull().default(true),
    minAutoMintUsdcUnits: units("min_auto_mint_usdc_units").notNull().default(sql`'1000000'`),
    maxDailyUserAutoMints: integer("max_daily_user_auto_mints").notNull().default(100),
    sponsorSolanaAtaRent: boolean("sponsor_solana_ata_rent").notNull().default(true),
    gasBufferPct: integer("gas_buffer_pct").notNull().default(15),
    treasuryEvmAddress: text("treasury_evm_address"),
    treasurySolanaAddress: text("treasury_solana_address"),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.networkMode] }),
    check("bridge_settings_network_mode_known", knownNetworkMode(t.networkMode)),
  ],
);

/** Per-mode, per-chain CCTP bridge enablement & USD sponsorship limits (cents = USD * 100). */
export const bridgeChainRules = pgTable(
  "bridge_chain_rules",
  {
    chainId: text("chain_id").notNull(),
    networkMode: networkModeColumn(),
    enabled: boolean("enabled").notNull().default(true),
    autoMintEnabled: boolean("auto_mint_enabled").notNull().default(true),
    maxSingleMintCents: integer("max_single_mint_cents").notNull().default(10),
    dailyCapCents: integer("daily_cap_cents").notNull().default(1000),
    minRelayerReserveCents: integer("min_relayer_reserve_cents").notNull().default(1000),
    platformFeeBps: integer("platform_fee_bps").notNull().default(5),
    recoverGasFee: boolean("recover_gas_fee").notNull().default(true),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.networkMode, t.chainId] }),
    check("bridge_chain_rules_network_mode_known", knownNetworkMode(t.networkMode)),
  ],
);

/** Daily sponsored gas spend per chain (UTC date YYYY-MM-DD). */
export const bridgeDailySpend = pgTable(
  "bridge_daily_spend",
  {
    dayUtc: text("day_utc").notNull(),
    networkMode: networkModeColumn(),
    chainId: text("chain_id").notNull(),
    spentCents: integer("spent_cents").notNull().default(0),
    mintCount: integer("mint_count").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.dayUtc, t.networkMode, t.chainId] }),
    check("bridge_daily_spend_network_mode_known", knownNetworkMode(t.networkMode)),
  ],
);

/**
 * Per-user daily free Arc transaction counter (UTC date YYYY-MM-DD).
 * Up to 50 Arc actions/day are 100% Fazer-sponsored; tx #51+ deducts exact Arc gas (~$0.004 USDC, 0% Fazer fee).
 */
export const arcDailyUserQuota = pgTable(
  "arc_daily_user_quota",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: networkModeColumn(),
    dayUtc: text("day_utc").notNull(),
    usedCount: integer("used_count").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.networkMode, t.dayUtc] }),
    check("arc_daily_user_quota_network_mode_known", knownNetworkMode(t.networkMode)),
    check("arc_daily_user_quota_non_negative", sql`${t.usedCount} >= 0`),
  ],
);

export const RELAYER_RESERVATION_STATUSES = ["active", "consumed", "released"] as const;
export type RelayerReservationStatus = (typeof RELAYER_RESERVATION_STATUSES)[number];

/**
 * Unified source & destination native gas reservations across Bridge, Send, Escrow, and Gateway
 * so concurrent requests can never overdraw Fazer's EVM or Solana relayer wallets.
 */
export const relayerGasReservations = pgTable(
  "relayer_gas_reservations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chainId: text("chain_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: networkModeColumn(),
    kind: text("kind").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    reservedWei: units("reserved_wei").notNull(),
    actualWei: units("actual_wei"),
    actualCostCents: integer("actual_cost_cents"),
    status: text("status", { enum: RELAYER_RESERVATION_STATUSES })
      .$type<RelayerReservationStatus>()
      .notNull()
      .default("active"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("relayer_gas_reservations_user_mode_kind_key_uidx").on(t.userId, t.networkMode, t.kind, t.idempotencyKey),
    index("relayer_gas_reservations_active_mode_chain_idx").on(t.networkMode, t.chainId, t.status, t.expiresAt),
    check("relayer_gas_reservations_network_mode_known", knownNetworkMode(t.networkMode)),
    check("relayer_gas_reservations_status_known", sql`${t.status} in ('active', 'consumed', 'released')`),
  ],
);

export const BRIDGE_TRANSFER_STATUSES = ["burned", "minted", "failed"] as const;
export type BridgeTransferStatus = (typeof BRIDGE_TRANSFER_STATUSES)[number];

/** Persistent CCTP bridge transfer log so in-flight or failed mints are never lost. */
export const bridgeTransfers = pgTable(
  "bridge_transfers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: networkModeColumn(),
    burnTxHash: text("burn_tx_hash").notNull(),
    sourceChain: text("source_chain").notNull(),
    destChain: text("dest_chain").notNull(),
    amountUnits: units("amount_units").notNull(),
    recipient: text("recipient").notNull(),
    isManualClaim: boolean("is_manual_claim").notNull().default(false),
    status: text("status", { enum: BRIDGE_TRANSFER_STATUSES }).$type<BridgeTransferStatus>().notNull().default("burned"),
    mintTxHash: text("mint_tx_hash"),
    feeUnits: units("fee_units").notNull().default(sql`'0'`),
    gasFeeUnits: units("gas_fee_units").notNull().default(sql`'0'`),
    sourceGasFeeUnits: units("source_gas_fee_units").notNull().default(sql`'0'`),
    destGasFeeUnits: units("dest_gas_fee_units").notNull().default(sql`'0'`),
    platformFeeUnits: units("platform_fee_units").notNull().default(sql`'0'`),
    feeTxHash: text("fee_tx_hash"),
    sponsoredGasCents: integer("sponsored_gas_cents").notNull().default(0),
    errorMessage: text("error_message"),
    /** Destination mint gas (wei; lamports on Solana) reserved from the relayer while status is 'burned'. */
    reservedGasWei: units("reserved_gas_wei").notNull().default(sql`'0'`),
    /** Circle Forwarding Service mints on the destination; our relayer never pays gas there. */
    forwarded: boolean("forwarded").notNull().default(false),
    /** maxFee passed to depositForBurnWithHook: forward fee + protocol fee ceiling in 6-dec units. */
    forwardMaxFeeUnits: units("forward_max_fee_units").notNull().default(sql`'0'`),
    /** The burn went through FazerBridgeRouter (atomic fee+burn) rather than approve+burn+fee transfer. */
    viaRouter: boolean("via_router").notNull().default(false),
    mintAttempts: integer("mint_attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    idempotencyKey: uuid("idempotency_key"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("bridge_transfers_mode_burn_tx_uidx").on(t.networkMode, t.burnTxHash),
    index("bridge_transfers_user_mode_created").on(t.userId, t.networkMode, t.createdAt),
    index("bridge_transfers_mode_status_created").on(t.networkMode, t.status, t.createdAt),
    index("bridge_transfers_user_mode_created_idx").on(t.userId, t.networkMode, t.createdAt.desc()),
    index("bridge_transfers_mode_burned_auto_idx")
      .on(t.networkMode, t.nextAttemptAt, t.createdAt)
      .where(sql`${t.status} = 'burned' and ${t.isManualClaim} = false`),
    uniqueIndex("bridge_transfers_user_mode_idem_uidx")
      .on(t.userId, t.networkMode, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    check("bridge_transfers_network_mode_known", knownNetworkMode(t.networkMode)),
  ],
);

/** Audit trail for every /admin configuration or operational action. */
export const adminAuditLogs = pgTable(
  "admin_audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    adminUserId: text("admin_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    adminEmail: text("admin_email").notNull(),
    action: text("action").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("admin_audit_logs_created").on(t.createdAt)],
);

export const GATEWAY_DEPOSIT_STATUSES = [
  "submitted",
  "indexing",
  "finalized",
  "failed",
] as const;

export type GatewayDepositStatus = (typeof GATEWAY_DEPOSIT_STATUSES)[number];

/** Persistent Circle Gateway deposit log so indexing/finalized balances are tracked reliably. */
export const gatewayDeposits = pgTable(
  "gateway_deposits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: networkModeColumn(),
    sourceChain: text("source_chain").notNull(),
    sourceDomain: integer("source_domain").notNull(),
    depositor: text("depositor").notNull(),
    token: text("token").notNull().default("USDC"),
    amountUnits: units("amount_units").notNull(),
    gasFeeUnits: units("gas_fee_units").notNull().default(sql`'0'`),
    sponsoredGasCents: integer("sponsored_gas_cents").notNull().default(0),
    txHash: text("tx_hash"),
    circleTxId: text("circle_tx_id"),
    circleApproveTxId: text("circle_approve_tx_id"),
    idempotencyKey: text("idempotency_key"),
    status: text("status", { enum: GATEWAY_DEPOSIT_STATUSES })
      .$type<GatewayDepositStatus>()
      .notNull()
      .default("submitted"),
    errorMessage: text("error_message"),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("gateway_deposits_mode_tx_uidx").on(t.networkMode, t.txHash).where(sql`${t.txHash} is not null`),
    index("gateway_deposits_user_mode_created").on(t.userId, t.networkMode, t.createdAt),
    index("gateway_deposits_mode_status_created").on(t.networkMode, t.status, t.createdAt),
    uniqueIndex("gateway_deposits_user_mode_idem_uidx")
      .on(t.userId, t.networkMode, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    check("gateway_deposits_network_mode_known", knownNetworkMode(t.networkMode)),
  ],
);

export const GATEWAY_MINT_STATUSES = [
  "signed",
  "attested",
  "minting",
  "finalized",
  "failed",
] as const;

export type GatewayMintStatus = (typeof GATEWAY_MINT_STATUSES)[number];

/** Persistent Circle Gateway mint log so attested transfers never get stuck or lost. */
export const gatewayMints = pgTable(
  "gateway_mints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: networkModeColumn(),
    sourceChain: text("source_chain").notNull(),
    sourceDomain: integer("source_domain").notNull(),
    destChain: text("dest_chain").notNull(),
    destDomain: integer("dest_domain").notNull(),
    depositor: text("depositor").notNull(),
    recipient: text("recipient").notNull(),
    token: text("token").notNull().default("USDC"),
    amountUnits: units("amount_units").notNull(),
    receiveUnits: units("receive_units").notNull(),
    platformFeeUnits: units("platform_fee_units").notNull().default(sql`'0'`),
    gasFeeUnits: units("gas_fee_units").notNull().default(sql`'0'`),
    burnIntentJson: jsonb("burn_intent_json").$type<Record<string, unknown>>(),
    burnSignature: text("burn_signature"),
    transferId: text("transfer_id"),
    attestation: text("attestation"),
    attestationSig: text("attestation_sig"),
    mintTxHash: text("mint_tx_hash"),
    useForwarder: boolean("use_forwarder").notNull().default(false),
    retryCount: integer("retry_count").notNull().default(0),
    idempotencyKey: text("idempotency_key"),
    status: text("status", { enum: GATEWAY_MINT_STATUSES })
      .$type<GatewayMintStatus>()
      .notNull()
      .default("signed"),
    errorMessage: text("error_message"),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("gateway_mints_user_mode_created").on(t.userId, t.networkMode, t.createdAt),
    index("gateway_mints_mode_status_created").on(t.networkMode, t.status, t.createdAt),
    index("gateway_mints_mode_attested_retry_idx")
      .on(t.networkMode, t.retryCount, t.createdAt)
      .where(sql`${t.status} = 'attested' and ${t.useForwarder} = false`),
    uniqueIndex("gateway_mints_user_mode_idem_uidx")
      .on(t.userId, t.networkMode, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    check("gateway_mints_network_mode_known", knownNetworkMode(t.networkMode)),
  ],
);

// ---------------------------------------------------------------------------
// Real-Time End-to-End Encrypted (E2EE) Chat
// ---------------------------------------------------------------------------

export const CHAT_MESSAGE_KINDS = ["text", "payment", "system"] as const;
export type ChatMessageKind = (typeof CHAT_MESSAGE_KINDS)[number];

export const CHAT_CALL_STATUSES = ["ringing", "accepted", "ended", "declined", "missed", "cancelled", "failed"] as const;
export type ChatCallStatus = (typeof CHAT_CALL_STATUSES)[number];

export const CHAT_CALL_SIGNAL_KINDS = ["offer", "answer", "ice", "renegotiate"] as const;
export type ChatCallSignalKind = (typeof CHAT_CALL_SIGNAL_KINDS)[number];

export const CHAT_AUTO_DELETE_OPTIONS = ["off", "24h", "7d", "30d", "90d"] as const;
export type ChatAutoDeleteOption = (typeof CHAT_AUTO_DELETE_OPTIONS)[number];

/** Public ECDH P-256 identity keys per user & version (historical keys kept so peers can decrypt old messages after rotation). */
export const chatUserKeys = pgTable(
  "chat_user_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    keyVersion: integer("key_version").notNull(),
    publicKeyJwk: jsonb("public_key_jwk").$type<JsonWebKey>().notNull(),
    fingerprint: text("fingerprint").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("chat_user_keys_user_version").on(t.userId, t.keyVersion),
    index("chat_user_keys_user_active").on(t.userId, t.isActive),
  ],
);

/** Zero-knowledge PIN-wrapped private key backups (server never sees PIN or plaintext private key). */
export const chatKeyBackups = pgTable("chat_key_backups", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  keyVersion: integer("key_version").notNull(),
  encryptedPrivateKey: text("encrypted_private_key").notNull(),
  iv: text("iv").notNull(),
  salt: text("salt").notNull(),
  iterations: integer("iterations").notNull().default(600000),
  // 1 = bare PIN PBKDF2 (legacy, offline-crackable); 2 = PIN + server-peppered input.
  kdfVersion: integer("kdf_version").notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** 1-on-1 direct conversations keyed deterministically by sorted participant IDs (`minId:maxId`). */
export const chatConversations = pgTable("chat_conversations", {
  id: uuid("id").defaultRandom().primaryKey(),
  directKey: text("direct_key").notNull().unique(),
  autoDeleteSeconds: integer("auto_delete_seconds"),
  lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Per-user folder/privacy/read/clear state within each conversation. */
export const chatParticipants = pgTable(
  "chat_participants",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    isPinned: boolean("is_pinned").notNull().default(false),
    isMuted: boolean("is_muted").notNull().default(false),
    isArchived: boolean("is_archived").notNull().default(false),
    isLocked: boolean("is_locked").notNull().default(false),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    joinedAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.conversationId, t.userId] }),
    index("chat_participants_user_folders").on(t.userId, t.isArchived, t.isLocked),
  ],
);

/** Ciphertext-only E2EE messages; zero plaintext content is ever stored on the server. */
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    senderId: text("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: CHAT_MESSAGE_KINDS }).$type<ChatMessageKind>().notNull().default("text"),
    ciphertext: text("ciphertext"),
    iv: text("iv"),
    senderKeyVersion: integer("sender_key_version").notNull().default(1),
    recipientKeyVersion: integer("recipient_key_version").notNull().default(1),
    clientId: text("client_id"),
    replyToId: uuid("reply_to_id"),
    paymentTransferId: uuid("payment_transfer_id").references(() => fazerTransfers.id, { onDelete: "set null" }),
    callId: uuid("call_id").references((): AnyColumn => chatCalls.id, { onDelete: "set null" }),
    isPinned: boolean("is_pinned").notNull().default(false),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("chat_messages_conv_created").on(t.conversationId, t.createdAt),
    index("chat_messages_conv_created_id").on(t.conversationId, t.createdAt, t.id),
    uniqueIndex("chat_messages_conv_client_id").on(t.conversationId, t.clientId).where(sql`${t.clientId} is not null`),
    index("chat_messages_expires_at").on(t.expiresAt).where(sql`${t.expiresAt} is not null`),
    index("chat_messages_conv_unread_idx")
      .on(t.conversationId, t.senderId, t.createdAt)
      .where(sql`${t.readAt} is null and ${t.deletedAt} is null`),
    check("chat_messages_kind_known", sql`${t.kind} in ('text', 'payment', 'system')`),
  ],
);

/** 1:1 E2EE WebRTC audio calls between conversation participants. */
export const chatCalls = pgTable(
  "chat_calls",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    callerId: text("caller_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    calleeId: text("callee_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status", { enum: CHAT_CALL_STATUSES }).$type<ChatCallStatus>().notNull().default("ringing"),
    callerKeyVersion: integer("caller_key_version").notNull().default(1),
    calleeKeyVersion: integer("callee_key_version").notNull().default(1),
    createdAt: createdAt(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: text("ended_by"),
    endReason: text("end_reason"),
  },
  (t) => [
    index("chat_calls_caller_status").on(t.callerId, t.status),
    index("chat_calls_callee_status").on(t.calleeId, t.status),
    index("chat_calls_conv_created").on(t.conversationId, t.createdAt),
    index("chat_calls_status_created_idx")
      .on(t.status, t.createdAt)
      .where(sql`${t.status} in ('ringing', 'accepted')`),
    check("chat_calls_status_known", sql`${t.status} in ('ringing', 'accepted', 'ended', 'declined', 'missed', 'cancelled', 'failed')`),
  ],
);

/** E2EE-encrypted WebRTC signalling payloads; the server stores ciphertext only, never SDP in the clear. */
export const chatCallSignals = pgTable(
  "chat_call_signals",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    callId: uuid("call_id")
      .notNull()
      .references(() => chatCalls.id, { onDelete: "cascade" }),
    fromUserId: text("from_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    toUserId: text("to_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: CHAT_CALL_SIGNAL_KINDS }).$type<ChatCallSignalKind>().notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("chat_call_signals_call_to").on(t.callId, t.toUserId, t.id),
    index("chat_call_signals_created_at_idx").on(t.createdAt),
    check("chat_call_signals_kind_known", sql`${t.kind} in ('offer', 'answer', 'ice', 'renegotiate')`),
  ],
);

/** Per-user "Delete for me" tombstones. */
export const chatMessageDeletions = pgTable(
  "chat_message_deletions",
  {
    messageId: uuid("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    deletedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId] })],
);

/** Per-user saved message bookmarks. */
export const chatBookmarks = pgTable(
  "chat_bookmarks",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.messageId] })],
);

/** Directional user blocks enforced server-side on messaging, typing, and presence. */
export const chatBlocks = pgTable(
  "chat_blocks",
  {
    blockerId: text("blocker_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: text("blocked_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] })],
);

/** Real-time synced user chat preferences (Notifications, Calls, Privacy, Auto-Delete, Chat Lock PIN hash). */
export const chatSettings = pgTable(
  "chat_settings",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    chatNotifications: boolean("chat_notifications").notNull().default(true),
    callNotifications: boolean("call_notifications").notNull().default(true),
    paymentNotifications: boolean("payment_notifications").notNull().default(true),
    receiveAudioCalls: boolean("receive_audio_calls").notNull().default(true),
    allowedCallersOnly: boolean("allowed_callers_only").notNull().default(false),
    allowedCallerHandles: jsonb("allowed_caller_handles").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    showOnlineStatus: boolean("show_online_status").notNull().default(true),
    sendReadReceipts: boolean("send_read_receipts").notNull().default(true),
    autoDeleteTime: text("auto_delete_time", { enum: CHAT_AUTO_DELETE_OPTIONS })
      .$type<ChatAutoDeleteOption>()
      .notNull()
      .default("off"),
    chatLockPinHash: text("chat_lock_pin_hash"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    newChatsFrom: text("new_chats_from").notNull().default("everyone"),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("chat_settings_auto_delete_known", sql`${t.autoDeleteTime} in ('off', '24h', '7d', '30d', '90d')`),
    check("chat_settings_new_chats_from_known", sql`${t.newChatsFrom} in ('everyone', 'nobody')`),
  ],
);

// ---------------------------------------------------------------------------
// Live User Notifications
// ---------------------------------------------------------------------------

export const NOTIFICATION_TYPES = ["payment", "security", "system"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Per-user activity, security, and system notifications with idempotent dedupe keys. */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: networkModeColumn(),
    type: text("type", { enum: NOTIFICATION_TYPES })
      .$type<NotificationType>()
      .notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    readAt: timestamp("read_at", { withTimezone: true }),
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("notifications_mode_dedupe_uidx").on(t.networkMode, t.dedupeKey),
    index("notifications_user_mode_created").on(t.userId, t.networkMode, t.createdAt),
    index("notifications_user_mode_created_desc").on(t.userId, t.networkMode, t.createdAt.desc(), t.id.desc()),
    index("notifications_user_mode_type_created_desc").on(t.userId, t.networkMode, t.type, t.createdAt.desc(), t.id.desc()),
    index("notifications_user_mode_unread_idx")
      .on(t.userId, t.networkMode, t.createdAt.desc())
      .where(sql`${t.readAt} is null`),
    check("notifications_network_mode_known", knownNetworkMode(t.networkMode)),
    check("notifications_type_known", sql`${t.type} in ('payment', 'security', 'system')`),
  ],
);

/** One Web Push subscription per signed-in device/browser endpoint. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("push_subscriptions_user_enabled").on(t.userId, t.enabled)],
);

/** Idempotent deduplication of Telegram webhook update deliveries. */
export const telegramWebhookUpdates = pgTable("telegram_webhook_updates", {
  updateId: bigint("update_id", { mode: "bigint" }).primaryKey(),
  processedAt: timestamp("processed_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Multi-step private DM wizard state for Telegram Bot claims & interactions. */
export const telegramBotSessions = pgTable(
  "telegram_bot_sessions",
  {
    telegramUserId: text("telegram_user_id").primaryKey(),
    state: text("state").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [index("telegram_bot_sessions_expires").on(t.expiresAt)],
);

export const TELEGRAM_APPROVAL_STATUSES = ["pending", "approved", "cancelled", "expired"] as const;
export type TelegramApprovalStatus = (typeof TELEGRAM_APPROVAL_STATUSES)[number];

/** High-value Telegram group /send requests waiting for 1-tap web approval. */
export const telegramPendingApprovals = pgTable(
  "telegram_pending_approvals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: networkModeColumn(),
    chatId: text("chat_id").notNull(),
    messageId: text("message_id").notNull(),
    recipientTelegramId: text("recipient_telegram_id").notNull(),
    recipientUsername: text("recipient_username"),
    amountUnits: units("amount_units").notNull(),
    status: text("status", { enum: TELEGRAM_APPROVAL_STATUSES })
      .$type<TelegramApprovalStatus>()
      .notNull()
      .default("pending"),
    paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("telegram_pending_approvals_user_mode_status").on(t.userId, t.networkMode, t.status),
    check("telegram_pending_approvals_network_mode_known", knownNetworkMode(t.networkMode)),
    check("telegram_pending_approvals_amount_positive", sql`${t.amountUnits} > 0`),
    check("telegram_pending_approvals_status_known", sql`${t.status} in ('pending', 'approved', 'cancelled', 'expired')`),
  ],
);

export const MFA_PREFERRED_METHODS = ["passkey", "totp", "password"] as const;
export type MfaPreferredMethod = (typeof MFA_PREFERRED_METHODS)[number];

/** Per-user Two-Factor Authentication (2FA) settings: encrypted TOTP secret, optional 2FA security password, lockout state. */
export const userMfaSettings = pgTable("user_mfa_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  /** AES-256-GCM encrypted base32 TOTP secret (v1:<iv>:<tag>:<ciphertext>). */
  totpSecretEnc: text("totp_secret_enc"),
  totpVerifiedAt: timestamp("totp_verified_at", { withTimezone: true }),
  /** Replay protection: highest 30-second TOTP time step accepted so a 6-digit code cannot be reused. */
  lastTotpStep: bigint("last_totp_step", { mode: "bigint" }),
  /** Optional 2FA Security Password (scrypt hash via better-auth/crypto), separate from approval password. */
  securityPasswordHash: text("security_password_hash"),
  securityPasswordSetAt: timestamp("security_password_set_at", { withTimezone: true }),
  preferredMethod: text("preferred_method", { enum: MFA_PREFERRED_METHODS })
    .$type<MfaPreferredMethod>()
    .notNull()
    .default("passkey"),
  /** When false (default), 2FA step-up is mandatory for external outbound funds & security changes only; when true, internal Fazer transfers, Gateway, and own-wallet bridges also require 2FA. */
  requireInternal2fa: boolean("require_internal_2fa").notNull().default(false),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Single-use salted-hash recovery codes for anti-lockout 2FA recovery. */
export const userMfaRecoveryCodes = pgTable(
  "user_mfa_recovery_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeSalt: text("code_salt").notNull(),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("user_mfa_recovery_codes_user_id").on(t.userId)],
);

/** Short-lived (60s), single-use step-up 2FA proof tokens bound to userId + actionScope. */
export const mfaStepUpTokens = pgTable(
  "mfa_step_up_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    actionScope: text("action_scope").notNull(),
    method: text("method").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("mfa_step_up_tokens_user_scope").on(t.userId, t.actionScope)],
);

/**
 * Telegram-style Two-Step Verification (the login password): a scrypt-hashed password asked after
 * email/Google sign-in, recoverable only through the bound Telegram account or a one-time backup
 * recovery code - never through email, so a compromised mailbox can't take the account.
 */
export const userTwoStep = pgTable("user_two_step", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  /** Scrypt hash (better-auth/crypto), never plaintext. */
  passwordHash: text("password_hash"),
  /** Optional public hint, shown at the login gate. Max 60 chars, never the password itself. */
  passwordHint: text("password_hint"),
  /** The bound Telegram account's permanent numeric user ID (never the @username, which can change). */
  telegramUserId: text("telegram_user_id"),
  /** Display-only Telegram @username captured at bind time. */
  telegramUsername: text("telegram_username"),
  /** SHA-256 hash of the single-use backup recovery code (high-entropy, so unsalted). */
  recoveryCodeHash: text("recovery_code_hash"),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Relayered bridge claims, one row per destination mint Fazer paid gas for through
 * /api/bridge/claim. The caps (5 per user per day, 200 per chain per day on mainnet) are
 * enforced against this ledger before any relayer gas is spent, so dust-transfer mining cannot
 * burn the relayer down a few cents at a time. Rows write only after a confirmed mint.
 */
export const bridgeRelayerClaims = pgTable(
  "bridge_relayer_claims",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: text("network_mode", { enum: NETWORK_MODES }).$type<NetworkMode>().notNull().default("mainnet"),
    destChain: text("dest_chain").notNull(),
    mintTxHash: text("mint_tx_hash"),
    amountUnits: text("amount_units").notNull().default("0"),
    createdAt: createdAt(),
  },
  (t) => [
    index("bridge_relayer_claims_user_day").on(t.userId, t.networkMode, t.createdAt),
    index("bridge_relayer_claims_chain_day").on(t.destChain, t.networkMode, t.createdAt),
  ],
);

/**
 * Relayer ETH top-ups into user smart accounts, one row per sponsorship. The top-up exists to
 * bootstrap gasless execution, never to fund an account: caps (3 per user per day, 10 lifetime
 * per smart account) are enforced against this ledger before any new top-up is signed, so a
 * user cannot drain the relayer by cycling sponsored actions and sweeping the ETH out.
 */
// One durable dispatch slot per EVM chain, signer and nonce. Never expose signed payloads to clients.
export const relayerDispatches = pgTable("relayer_dispatches", {
  signer: text("signer").notNull(),
  operationId: uuid("operation_id").primaryKey(),
  nonce: bigint("nonce", { mode: "number" }).notNull(),
  txHash: text("tx_hash").notNull(),
  signedTx: text("signed_tx"),
  updatedAt: updatedAt(),
}, t => [uniqueIndex("relayer_dispatches_signer_nonce").on(t.signer,t.nonce)]).enableRLS();

export const smartAccountGasTopups = pgTable(
  "smart_account_gas_topups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    smartAccountAddress: text("smart_account_address").notNull(),
    amountWei: text("amount_wei").notNull(),
    txHash: text("tx_hash"),
    createdAt: createdAt(),
  },
  (t) => [
    index("smart_account_gas_topups_user_day").on(t.userId, t.createdAt),
    index("smart_account_gas_topups_account").on(t.smartAccountAddress),
  ],
);

export const TWO_STEP_SETUP_PURPOSES = ["setup", "relink"] as const;
export type TwoStepSetupPurpose = (typeof TWO_STEP_SETUP_PURPOSES)[number];

/**
 * Single-use deep-link tokens (`https://t.me/<bot>?start=2sv_<token>`, 10-minute expiry) binding a
 * Telegram account to a 2SV setup or re-link. The pending password hash rides on the token so nothing
 * half-enabled is written to `user_two_step` before the Telegram OTP completes.
 */
export const telegram2svSetupTokens = pgTable(
  "telegram_2sv_setup_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purpose: text("purpose", { enum: TWO_STEP_SETUP_PURPOSES }).$type<TwoStepSetupPurpose>().notNull().default("setup"),
    /** Pending scrypt hash for "setup"; null for "relink" (the existing password is kept). */
    passwordHash: text("password_hash"),
    passwordHint: text("password_hint"),
    /** Captured by the bot when the deep link is opened. */
    telegramUserId: text("telegram_user_id"),
    telegramUsername: text("telegram_username"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("telegram_2sv_setup_tokens_user_id").on(t.userId)],
);

export const TWO_STEP_OTP_PURPOSES = ["setup", "relink", "recovery", "disable"] as const;
export type TwoStepOtpPurpose = (typeof TWO_STEP_OTP_PURPOSES)[number];

/**
 * Short-lived (5-minute) 6-digit Telegram OTPs for 2SV setup/re-link/recovery/disable, stored hashed,
 * single-use, at most 5 guesses each. Setup/re-link OTPs are bound to their deep-link token.
 */
export const telegram2svOtps = pgTable(
  "telegram_2sv_otps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    telegramUserId: text("telegram_user_id").notNull(),
    purpose: text("purpose", { enum: TWO_STEP_OTP_PURPOSES }).$type<TwoStepOtpPurpose>().notNull(),
    otpHash: text("otp_hash").notNull(),
    setupTokenId: uuid("setup_token_id").references(() => telegram2svSetupTokens.id, { onDelete: "cascade" }),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("telegram_2sv_otps_user_purpose").on(t.userId, t.purpose)],
);


export const VERIFICATION_INTENT_CHANNELS = ["extension", "telegram", "mcp"] as const;
export type VerificationIntentChannel = (typeof VERIFICATION_INTENT_CHANNELS)[number];
export const VERIFICATION_INTENT_STATUSES = ["pending", "verifying", "executed", "cancelled", "expired", "failed"] as const;
export type VerificationIntentStatus = (typeof VERIFICATION_INTENT_STATUSES)[number];

/** Short-lived, owner-bound, single-use payment verification intents for external surfaces. */
export const paymentVerificationIntents = pgTable(
  "payment_verification_intents",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    networkMode: networkModeColumn(),
    channel: text("channel", { enum: VERIFICATION_INTENT_CHANNELS }).$type<VerificationIntentChannel>().notNull(),
    recipientPlatform: text("recipient_platform").notNull(),
    recipientHandleOrAddress: text("recipient_handle_or_address").notNull(),
    recipientAccountId: text("recipient_account_id").notNull(),
    quotedFeeUnits: text("quoted_fee_units").notNull(),
    quotedDebitUnits: text("quoted_debit_units").notNull(),
    quotedReceiveUnits: text("quoted_receive_units").notNull(),
    quotedSponsored: boolean("quoted_sponsored").notNull(),
    amount: text("amount").notNull(),
    asset: text("asset").notNull().default("USDC"),
    chain: text("chain").notNull().default("arc"),
    refundDays: integer("refund_days").notNull().default(7),
    replyClaim: boolean("reply_claim").notNull().default(false),
    isPrivate: boolean("is_private").notNull().default(false),
    idempotencyKey: text("idempotency_key").notNull(),
    paymentId: text("payment_id"),
    status: text("status", { enum: VERIFICATION_INTENT_STATUSES }).$type<VerificationIntentStatus>().notNull().default("pending"),
    txHash: text("tx_hash"),
    errorMessage: text("error_message"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    executedAt: timestamp("executed_at", { withTimezone: true }),
  },
  (t) => [
    index("payment_verification_intents_user_mode_created").on(t.userId, t.networkMode, t.createdAt.desc()),
    index("payment_verification_intents_mode_status_expires").on(t.networkMode, t.status, t.expiresAt),
    check("pvi_network_mode_known", knownNetworkMode(t.networkMode)),
    check("pvi_channel_known", sql`${t.channel} in ('extension', 'telegram', 'mcp')`),
    check("pvi_status_known", sql`${t.status} in ('pending', 'verifying', 'executed', 'cancelled', 'expired', 'failed')`),
  ],
);
