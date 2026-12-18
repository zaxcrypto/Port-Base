import { z } from "zod";
import { parseNetworkMode, type NetworkMode } from "./network-mode";

/**
 * Server-only settings, in groups so each feature needs only its own secrets. Parsed on use, so
 * `next build` runs without secrets, and a missing value throws: there are no fallback secrets.
 */

export type Env = Record<string, string | undefined>;

const circleSchema = z.object({
  // Circle developer console: API key, the registered entity secret, and the ARC-TESTNET wallet set.
  CIRCLE_API_KEY: z.string().min(1),
  CIRCLE_ENTITY_SECRET: z.string().min(1),
  CIRCLE_WALLET_SET_ID: z.string().min(1),
});

const escrowSchema = z.object({
  // Escrow deployed by contracts/script/Deploy.s.sol.
  ESCROW_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected a 0x address"),
  // The escrow before ESCROW_ADDRESS, if the contract was redeployed: deposits made to it keep claiming
  // and refunding there (see lib/escrows.ts).
  ESCROW_PREVIOUS_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected a 0x address").optional(),
  // Testnet only. Before mainnet this key moves into a KMS and never sits in env.
  CLAIM_SIGNER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected a 32-byte hex key"),
});

const chainSchema = z.object({
  // Paid Alchemy Arc testnet RPC: failover tier 1 when set, ahead of the free ARC_RPC_URL.
  ARC_PAID_RPC_URL: z.url().optional(),
  // Optional RPC override; defaults to the public Arc testnet RPC from viem, which is rate limited.
  ARC_RPC_URL: z.url().optional(),
  // Paid Alchemy Arc mainnet RPC, reserved for the mainnet chain config when it ships.
  ARC_MAINNET_RPC_URL: z.url().optional(),
});

export type CircleEnv = z.infer<typeof circleSchema>;
export type EscrowEnv = z.infer<typeof escrowSchema>;
export type ChainEnv = z.infer<typeof chainSchema>;

export const circleEnv = (env: Env = process.env): CircleEnv => circleSchema.parse(env);
export const escrowEnv = (env: Env = process.env): EscrowEnv => escrowSchema.parse(env);
export const chainEnv = (env: Env = process.env): ChainEnv => chainSchema.parse(env);

/** Error thrown when server-side secrets/configuration for a specific NetworkMode are missing or invalid. */
export class EnvironmentConfigError extends Error {
  readonly mode: NetworkMode;

  constructor(mode: NetworkMode, message: string) {
    super(message);
    this.name = "EnvironmentConfigError";
    this.mode = mode;
  }
}

export interface CircleEnvironmentConfig {
  mode: NetworkMode;
  apiKey: string;
  entitySecret: string;
  walletSetId: string;
  apiBaseUrl: "https://api.circle.com";
}

function optionalValue(env: Env, key: string): string | undefined {
  return env[key]?.trim() || undefined;
}

function isTestCircleApiKey(value: string | undefined): value is string {
  return typeof value === "string" && value.startsWith("TEST_API_KEY:");
}

function isLiveCircleApiKey(value: string | undefined): value is string {
  return typeof value === "string" && value.startsWith("LIVE_API_KEY:");
}

/**
 * Resolves one isolated Circle environment. Both live and test keys share https://api.circle.com
 * on Circle W3S Developer-Controlled Wallets. Unprefixed legacy variables (CIRCLE_API_KEY,
 * CIRCLE_ENTITY_SECRET, CIRCLE_WALLET_SET_ID) only act as fallbacks for the mode matching
 * CIRCLE_API_KEY's TEST_API_KEY: or LIVE_API_KEY: prefix so secrets can never cross modes.
 */
