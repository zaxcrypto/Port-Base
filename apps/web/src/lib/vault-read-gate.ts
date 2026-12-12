import { isLandingDemoPath } from "@/features/landing-demo/paths";

/** How long background vault reads stay quiet after the API refused them (not signed in, locked, limited). */
export const VAULT_READ_BLOCK_MS = 60_000;

/** Statuses that mean "retrying now cannot help": signed out, forbidden, App Lock engaged, rate limited. */
export function isVaultReadRefusal(status: number): boolean {
  return status === 401 || status === 403 || status === 423 || status === 429;
}

export interface VaultReadGate {
  /** Records the outcome of a background read; a refusal silences further background reads for a while. */
  note(status: number): void;
  blocked(): boolean;
  /** A new auth context (account switch, unlock, mode switch) lifts the block immediately. */
  reset(): void;
}

export function createVaultReadGate(now: () => number = Date.now): VaultReadGate {
  let blockedUntil = 0;
  return {
    note(status) {
      if (isVaultReadRefusal(status)) blockedUntil = now() + VAULT_READ_BLOCK_MS;
    },
    blocked: () => blockedUntil > now(),
    reset() {
      blockedUntil = 0;
    },
  };
}

/**
 * Whether the provider may fire its automatic live vault reads: only on Base mainnet, only for a signed-in
 * account, only while the user is on a `/vaults` route (off-route consumers call `requestVaultData`
 * on demand), and never on the landing demos (`/demo/*`), which are documented to make no API calls.
 */
export function canAutoReadVaults(input: {
  isMainnet: boolean;
  userId: string | null;
  pathname: string | null;
  appLockBlocked: boolean;
  onVaultsRoute: boolean;
}): boolean {
  if (input.appLockBlocked) return false;
  if (!input.isMainnet || !input.userId || !input.onVaultsRoute) return false;
  if (input.pathname && isLandingDemoPath(input.pathname)) return false;
  return true;
}
