import { parseNetworkMode } from "./network-mode";

/**
 * Base Mainnet direct sends (`/api/send/crypto`, `/api/send/fazer`) execute through the sender's
 * CDP smart account with paymaster-sponsored gas (`sendCdpSponsoredCalls`). They never touch the
 * bridge relayer wallet or a gasless router contract, so neither may gate them.
 */
export const CDP_SPONSORED_RESERVATION = "cdp-sponsored";

export function isCdpSponsoredSend(networkMode: unknown, chain: string): boolean {
  return parseNetworkMode(networkMode) === "mainnet" && chain === "base";
}

const CDP_SEND_KINDS = new Set(["crypto_send", "fazer_send"]);

export function isCdpSponsoredReservation(networkMode: unknown, chain: string, kind: string): boolean {
  return CDP_SEND_KINDS.has(kind) && isCdpSponsoredSend(networkMode, chain);
}
