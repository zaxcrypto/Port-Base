import { reattestCctpV2Attestation } from "./cctp";
import type { NetworkMode } from "./network-mode";

const unavailable = "Circle refresh unavailable. Try again shortly.";

export async function requestBridgeRefresh(nonce: string | null | undefined, mode: NetworkMode, previous?: string | null) {
  const accepted = nonce ? await reattestCctpV2Attestation(nonce, mode).catch(() => false) : false;
  // Retry transient failures sooner than accepted requests. Cap repeated failures at ten minutes.
  const delayMs = accepted || previous === unavailable ? 600000 : 120000;
  return {
    status: "pending" as const,
    accepted,
    delayMs,
    message: accepted ? "Circle attestation is being refreshed. Try again in a few moments." : unavailable,
  };
}
