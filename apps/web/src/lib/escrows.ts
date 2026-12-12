import { eq, isNull, or } from "drizzle-orm";
import type { Address } from "viem";
import { payments } from "@/db/schema";

/**
 * Which DotsPayEscrow a deposit lives in. Each escrow payment records the escrow it was deposited to, and
 * its claim and refund go to that same contract, so deploying a new escrow never strands deposits made to
 * the old one. Rows recorded before payments kept their escrow came from `previousEscrow` when one is
 * configured (ESCROW_PREVIOUS_ADDRESS), otherwise from the current escrow.
 */
export interface Escrows {
  /** The escrow new deposits go to (ESCROW_ADDRESS). */
  escrow: Address;
  previousEscrow?: Address;
}

export function escrowOf(row: { escrowAddress: string | null }, e: Escrows): Address {
  return (row.escrowAddress ?? e.previousEscrow ?? e.escrow).toLowerCase() as Address;
}

/** Payments whose deposit lives in the current escrow, as a query condition. */
export function inCurrentEscrow(e: Escrows) {
  const current = e.escrow.toLowerCase();
  const legacyIsCurrent = !e.previousEscrow || e.previousEscrow.toLowerCase() === current;
  return legacyIsCurrent ? or(eq(payments.escrowAddress, current), isNull(payments.escrowAddress)) : eq(payments.escrowAddress, current);
}
