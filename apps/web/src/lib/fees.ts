import type { CctpChainId } from "./cctp";
import type { NetworkMode } from "./network-mode";

/**
 * The Fazer platform fee on Arc / testnet sends: 0% (0 bps), so the recipient receives the full
 * amount sent. Kept for legacy callers that have no network mode (mocks, demos).
 */
export const FEE_BPS = 0n;

/**
 * THE single knob for Fazer's send fee on mainnet, in basis points: 5 = 0.05%. To raise it to
 * 0.5% change this one number to 50n; every quote, wizard row, payment, verification intent and
 * receipt reads it through `fazerSendFeeBps` / `fazerFee`. It must stay <= MAX_FEE_BPS.
 */
export const FAZER_MAINNET_SEND_FEE_BPS = 5n;

/**
 * Mirrors MAX_FEE_BPS in DotsPayEscrow and FazerMultiEscrow: a deposit's fee may be at most
 * floor(total * 100 / 10_000) of the amount deposited (1% of `total`, where `total` already
 * includes the fee), otherwise the contract reverts with FeeTooHigh.
 */
export const MAX_FEE_BPS = 100n;

/**
 * The platform fee in bps for a send-like action (payment link, Fazer-user, crypto send). Mainnet
 * charges FAZER_MAINNET_SEND_FEE_BPS on every non-Arc chain; Arc and testnet are always free.
 */
export function fazerSendFeeBps(mode: NetworkMode, chain?: CctpChainId): bigint {
  if (mode !== "mainnet" || chain === "arc") return 0n;
  return FAZER_MAINNET_SEND_FEE_BPS;
}

/**
 * THE single knob for Fazer's claim fee on unlinked social escrow claims on mainnet, in basis
 * points: 5 = 0.05%. To raise it to 0.1% change this one number to 10n (or set the
 * FAZER_CLAIM_FEE_BPS env var to any integer up to MAX_FEE_BPS). It is deducted from the escrow
 * deposit at claim time: `claim()` sends it to treasury, `refund()` returns it to the sender.
 * Testnet and Arc claims are always free.
 */
export const FAZER_MAINNET_CLAIM_FEE_BPS = 5n;

/**
 * The claim fee in bps for an unlinked social escrow claim. Mainnet charges
 * FAZER_MAINNET_CLAIM_FEE_BPS (or the FAZER_CLAIM_FEE_BPS env override, clamped to MAX_FEE_BPS)
 * on every non-Arc chain; Arc and testnet are always free.
 */
export function fazerClaimFeeBps(
  mode: NetworkMode,
  chain?: CctpChainId,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): bigint {
  if (mode !== "mainnet" || chain === "arc") return 0n;
  const raw = env.FAZER_CLAIM_FEE_BPS?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const parsed = BigInt(raw);
    return parsed > MAX_FEE_BPS ? MAX_FEE_BPS : parsed;
  }
  return FAZER_MAINNET_CLAIM_FEE_BPS;
}

/**
 * Splits a gross escrow amount into the claim fee and the net the recipient receives:
 * floor(gross * bps / 10_000). Zero or negative amounts charge nothing.
 */
export function computeClaimFee(
  grossUnits: bigint,
  mode: NetworkMode,
  chain?: CctpChainId,
  env?: Record<string, string | undefined>,
): { feeBps: bigint; feeUnits: bigint; netUnits: bigint } {
  if (grossUnits <= 0n) return { feeBps: 0n, feeUnits: 0n, netUnits: 0n };
  const feeBps = fazerClaimFeeBps(mode, chain, env);
  const feeUnits = (grossUnits * feeBps) / 10_000n;
  return { feeBps, feeUnits, netUnits: grossUnits - feeUnits };
}

/**
 * Exact platform fee for `amountUnits` in the asset's own base units: floor(amount * bps / 10_000).
 * Floor everywhere, so amounts below 10_000 / bps units (2_000 units = 0.002 USDC at 5 bps) pay 0.
 * `mode` absent means the legacy Arc / testnet rate (0).
 */
export function fazerFee(totalUnits: bigint, mode?: NetworkMode, chain?: CctpChainId): bigint {
  if (totalUnits <= 0n) throw new Error("Payment total must be positive");
  const bps = mode === undefined ? FEE_BPS : fazerSendFeeBps(mode, chain);
  return (totalUnits * bps) / 10_000n;
}

/** True when `feeUnits` fits the contract cap for a deposit of `totalUnits` (fee included). */
export function feeWithinContractCap(totalUnits: bigint, feeUnits: bigint): boolean {
  return feeUnits >= 0n && feeUnits < totalUnits && feeUnits * 10_000n <= totalUnits * MAX_FEE_BPS;
}

/**
 * Splits a typed send `amount` into what is deposited, what the recipient gets and the platform
 * fee. The fee is added on top when `balance` covers `amount + fee` (recipient gets exactly the
 * amount), otherwise it is deducted from the amount (full-balance sends). Either way
 * `totalUnits = recipientUnits + feeUnits` exactly, and `feeUnits` is the contract's deposit fee.
 */
export function splitSendAmount(
  amountUnits: bigint,
  balanceUnits: bigint,
  mode: NetworkMode,
  chain?: CctpChainId,
): { totalUnits: bigint; recipientUnits: bigint; feeUnits: bigint; feeMode: "added_on_top" | "deducted_from_amount" } {
  const feeUnits = fazerFee(amountUnits, mode, chain);
  if (balanceUnits >= amountUnits + feeUnits) {
    return { totalUnits: amountUnits + feeUnits, recipientUnits: amountUnits, feeUnits, feeMode: "added_on_top" };
  }
  return { totalUnits: amountUnits, recipientUnits: amountUnits - feeUnits, feeUnits, feeMode: "deducted_from_amount" };
}

/**
 * The claim fee a payment actually carries, from what was stored at deposit time. Legacy rows
 * (`claimFeeUnits` null) predate the column and report 0 so today's env rate is never applied to
 * them; a stored 0 means the cap dropped the fee or it did not apply. bps is derived from the
 * locked units: round(claimFeeUnits * 10000 / (amount - baseFee)).
 */
export function storedClaimFee(p: {
  amountUnits: bigint;
  feeUnits: bigint;
  claimFeeUnits: bigint | null;
}): { claimFeeUnits: bigint; claimFeeBps: number } {
  const cf = p.claimFeeUnits ?? 0n;
  if (cf <= 0n) return { claimFeeUnits: 0n, claimFeeBps: 0 };
  const baseFee = p.feeUnits - cf;
  const denom = p.amountUnits - baseFee;
  if (denom <= 0n) return { claimFeeUnits: cf, claimFeeBps: 0 };
  const claimFeeBps = Number((cf * 10000n + denom / 2n) / denom);
  return { claimFeeUnits: cf, claimFeeBps };
}
