/**
 * Pure helpers for live Base Mainnet vault withdrawals and MetaMorpho gas sizing.
 *
 * The CDP bundler sizes callGasLimit from a single simulation; MetaMorpho redeem/withdraw
 * iterates the vault's withdraw queue across many underlying markets, so the estimate can
 * land a few thousand gas short when the queue drifts between estimation and inclusion
 * (a real mainnet op failed at 580k actual gas against a 420k callGasLimit). These helpers
 * put a deterministic buffer on every primary vault call and pin the same-token gas-fee
 * transfer to a fixed limit, so the bundler's estimate is never the ceiling.
 */

/** ERC-20 transfers measure ~30-65k on Base; 100k is a safe fixed cap for fee transfers. */
export const ERC20_TRANSFER_OVERRIDE_GAS_LIMIT = 100_000n;
/** Below this a vault call estimate is almost certainly garbage; use this floor. */
export const VAULT_CALL_MIN_GAS_LIMIT = 250_000n;
/** Above this something is wrong; bundler/paymaster will refuse anyway. */
export const VAULT_CALL_MAX_GAS_LIMIT = 3_000_000n;

/**
 * 35% buffer plus 60k flat on the live estimate, clamped to a sane band. MetaMorpho's
 * queue-rebalancing calls drift by tens of thousands of gas between estimation and
 * inclusion; this keeps the submitted limit above the worst observed mainnet overrun.
 */
export function bufferedVaultCallGasLimit(estimatedGas: bigint): bigint {
  if (estimatedGas <= 0n) return VAULT_CALL_MIN_GAS_LIMIT;
  const buffered = (estimatedGas * 135n) / 100n + 60_000n;
  if (buffered < VAULT_CALL_MIN_GAS_LIMIT) return VAULT_CALL_MIN_GAS_LIMIT;
  if (buffered > VAULT_CALL_MAX_GAS_LIMIT) return VAULT_CALL_MAX_GAS_LIMIT;
  return buffered;
}

export type WithdrawalExecution =
  | { kind: "empty" }
  | { kind: "invalid" }
  | { kind: "exceeds_position"; maxWithdrawUnits: bigint }
  | { kind: "redeem"; shares: bigint; expectedAssetsUnits: bigint }
  | { kind: "withdraw"; assetsUnits: bigint; expectedAssetsUnits: bigint };

/**
 * Decides redeem-vs-withdraw for a vault exit. ERC-4626 `withdraw(assets)` computes shares
 * via previewWithdraw (rounds UP) and reverts with ExceededMaxWithdraw when the requested
 * assets cover every share - so a manual amount at or within dust of the position's real
 * maxWithdraw is upgraded to `redeem(shares)`, which burns the shares exactly and cannot
 * round-trip revert.
 */
export function resolveWithdrawalExecution(input: {
  requestedUnits: bigint | null;
  isFull: boolean;
  shares: bigint;
  maxWithdrawUnits: bigint;
  dustToleranceUnits?: bigint;
}): WithdrawalExecution {
  const dust = input.dustToleranceUnits ?? 10n;
  const { requestedUnits, isFull, shares, maxWithdrawUnits } = input;
  if (shares <= 0n) return { kind: "empty" };
  if (isFull || requestedUnits === null) {
    return { kind: "redeem", shares, expectedAssetsUnits: maxWithdrawUnits };
  }
  if (requestedUnits <= 0n) return { kind: "invalid" };
  if (requestedUnits > maxWithdrawUnits + dust) {
    return { kind: "exceeds_position", maxWithdrawUnits };
  }
  if (requestedUnits >= maxWithdrawUnits || maxWithdrawUnits - requestedUnits <= dust) {
    return { kind: "redeem", shares, expectedAssetsUnits: maxWithdrawUnits };
  }
  return { kind: "withdraw", assetsUnits: requestedUnits, expectedAssetsUnits: requestedUnits };
}

/**
 * Same-token gas reimbursements ride inside the vault batch, so the fee can never exceed
 * what the account will actually hold after the primary call (wallet balance plus the
 * assets the withdrawal itself returns). Over-cap returns the capped amount, zero headroom
 * drops the call entirely.
 */
export function capSameTokenGasFeeUnits(requestedFeeUnits: bigint, availableTokenUnits: bigint): bigint {
  if (requestedFeeUnits <= 0n || availableTokenUnits <= 0n) return 0n;
  return requestedFeeUnits > availableTokenUnits ? availableTokenUnits : requestedFeeUnits;
}
