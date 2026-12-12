import { type Hex } from "viem";
import { irisMintTxHash } from "@/lib/bridge-reconcile";
import type { IrisV2Message } from "@/lib/cctp";

/**
 * Read-only progress tick for the bridge SSE stream. It NEVER mints and NEVER writes a status
 * other than minted: relayer mints belong to the sweeper (reservations/backoff), failures are
 * never marked from a poll loop, and the only write is the idempotent minted upgrade once a
 * destination hash exists on Iris (or already on the row).
 */
export type BridgeStreamTickResult =
  | { type: "minted"; mintTxHash: string }
  | { type: "attesting" }
  | { type: "forwarding" }
  | { type: "minting" }
  | { type: "ready_to_claim"; message: string; attestation: string }
  | { type: "pending" }
  | { type: "unauthorized" };

export interface BridgeStreamTickDeps {
  /** The caller's bridge_transfers row (scoped by user_id upstream) or null. */
  loadRow: () => Promise<{ status: string; mintTxHash: string | null; forwarded?: boolean; isManualClaim?: boolean } | null>;
  fetchMessage: () => Promise<IrisV2Message | null>;
  /** Idempotent minted upgrade (reconcile/markBridgeMintedByUser). */
  markMinted: (mintTxHash: string) => Promise<void>;
  /** Kick the sweeper so an attested auto mint doesn't wait for cron (after()). */
  kickSweep: () => void;
  /** The burn's ownership was proven by the DB row or the message recipient check upstream. */
  authorized?: boolean;
}

export async function bridgeStreamTick(
  input: { autoMint: boolean },
  deps: BridgeStreamTickDeps,
): Promise<BridgeStreamTickResult> {
  const row = await deps.loadRow();
  if (row?.status === "minted") {
    return { type: "minted", mintTxHash: row.mintTxHash ?? "" };
  }

  const msg = await deps.fetchMessage();

  // A destination hash on Iris means the funds arrived regardless of row status or forwardState
  // spellings (PENDING / CONFIRMED / COMPLETE / FAILED).
  const mintHash = irisMintTxHash(msg);
  if (mintHash) {
    await deps.markMinted(mintHash);
    return { type: "minted", mintTxHash: mintHash };
  }

  if (deps.authorized === false) {
    return { type: "unauthorized" };
  }

  if (!msg || msg.status !== "complete" || !msg.attestation || !msg.message) {
    return { type: "attesting" };
  }

  const forwarded = Boolean(row?.forwarded);
  if (forwarded) {
    // Circle completes the mint; the user waits, the sweeper reconciles/falls back if it stalls.
    return { type: "forwarding" };
  }

  const auto = input.autoMint && row?.isManualClaim !== true;
  if (auto) {
    deps.kickSweep();
    return { type: "minting" };
  }

  return { type: "ready_to_claim", message: msg.message, attestation: msg.attestation };
}

/** Coerce any message/attestation to the `Hex` type consumers expect. */
export function asHex(value: string): Hex {
  return value as Hex;
}
