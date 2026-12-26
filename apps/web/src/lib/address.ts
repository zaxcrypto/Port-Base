import { getAddress, isAddress } from "viem";

const ZERO = "0x0000000000000000000000000000000000000000";

export type DestinationCheck = { ok: true; address: `0x${string}` } | { ok: false; error: string };

/**
 * Checks an EVM address (Base / Arc) before money goes to it. Mixed-case addresses must match their
 * EIP-55 checksum, so a mistyped letter is caught; all-lowercase ones carry no checksum to check.
 * If second is provided, both entries must match. The result is the checksummed form.
 */
export function checkDestination(first: string, second?: string): DestinationCheck {
  const a = first.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) return { ok: false, error: "Enter an address that starts with 0x and has 40 more characters." };
  if (!isAddress(a)) return { ok: false, error: "That address has a typo: its capital letters don't match its checksum." };
  if (a.toLowerCase() === ZERO) return { ok: false, error: "That's the zero address. Nobody can spend money sent there." };
  if (second !== undefined) {
    const b = second.trim();
    if (!b) return { ok: false, error: "Enter the address again to confirm it." };
    if (a.toLowerCase() !== b.toLowerCase()) return { ok: false, error: "The two addresses don't match." };
    if (!isAddress(b)) return { ok: false, error: "The second address has a typo: its capital letters don't match its checksum." };
  }
  return { ok: true, address: getAddress(a) };
}

/** "0x5290…9EE7", for showing an address in a sentence. */
export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}