export function getCircleEnvironmentConfig(input: unknown = "mainnet", env: Env = process.env): CircleEnvironmentConfig {
  const mode = parseNetworkMode(input);
  const isTestnet = mode === "testnet";
  const prefix = isTestnet ? "CIRCLE_TEST" : "CIRCLE_LIVE";
  const explicitKey = optionalValue(env, `${prefix}_API_KEY`);
  if (isTestnet && isLiveCircleApiKey(explicitKey)) {
    throw new EnvironmentConfigError(mode, "Circle testnet configuration rejected LIVE_API_KEY in CIRCLE_TEST_API_KEY");
  }
  if (!isTestnet && isTestCircleApiKey(explicitKey)) {
    throw new EnvironmentConfigError(mode, "Circle mainnet configuration rejected TEST_API_KEY in CIRCLE_LIVE_API_KEY");
  }

  const legacyKey = optionalValue(env, "CIRCLE_API_KEY");
  const useLegacyFallback = !explicitKey && (isTestnet ? isTestCircleApiKey(legacyKey) : isLiveCircleApiKey(legacyKey));
  const apiKey = explicitKey ?? (useLegacyFallback ? legacyKey : undefined);
  const entitySecret =
    optionalValue(env, `${prefix}_ENTITY_SECRET`) ?? (useLegacyFallback ? optionalValue(env, "CIRCLE_ENTITY_SECRET") : undefined);
  const walletSetId =
    optionalValue(env, `${prefix}_WALLET_SET_ID`) ?? (useLegacyFallback ? optionalValue(env, "CIRCLE_WALLET_SET_ID") : undefined);

  const missing = [
    apiKey ? null : `${prefix}_API_KEY`,
    entitySecret ? null : `${prefix}_ENTITY_SECRET`,
    walletSetId ? null : `${prefix}_WALLET_SET_ID`,
  ].filter(Boolean);
  if (missing.length > 0) throw new EnvironmentConfigError(mode, `Circle ${mode} configuration missing ${missing.join(", ")}`);
  return {
    mode,
    apiKey: apiKey!,
    entitySecret: entitySecret!,
    walletSetId: walletSetId!,
    // Circle W3S routes both TEST_API_KEY and LIVE_API_KEY through api.circle.com.
    apiBaseUrl: "https://api.circle.com",
  };
}

export interface EscrowEnvironmentConfig {
  mode: NetworkMode;
  address: string;
  previousAddress?: string;
  claimSignerPrivateKey: string;
  deployBlock: bigint;
  /** The previous escrow's deploy block, so the indexer can still index it from its start. */
  legacyDeployBlock?: bigint;
}

const addressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected a 0x address");
const privateKeySchema = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected a 32-byte hex key");
const blockSchema = z.string().regex(/^\d+$/, "expected a block number");

/**
 * Escrow contracts and claim signing keys are separate trust roots per mode. Unprefixed legacy
 * variables only act as fallback when the legacy CIRCLE_API_KEY does not belong to the opposite mode.
 */
