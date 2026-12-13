import type { Address, Hex, LocalAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { payments } from "@/db/schema";
import type { Alert } from "./alerts";
import { EnvironmentConfigError, getEscrowEnvironmentConfig, type Env } from "./env";
import { log } from "./log";
import type { NetworkMode } from "./network-mode";

/**
 * Hot key custody hardening. One parser that never echoes the secret in its error, a claim-signer
 * seam where a KMS/HSM-backed viem account can replace the raw env key, an address pin that fails
 * closed when the derived signer is not the expected one, and opt-in drift alerts for the cron.
 */

/** Trims and validates a 32-byte hex private key; the thrown error never contains the value. */
export function parseHexPrivateKey(raw: string | undefined, name: string): Hex {
  const trimmed = raw?.trim() ?? "";
  const hex = trimmed.startsWith("0x") ? trimmed.slice(2) : trimmed;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error(`${name} is not a valid 32-byte hex private key`);
  return `0x${hex.toLowerCase()}`;
}

/**
 * A custody provider for the claim signer: register a KMS/HSM-backed `toAccount({...})` at boot
 * and no raw claim-signer private key needs to exist in env at all.
 */
export type ClaimSignerProvider = (mode: NetworkMode) => LocalAccount | Promise<LocalAccount>;

let claimSignerProvider: ClaimSignerProvider | null = null;
const claimSignerCache = new Map<NetworkMode, Promise<LocalAccount>>();
let unpinnedWarned = false;

/** Install (or clear, with null) the claim signer custody provider; resets the cached accounts. */
export function registerClaimSignerProvider(provider: ClaimSignerProvider | null): void {
  claimSignerProvider = provider;
  claimSignerCache.clear();
  unpinnedWarned = false;
}

const PIN_VAR: Record<NetworkMode, string> = {
  mainnet: "ESCROW_LIVE_CLAIM_SIGNER_ADDRESS",
  testnet: "ESCROW_TESTNET_CLAIM_SIGNER_ADDRESS",
};

/**
 * The account that signs escrow claims for a mode: the registered custody provider, or the raw
 * env key. When the mode's pin variable is set the derived address must match it - a wrong key or
 * a wrong KMS key id fails closed instead of signing claims nobody can settle.
 */
export function claimSignerAccount(mode: NetworkMode, env: Env = process.env): Promise<LocalAccount> {
  let promise = claimSignerCache.get(mode);
  if (!promise) {
    promise = resolveClaimSigner(mode, env);
    claimSignerCache.set(mode, promise);
    promise.catch(() => claimSignerCache.delete(mode));
  }
  return promise;
}

async function resolveClaimSigner(mode: NetworkMode, env: Env): Promise<LocalAccount> {
  const account = claimSignerProvider
    ? await claimSignerProvider(mode)
    : privateKeyToAccount(parseHexPrivateKey(getEscrowEnvironmentConfig(mode, env).claimSignerPrivateKey, "claim signer private key"));
  const pinVar = PIN_VAR[mode];
  const pinned = env[pinVar]?.trim();
  if (pinned) {
    if (account.address.toLowerCase() !== pinned.toLowerCase()) {
      throw new EnvironmentConfigError(mode, `claim signer does not match the pinned ${pinVar}`);
    }
  } else if (mode === "mainnet" && !claimSignerProvider && !unpinnedWarned) {
    unpinnedWarned = true;
    log.warn("mainnet claim signer address is not pinned; set ESCROW_LIVE_CLAIM_SIGNER_ADDRESS to fail closed on a wrong key");
  }
  return account;
}

function addressFromKey(raw: string | undefined, name: string): Address | null {
  try {
    return raw?.trim() ? privateKeyToAccount(parseHexPrivateKey(raw, name)).address : null;
  } catch {
    return null;
  }
}

/**
 * Static mainnet hot key audit: flags shared keys across trust roots and a wildcard extension
 * allowlist. Findings name variables only - never keys or addresses. Unconfigured keys are skipped.
 */
export function auditHotKeys(env: Env = process.env): { ok: boolean; findings: string[] } {
  const findings: string[] = [];
  const claim = (() => {
    try {
      return getEscrowEnvironmentConfig("mainnet", env).claimSignerPrivateKey;
    } catch {
      return undefined;
    }
  })();
  const claimAddress = claim ? addressFromKey(claim, "ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY") : null;
  const relayerAddress = addressFromKey(env.RELAYER_PRIVATE_KEY, "RELAYER_PRIVATE_KEY");
  const bridgeAddress = addressFromKey(
    env.BRIDGE_RELAYER_MAINNET_PRIVATE_KEY ?? env.BRIDGE_RELAYER_LIVE_PRIVATE_KEY,
    "BRIDGE_RELAYER_MAINNET_PRIVATE_KEY",
  );
  if (claimAddress && relayerAddress && claimAddress === relayerAddress) {
    findings.push("claim signer and RELAYER_PRIVATE_KEY share a key");
  }
  if (claimAddress && bridgeAddress && claimAddress === bridgeAddress) {
    findings.push("claim signer and BRIDGE_RELAYER_MAINNET_PRIVATE_KEY share a key");
  }
  if (relayerAddress && bridgeAddress && relayerAddress === bridgeAddress) {
    findings.push("RELAYER_PRIVATE_KEY and BRIDGE_RELAYER_MAINNET_PRIVATE_KEY share a key");
  }
  const testnetClaimRaw = env.ESCROW_TESTNET_CLAIM_SIGNER_PRIVATE_KEY ?? env.ESCROW_CLAIM_SIGNER_PRIVATE_KEY;
  const testnetClaimAddress = addressFromKey(testnetClaimRaw, "ESCROW_TESTNET_CLAIM_SIGNER_PRIVATE_KEY");
  if (claimAddress && testnetClaimAddress && claimAddress === testnetClaimAddress) {
    findings.push("mainnet and testnet claim signers share a key");
  }
  const extensionWildcard = [env.FAZER_EXTENSION_IDS, env.FAZER_EXTENSION_IDS_DEV, env.ALLOWED_EXTENSION_IDS]
    .some((raw) => raw?.split(",").map((e) => e.trim()).includes("*"));
  if (extensionWildcard) {
    findings.push("an extension ID env contains a wildcard");
  }
  return { ok: findings.length === 0, findings };
}

export interface HotKeyDeps {
  /** Base ETH balance of the relayer EOA, in wei. */
  relayerBalanceWei?: () => Promise<bigint>;
  /** Mainnet payments claim-signed in the last hour. */
  claimsLastHour?: () => Promise<number>;
  env?: Env;
}

let relayerBalanceCache: { at: number; value: bigint } | null = null;
const RELAYER_BALANCE_TTL_MS = 5 * 60 * 1000;

async function defaultRelayerBalanceWei(): Promise<bigint | null> {
  const key = process.env.RELAYER_PRIVATE_KEY;
  const address = addressFromKey(key, "RELAYER_PRIVATE_KEY");
  if (!address) return null;
  const now = Date.now();
  if (relayerBalanceCache && now - relayerBalanceCache.at < RELAYER_BALANCE_TTL_MS) return relayerBalanceCache.value;
  try {
    const { getBaseMainnetClient } = await import("./cdp");
    const value = await getBaseMainnetClient().getBalance({ address });
    relayerBalanceCache = { at: now, value };
    return value;
  } catch (error) {
    log.warn("relayer balance read failed", { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

async function defaultClaimsLastHour(db: Database): Promise<number> {
  const since = new Date(Date.now() - 60 * 60 * 1000);
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(payments)
    .where(and(eq(payments.networkMode, "mainnet"), eq(payments.status, "claimed"), gt(payments.claimRequestedAt, since)));
  return row?.count ?? 0;
}

/**
 * Opt-in mainnet hot key alerts for the payments cron: key separation findings, relayer balance
 * band (keep the hot wallet tight), and claim-signing volume. Every threshold is an env var that
 * is OFF when unset, so default behavior is unchanged. Never includes secrets or addresses.
 */
export async function hotKeyAlerts(db: Database, mode: NetworkMode, deps: HotKeyDeps = {}): Promise<Alert[]> {
  if (mode !== "mainnet") return [];
  const env = deps.env ?? process.env;
  const alerts: Alert[] = [];

  const audit = auditHotKeys(env);
  if (!audit.ok) alerts.push({ key: "hot-key-separation", text: `hot key audit: ${audit.findings.join("; ")}` });

  const minWei = env.RELAYER_MIN_BALANCE_WEI?.trim();
  const maxWei = env.RELAYER_MAX_BALANCE_WEI?.trim();
  if (minWei || maxWei) {
    const balance = await (deps.relayerBalanceWei ?? defaultRelayerBalanceWei)();
    if (balance !== null && balance !== undefined) {
      if (minWei && balance < BigInt(minWei)) {
        alerts.push({ key: "relayer-balance-low", text: "relayer balance is below RELAYER_MIN_BALANCE_WEI; top it up" });
      }
      if (maxWei && balance > BigInt(maxWei)) {
        alerts.push({ key: "relayer-balance-high", text: "relayer balance exceeds RELAYER_MAX_BALANCE_WEI; sweep the excess" });
      }
    }
  }

  const volumeLimit = env.CLAIM_VOLUME_ALERT_PER_HOUR?.trim();
  if (volumeLimit && /^\d+$/.test(volumeLimit)) {
    const count = await (deps.claimsLastHour ?? (() => defaultClaimsLastHour(db)))();
    if (count > Number(volumeLimit)) {
      alerts.push({ key: "claim-volume", text: `${count} mainnet claims signed in the last hour exceeds CLAIM_VOLUME_ALERT_PER_HOUR` });
    }
  }

  return alerts;
}
