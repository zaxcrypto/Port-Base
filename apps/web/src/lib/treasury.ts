import { isAddress, zeroAddress, type Address } from "viem";
import { EnvironmentConfigError } from "./env";

/**
 * The one resolver for the Base Mainnet fee treasury. Canonical env is `TREASURY_ADDRESS`;
 * `FAZER_GAS_TREASURY` and `FAZER_TREASURY_EVM_ADDRESS` stay accepted so existing deployments
 * keep working. Fails closed: missing, invalid, zero, or two aliases that disagree all throw
 * a secret-free EnvironmentConfigError so callers reject the action instead of skipping fees.
 */
export function mainnetTreasuryAddress(env: Record<string, string | undefined> = process.env): Address {
  const candidates = [
    env.TREASURY_ADDRESS?.trim(),
    env.FAZER_GAS_TREASURY?.trim(),
    env.FAZER_TREASURY_EVM_ADDRESS?.trim(),
  ].filter((v): v is string => Boolean(v));
  const valid = candidates.filter((v) => isAddress(v) && v.toLowerCase() !== zeroAddress);
  const distinct = new Set(valid.map((v) => v.toLowerCase()));
  if (distinct.size > 1) {
    throw new EnvironmentConfigError(
      "mainnet",
      "Mainnet treasury is misconfigured: TREASURY_ADDRESS, FAZER_GAS_TREASURY and FAZER_TREASURY_EVM_ADDRESS disagree",
    );
  }
  const address = valid[0];
  if (!address) {
    throw new EnvironmentConfigError("mainnet", "Mainnet fees are not configured (TREASURY_ADDRESS)");
  }
  return address as Address;
}
