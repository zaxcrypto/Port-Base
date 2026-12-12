import { erc20Abi, zeroAddress, type Address } from "viem";
import { authEnv } from "./auth";
import { getBaseMainnetClient } from "./cdp";
import { claimLinkSecret, getEscrowEnvironmentConfig } from "./env";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import type { PaymentDeps } from "./payments";
import { lookupAccount } from "./platform-services";
import { usdcReader } from "./services";
import { stepUpRp } from "./step-up";
import { assertUsdcDecimals, readUsdcUnits } from "./wallets";

const decimalsChecked = new Set<NetworkMode>();

/** The real dependencies for createPayment, bound to exactly one network mode. */
export function sendDeps(inputMode: NetworkMode): PaymentDeps {
  const mode = parseNetworkMode(inputMode);
  const site = authEnv().BETTER_AUTH_URL;
  const escrow = getEscrowEnvironmentConfig(mode);
  return {
    escrow: escrow.address as Address,
    lookup: lookupAccount,
    async balanceOf(address: Address) {
      const reader = usdcReader(mode);
      if (!decimalsChecked.has(mode)) {
        await assertUsdcDecimals(reader, mode);
        decimalsChecked.add(mode);
      }
      return readUsdcUnits(reader, address, mode);
    },
    // Multi-asset sends are Base mainnet only, so the shared Base client covers both ETH and ERC-20s.
    async balanceOfAsset(address: Address, token: Address) {
      const client = getBaseMainnetClient();
      if (token.toLowerCase() === zeroAddress) return client.getBalance({ address });
      return client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [address] });
    },
    site,
    claimSecret: claimLinkSecret(),
    rp: stepUpRp(site),
  };
}

/** The sender's view of payments needs only the site and the claim-link secret. */
export function paymentView(viewerId: string) {
  return { viewerId, site: authEnv().BETTER_AUTH_URL, claimSecret: claimLinkSecret() };
}
