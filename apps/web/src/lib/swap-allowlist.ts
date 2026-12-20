import { zeroAddress, type Address } from "viem";

/**
 * Exact lowercase allowlist of aggregator contracts a swap call may target or grant allowance to on
 * Base mainnet. Verified against vendor docs:
 * - LI.FI Diamond: https://docs.li.fi/introduction/smart-contracts
 * - 0x AllowanceHolder (Swap API v2): https://0x.org/docs/introduction/0x-cheat-sheet
 * - Odos SOR routers V2/V3: https://docs.odos.xyz/build/contracts
 * The 0x Settler is intentionally absent: allowance-holder quotes always target the AllowanceHolder.
 */
export const LIFI_DIAMOND_BASE = "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae";
export const ZEROX_ALLOWANCE_HOLDER_BASE = "0x0000000000001ff3684f28c67538d4d072c22734";
export const ODOS_ROUTER_V2_BASE = "0x19ceead7105607cd444f5ad10dd51356436095a1";
export const ODOS_ROUTER_V3_BASE = "0x0d05a7d3448512b78fa8a9e46c4872c88c4a0d05";

const ALLOWED_SWAP_TARGETS = new Set<string>([
  LIFI_DIAMOND_BASE,
  ZEROX_ALLOWANCE_HOLDER_BASE,
  ODOS_ROUTER_V2_BASE,
  ODOS_ROUTER_V3_BASE,
]);

export function isAllowedSwapTarget(address: string | undefined | null): boolean {
  return typeof address === "string" && ALLOWED_SWAP_TARGETS.has(address.toLowerCase());
}

/**
 * Validates a venue before any call is built or sent: the call target and the allowance spender
 * must both be on the allowlist, and `value` may only be nonzero when selling native ETH, bounded
 * by the sell amount.
 */
export function assertSwapVenueAllowed(venue: { to: Address; allowanceSpender: Address; value: bigint }, sellAddress: Address, sellUnits: bigint): void {
  const sellingNative = sellAddress.toLowerCase() === zeroAddress;
  const spenderOk = isAllowedSwapTarget(venue.allowanceSpender) || (sellingNative && venue.allowanceSpender.toLowerCase() === zeroAddress);
  if (!isAllowedSwapTarget(venue.to) || !spenderOk) {
    throw new SwapVenueNotAllowedError();
  }
  const valueOk = venue.value === 0n || (sellingNative && venue.value > 0n && venue.value <= sellUnits);
  if (!valueOk) throw new SwapVenueNotAllowedError();
}

export class SwapVenueNotAllowedError extends Error {
  constructor() {
    super("The swap venue returned a target outside the allowed routers. No swap was executed.");
    this.name = "SwapVenueNotAllowedError";
  }
}
