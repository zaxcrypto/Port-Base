import { sql, type SQL } from "drizzle-orm";
import { payments } from "@/db/schema";
import { usdcAddressForMode } from "./chain";
import type { NetworkMode } from "./network-mode";

/**
 * SQL condition: the payment row is USDC on this network mode's USDC contract.
 *
 * The daily limit envelope is USDC-denominated. `payments.amountUnits` is in the raw units of the
 * payment's own token (ETH is 18 decimals), so summing it across assets inflates the envelope;
 * other assets reserve their USDC value in `daily_spend` instead. `payments.token_address` is
 * NOT NULL and stored lowercased, so there is no legacy-null case to treat as USDC.
 * Shared by createPayment and the unified daily spend read so the two cannot drift.
 */
export function isUsdcPaymentSql(mode: NetworkMode): SQL {
  return sql`${payments.tokenAddress} = ${usdcAddressForMode(mode).toLowerCase()}`;
}
