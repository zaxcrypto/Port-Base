import { and, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { db } from "@/db/client";
import { payments } from "@/db/schema";
import {
  cctpChainsForMode,
  circleBlockchainForCctp,
  readChainBalances,
} from "@/lib/cctp";
import { circleWalletProvider, listUserCircleWallets } from "@/lib/circle";
import {
  buildUserGatewayBalanceSources,
  fetchGatewayBalances,
} from "@/lib/gateway";
import { NETWORK_MODES, type NetworkMode } from "@/lib/network-mode";

export const MAX_ACCOUNT_DELETE_BALANCE_USDC = 1;

export interface AccountBalanceItem {
  id: string;
  label: string;
  icon: string;
  usdc: number;
}

export interface AccountDeleteBalanceCheck {
  totalUsdc: number;
  maxAllowedUsdc: number;
  canDelete: boolean;
  hasActiveEscrow: boolean;
  items: AccountBalanceItem[];
}

export class BalanceVerificationUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BalanceVerificationUnavailableError";
  }
}

/**
 * Checks live on-chain USDC balances across all supported Fazer chains, Circle Gateway,
 * and active/pending/held social escrow payments before allowing permanent account deletion.
 * Fails closed whenever any balance RPC or Gateway check is unavailable.
 */
interface ModeBalanceCheck {
  items: AccountBalanceItem[];
  activePayments: Array<{ amountUnits: bigint }>;
}

async function checkAccountBalanceMode(
  database: ReturnType<typeof db>,
  userId: string,
  mode: NetworkMode,
): Promise<ModeBalanceCheck> {
  let chainWallets: Record<string, { id: string; address: `0x${string}` }>;
  try {
    chainWallets = await listUserCircleWallets(userId, undefined, {
      allowLegacySca: true,
      networkMode: mode,
    });
  } catch (err) {
    throw new BalanceVerificationUnavailableError(
      `Failed to list Circle wallets: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const chains = cctpChainsForMode(mode);
  const arcBlockchain = circleBlockchainForCctp("arc", mode);
  const solanaBlockchain = circleBlockchainForCctp("solana", mode);
  const depositor =
    chainWallets[arcBlockchain]?.address ??
    Object.entries(chainWallets).find(([blockchain]) => blockchain !== solanaBlockchain)?.[1]?.address;

  const chainResults = await Promise.all(
    Object.values(chains).map(async (cfg) => {
      const blockchain = circleBlockchainForCctp(cfg.id, mode);
      const addr = cfg.isSolana
        ? chainWallets[blockchain]?.address
        : chainWallets[blockchain]?.address || depositor;
      if (!addr) {
        return { id: `${mode}:${cfg.id}`, label: cfg.name, icon: cfg.icon, usdc: 0 };
      }
      let bal: { usdc: number; gas: number };
      try {
        bal = await readChainBalances(cfg.id, addr, mode);
      } catch (err) {
        throw new BalanceVerificationUnavailableError(
          `Failed to read ${cfg.name} balance: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return {
        id: `${mode}:${cfg.id}`,
        label: cfg.name,
        icon: cfg.icon,
        usdc: Number.isFinite(bal.usdc) ? bal.usdc : 0,
      };
    }),
  );

  const gatewayResult = await (async () => {
    if (!depositor) {
      return { totalAvailableUsdc: 0 };
    }
    try {
      return await fetchGatewayBalances({
        depositor,
        sources: buildUserGatewayBalanceSources(depositor, chainWallets, mode),
        token: "USDC",
        networkMode: mode,
      });
    } catch (err) {
      throw new BalanceVerificationUnavailableError(
        `Failed to check Circle Gateway balance: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  })();

  const activePayments = await database
    .select({ amountUnits: payments.amountUnits })
    .from(payments)
    .where(
      and(
        eq(payments.senderUserId, userId),
        eq(payments.networkMode, mode),
        or(
          inArray(payments.status, ["pending", "held"]),
          and(
            eq(payments.status, "claimed"),
            isNotNull(payments.claimChain),
            ne(payments.claimChain, "arc"),
            isNull(payments.claimBridgeTxHash),
          ),
        ),
      ),
    );

  const items: AccountBalanceItem[] = chainResults
    .filter((item) => item.usdc > 0.000001)
    .sort((a, b) => b.usdc - a.usdc);

  if (gatewayResult.totalAvailableUsdc > 0.000001) {
    items.push({
      id: `${mode}:gateway`,
      label: "Circle Gateway Unified Balance",
      icon: "/brand/usdc-token.svg",
      usdc: gatewayResult.totalAvailableUsdc,
    });
  }

  return { items, activePayments };
}

/**
 * Checks live on-chain USDC balances across both isolated network modes, Circle Gateway,
 * and active/pending/held social escrow payments before allowing permanent account deletion.
 * Account deletion erases both modes at once, so a balance in either one must block it.
 * Fails closed whenever any balance RPC or Gateway check is unavailable.
 */
export async function checkAccountBalanceForDeletion(
  userId: string,
): Promise<AccountDeleteBalanceCheck> {
  const database = db();
  const modeChecks = await Promise.all(
    NETWORK_MODES.map((mode) => checkAccountBalanceMode(database, userId, mode)),
  );

  const items = modeChecks.flatMap((check) => check.items);
  const activePayments = modeChecks.flatMap((check) => check.activePayments);

  const hasActiveEscrow = activePayments.length > 0;
  if (hasActiveEscrow) {
    const escrowUnits = activePayments.reduce((sum, p) => sum + p.amountUnits, 0n);
    const escrowUsdc = Number(escrowUnits) / 1_000_000;
    items.push({
      id: "escrow",
      label: "Unclaimed Payments",
      icon: "/brand/usdc-token.svg",
      usdc: escrowUsdc,
    });
  }

  // Future: add live on-chain Vaults USDC balance here when real Vaults are integrated.

  const totalUsdc = Number(
    items.reduce((sum, item) => sum + item.usdc, 0).toFixed(6),
  );

  return {
    totalUsdc,
    maxAllowedUsdc: MAX_ACCOUNT_DELETE_BALANCE_USDC,
    canDelete: !hasActiveEscrow && totalUsdc <= MAX_ACCOUNT_DELETE_BALANCE_USDC,
    hasActiveEscrow,
    items,
  };
}
