import { and, eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { chainWallets } from "@/db/schema";
import { log } from "@/lib/log";
import type { NetworkMode } from "@/lib/network-mode";
import { resolveUserChainWallet } from "@/lib/profiles";

export const SOL_PROVISION_COOLDOWN_MS = 5 * 60 * 1000;
export const AUX_WALLET_TIMEOUT_MS = 2_500;
const SOL_PROVISION_COOLDOWN_MAX_ENTRIES = 5_000;
const solProvisionCooldownUntil = new Map<string, number>();

function pruneSolProvisionCooldowns(nowMs: number): void {
  if (solProvisionCooldownUntil.size <= SOL_PROVISION_COOLDOWN_MAX_ENTRIES) return;
  for (const [key, until] of solProvisionCooldownUntil) {
    if (until <= nowMs) solProvisionCooldownUntil.delete(key);
  }
  while (solProvisionCooldownUntil.size > SOL_PROVISION_COOLDOWN_MAX_ENTRIES) {
    const oldest = solProvisionCooldownUntil.keys().next().value;
    if (oldest === undefined) break;
    solProvisionCooldownUntil.delete(oldest);
  }
}

export function resetSolProvisionCooldownForTests(): void {
  solProvisionCooldownUntil.clear();
}

export function raceTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Reads or provisions the optional Solana receive wallet without letting a slow Circle call
 * stall the Arc wallet response. Failures cool down per user and mode so retrying pages cannot
 * turn one provider outage into a provisioning burst.
 */
export async function resolveOptionalSolanaWallet(
  database: Database,
  userId: string,
  mode: NetworkMode,
): Promise<{ address: string | null; status: "ready" | "pending" }> {
  // Mainnet has no Solana rail: CDP Smart Accounts are EVM-only, so skip the Circle call.
  if (mode === "mainnet") return { address: null, status: "pending" };
  const [cached] = await database
    .select({ address: chainWallets.address })
    .from(chainWallets)
    .where(and(eq(chainWallets.userId, userId), eq(chainWallets.networkMode, mode), eq(chainWallets.chain, "solana")))
    .limit(1);
  if (cached?.address) {
    return { address: cached.address, status: "ready" };
  }

  const key = `${mode}:${userId}`;
  const cooldownUntil = solProvisionCooldownUntil.get(key) ?? 0;
  if (Date.now() < cooldownUntil) {
    return { address: null, status: "pending" };
  }

  try {
    const resolved = await raceTimeout(
      resolveUserChainWallet(database, userId, "solana", mode),
      AUX_WALLET_TIMEOUT_MS,
      "SOL wallet provisioning",
    );
    solProvisionCooldownUntil.delete(key);
    return { address: resolved.address, status: "ready" };
  } catch (err) {
    solProvisionCooldownUntil.set(key, Date.now() + SOL_PROVISION_COOLDOWN_MS);
    pruneSolProvisionCooldowns(Date.now());
    log.warn(`${mode === "testnet" ? "SOL-DEVNET" : "SOL"} wallet provisioning failed`, {
      userId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { address: null, status: "pending" };
  }
}