export function getEscrowEnvironmentConfig(input: unknown = "mainnet", env: Env = process.env): EscrowEnvironmentConfig {
  const mode = parseNetworkMode(input);
  const isTestnet = mode === "testnet";
  const prefix = isTestnet ? "ESCROW_TESTNET" : "ESCROW_LIVE";
  const legacyKey = optionalValue(env, "CIRCLE_API_KEY");
  // Mainnet never inherits unprefixed escrow vars unless the legacy key is provably live: with
  // CIRCLE_API_KEY unset (split CIRCLE_LIVE_/CIRCLE_TEST_ setups) a testnet ESCROW_ADDRESS must
  // not leak into live escrow reads.
  const allowLegacy = isTestnet ? !isLiveCircleApiKey(legacyKey) : isLiveCircleApiKey(legacyKey);

  const rawAddress = optionalValue(env, `${prefix}_ADDRESS`) ?? (allowLegacy ? optionalValue(env, "ESCROW_ADDRESS") : undefined);
  if (!rawAddress) throw new EnvironmentConfigError(mode, `Escrow ${mode} configuration missing ${prefix}_ADDRESS`);

  const previousRaw =
    optionalValue(env, `${prefix}_PREVIOUS_ADDRESS`) ?? (allowLegacy ? optionalValue(env, "ESCROW_PREVIOUS_ADDRESS") : undefined);
  const key =
    optionalValue(env, `${prefix}_CLAIM_SIGNER_PRIVATE_KEY`) ??
    (allowLegacy
      ? (isTestnet ? optionalValue(env, "ESCROW_CLAIM_SIGNER_PRIVATE_KEY") : undefined) ?? optionalValue(env, "CLAIM_SIGNER_PRIVATE_KEY")
      : undefined);
  const deployBlockRaw =
    optionalValue(env, `${prefix}_DEPLOY_BLOCK`) ?? (allowLegacy ? optionalValue(env, "ESCROW_DEPLOY_BLOCK") : undefined);
  if (!key) throw new EnvironmentConfigError(mode, `Escrow ${mode} configuration missing ${prefix}_CLAIM_SIGNER_PRIVATE_KEY`);
  if (!deployBlockRaw) throw new EnvironmentConfigError(mode, `Escrow ${mode} configuration missing ${prefix}_DEPLOY_BLOCK`);

  // FazerMultiEscrow upgrade: when the V2 escrow for this mode (ESCROW_V2_LIVE_* on mainnet,
  // ESCROW_V2_TESTNET_* on testnet) is set, new deposits go to it and the previous escrow stays
  // claimable and refundable - deposits already made to it stay claimable and refundable there.
  const v2Prefix = isTestnet ? "ESCROW_V2_TESTNET" : "ESCROW_V2_LIVE";
  const v2Address = optionalValue(env, `${v2Prefix}_ADDRESS`);
  const v2DeployBlock = optionalValue(env, `${v2Prefix}_DEPLOY_BLOCK`);
  if (v2Address && v2DeployBlock) {
    return {
      mode,
      address: addressSchema.parse(v2Address),
      previousAddress: previousRaw ? addressSchema.parse(previousRaw) : addressSchema.parse(rawAddress),
      claimSignerPrivateKey: privateKeySchema.parse(key),
      deployBlock: BigInt(blockSchema.parse(v2DeployBlock)),
      legacyDeployBlock: BigInt(blockSchema.parse(deployBlockRaw)),
    };
  }

  return {
    mode,
    address: addressSchema.parse(rawAddress),
    previousAddress: previousRaw ? addressSchema.parse(previousRaw) : undefined,
    claimSignerPrivateKey: privateKeySchema.parse(key),
    deployBlock: BigInt(blockSchema.parse(deployBlockRaw)),
  };
}

export function isCircleEnvironmentConfigured(input: unknown = "mainnet", env: Env = process.env): boolean {
  try {
    getCircleEnvironmentConfig(input, env);
    return true;
  } catch (error) {
    if (error instanceof EnvironmentConfigError) return false;
    throw error;
  }
}

/**
 * The wallet rail for a mode: mainnet runs on Base CDP Smart Accounts (no Circle keys needed),
 * testnet stays on Circle Developer-Controlled Wallets.
 */
export function isCdpEnvironmentConfigured(env: Env = process.env): boolean {
  return Boolean(optionalValue(env, "CDP_API_KEY_ID") && optionalValue(env, "CDP_API_KEY_SECRET") && optionalValue(env, "CDP_WALLET_SECRET"));
}

export function isWalletEnvironmentConfigured(input: unknown = "mainnet", env: Env = process.env): boolean {
  if (parseNetworkMode(input) === "mainnet") return isCdpEnvironmentConfigured(env);
  return isCircleEnvironmentConfigured("testnet", env);
}

export function isEscrowEnvironmentConfigured(input: unknown = "mainnet", env: Env = process.env): boolean {
  try {
    getEscrowEnvironmentConfig(input, env);
    return true;
  } catch (error) {
    if (error instanceof EnvironmentConfigError) return false;
    throw error;
  }
}

