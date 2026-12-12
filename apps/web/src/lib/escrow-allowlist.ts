import type { Address } from "viem";

import { getBaseMainnetClient } from "@/lib/cdp";

// The multi-asset escrow reverts deposits and direct pays with TokenNotAllowed for any token its
// owner has not enabled, so a send that skipped this check would die on-chain as a doomed deposit.
// We read the live mapping before creating the payment and fail closed instead.
const IS_TOKEN_ALLOWED_ABI = [
  {
    type: "function",
    name: "isTokenAllowed",
    stateMutability: "view",
    inputs: [{ name: "token", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 500;
const cache = new Map<string, { allowed: boolean; expiresAt: number }>();

/** Whether the escrow contract allows `token` for deposits/pays. Throws when the chain can't be read. */
export async function escrowTokenAllowed(escrow: Address, token: Address): Promise<boolean> {
  const key = `${escrow.toLowerCase()}:${token.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.allowed;
  const allowed = (await getBaseMainnetClient().readContract({
    address: escrow,
    abi: IS_TOKEN_ALLOWED_ABI,
    functionName: "isTokenAllowed",
    args: [token],
  })) as boolean;
  if (cache.size >= CACHE_MAX) {
    // Bounded: drop the oldest entry before inserting a new key.
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { allowed, expiresAt: Date.now() + CACHE_TTL_MS });
  return allowed;
}

/** Test hook: clears the allowlist read cache. */
export function resetEscrowTokenCache(): void {
  cache.clear();
}