/** Relayer wallets are Circle objects and therefore cannot be shared across isolated environments. */
export function relayerWalletIdForMode(input: unknown = "mainnet", env: Env = process.env): string {
  const mode = parseNetworkMode(input);
  const isTestnet = mode === "testnet";
  const prefix = isTestnet ? "RELAYER_TESTNET_WALLET_ID" : "RELAYER_LIVE_WALLET_ID";
  const legacyKey = optionalValue(env, "CIRCLE_API_KEY");
  const allowLegacy = isTestnet ? !isLiveCircleApiKey(legacyKey) : isLiveCircleApiKey(legacyKey);
  const id = optionalValue(env, prefix) ?? (allowLegacy ? optionalValue(env, "RELAYER_WALLET_ID") : undefined);
  if (!id) throw new EnvironmentConfigError(mode, `Circle ${mode} configuration missing ${prefix}`);
  return id;
}

// Claim-link tokens are derived from this (openssl rand -base64 32). Rotating it invalidates shared links.
const claimLinkSchema = z.string().min(32, "CLAIM_LINK_SECRET must be at least 32 characters");
export const claimLinkSecret = (env: Env = process.env): string => claimLinkSchema.parse(env.CLAIM_LINK_SECRET ?? "");

// The Circle wallet (ID) the relayer submits claims and refunds from; an ARC-TESTNET SCA owned by Fazer.
export const relayerWalletId = (env: Env = process.env): string => z.string().min(1, "RELAYER_WALLET_ID must be set").parse(env.RELAYER_WALLET_ID ?? "");

// The block DotsPayEscrow was deployed in (printed by the deploy script): where a fresh escrow index starts.
export const escrowDeployBlock = (env: Env = process.env): bigint =>
  BigInt(z.string().regex(/^\d+$/, "ESCROW_DEPLOY_BLOCK must be a block number").parse(env.ESCROW_DEPLOY_BLOCK ?? ""));

// Claim abuse checks (#28): minimum account age in days (0 turns it off) and claims per account per day. The age
// applies to Farcaster accounts too (#84), dated by the first name they got; the variable keeps its X-only name.
const claimPolicySchema = z.object({
  CLAIM_MIN_X_ACCOUNT_AGE_DAYS: z.coerce.number().int().min(0).default(7),
  CLAIM_MAX_PER_DAY: z.coerce.number().int().min(1).default(10),
});
export const claimPolicy = (env: Env = process.env) => {
  const parsed = claimPolicySchema.parse(env);
  return { minAccountAgeDays: parsed.CLAIM_MIN_X_ACCOUNT_AGE_DAYS, maxClaimsPerDay: parsed.CLAIM_MAX_PER_DAY };
};

// Cloudflare Calls TURN credentials for WebRTC chat calls (https://dash.cloudflare.com → Calls → TURN keys).
// Fails closed: without both values the ICE route answers 503 instead of serving a STUN-only config.
const cloudflareTurnSchema = z.object({
  CLOUDFLARE_TURN_KEY_ID: z.string().min(1),
  CLOUDFLARE_TURN_API_TOKEN: z.string().min(1),
});
export type CloudflareTurnEnv = z.infer<typeof cloudflareTurnSchema>;
export const cloudflareTurnEnv = (env: Env = process.env): CloudflareTurnEnv => cloudflareTurnSchema.parse(env);

// VAPID credentials for Web Push. The public key is exposed to browsers; the private key never is.
const pushSchema = z.object({
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().min(20),
  VAPID_PRIVATE_KEY: z.string().min(20),
  VAPID_SUBJECT: z.string().min(1).refine(
    (value) => value.startsWith("mailto:") || /^https?:\/\//.test(value),
    "VAPID_SUBJECT must be a mailto: or https: contact",
  ),
});
export type PushEnv = z.infer<typeof pushSchema>;
export const pushEnv = (env: Env = process.env): PushEnv => pushSchema.parse(env);
