import { and, eq } from "drizzle-orm";
import { erc20Abi, type Address } from "viem";
import type { Database } from "@/db/client";
import { wallets } from "@/db/schema";
import { getBaseMainnetClient } from "@/lib/cdp";
import { formatUsdc, parseUsdc } from "@/lib/chain";
import { notifySafe } from "@/lib/notifications";
import { BASE_USDC_ADDRESS } from "@/lib/swap";

/**
 * Incoming Base Mainnet USDC deposit detection, driven by the balance the wallet route just read.
 * Pure database delta check, zero RPC calls: when the live balance exceeds the last synced value,
 * the difference arrived from outside Fazer (sends out of this wallet go through paths that
 * already notify), so the bell gets a deduplicated "Deposit Received" notification. Exact
 * real-time txHash indexing is the Coinbase CDP webhook's job (POST /api/webhooks/cdp) - scanning
 * eth_getLogs on every page load is what melted the RPC budget at scale. The sync marker always
 * advances to the live balance, so each deposit notifies exactly once.
 */
export async function syncIncomingBaseDeposit(
  database: Database,
  { userId, walletAddress, liveUsdc }: { userId: string; walletAddress: string; liveUsdc: string },
): Promise<void> {
  void walletAddress;
  const [row] = await database
    .select({ lastSyncedUsdc: wallets.lastSyncedUsdc })
    .from(wallets)
    .where(and(eq(wallets.userId, userId), eq(wallets.networkMode, "mainnet")))
    .limit(1);
  const lastSyncedUsdc = row?.lastSyncedUsdc ?? null;

  let liveUnits: bigint;
  let prevUnits: bigint;
  try {
    liveUnits = parseUsdc(liveUsdc);
    prevUnits = lastSyncedUsdc ? parseUsdc(lastSyncedUsdc) : 0n;
  } catch {
    return;
  }

  if (liveUnits > prevUnits) {
    const delta = formatUsdc(liveUnits - prevUnits);
    await notifySafe(database, {
      userId,
      networkMode: "mainnet",
      type: "payment",
      title: "Deposit Received",
      body: `+${delta} USDC received on Base`,
      dedupeKey: `base-deposit:${userId}:${liveUsdc}`,
      metadata: {
        category: "payment",
        actionUrl: "/activity",
        actionLabel: "View Activity",
        amountUsdc: delta,
        assetSymbol: "USDC",
        chain: "Base",
        status: "Completed",
      },
    });
  }

  if (liveUsdc !== lastSyncedUsdc) {
    await database
      .update(wallets)
      .set({ lastSyncedUsdc: liveUsdc })
      .where(and(eq(wallets.userId, userId), eq(wallets.networkMode, "mainnet")));
  }
}

/**
 * Advances `wallets.lastSyncedUsdc` silently after an internal Base Mainnet USDC movement
 * (vault borrow/withdraw/deposit/repay, swap to/from USDC) so the next `/api/wallet` balance
 * poll never misreports the internal delta as an external "Deposit Received" notification.
 * Never throws; DB/RPC errors are swallowed so a confirmed on-chain action never fails here.
 */
export async function syncBaseUsdcWatermarkSilent(
  database: Database,
  {
    userId,
    walletAddress,
    expectedDeltaUnits = 0n,
    readLiveUsdcBalance,
  }: {
    userId: string;
    walletAddress: string;
    expectedDeltaUnits?: bigint;
    /** Optional override for deterministic unit testing; defaults to on-chain Base Mainnet USDC balanceOf. */
    readLiveUsdcBalance?: (address: Address) => Promise<bigint>;
  },
): Promise<void> {
  try {
    const [row] = await database
      .select({ lastSyncedUsdc: wallets.lastSyncedUsdc })
      .from(wallets)
      .where(and(eq(wallets.userId, userId), eq(wallets.networkMode, "mainnet")))
      .limit(1);
    const lastSyncedUsdc = row?.lastSyncedUsdc ?? null;

    let prevUnits = 0n;
    if (lastSyncedUsdc) {
      try {
        prevUnits = parseUsdc(lastSyncedUsdc);
      } catch {
        prevUnits = 0n;
      }
    }

    let onChainUnits: bigint | null = null;
    try {
      onChainUnits = readLiveUsdcBalance
        ? await readLiveUsdcBalance(walletAddress as Address)
        : await getBaseMainnetClient().readContract({
            address: BASE_USDC_ADDRESS as Address,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [walletAddress as Address],
          });
    } catch {
      onChainUnits = null;
    }

    let nextUnits: bigint;
    if (onChainUnits !== null) {
      // If the RPC node lagged by one block right after an internal USDC inflow, it returns
      // the exact pre-tx balance; advance by expectedDeltaUnits so the next poll stays silent.
      if (expectedDeltaUnits > 0n && onChainUnits === prevUnits) {
        nextUnits = prevUnits + expectedDeltaUnits;
      } else {
        nextUnits = onChainUnits;
      }
    } else if (expectedDeltaUnits > 0n) {
      nextUnits = prevUnits + expectedDeltaUnits;
    } else if (expectedDeltaUnits < 0n) {
      const outflow = -expectedDeltaUnits;
      nextUnits = prevUnits > outflow ? prevUnits - outflow : 0n;
    } else {
      return;
    }

    const nextUsdc = formatUsdc(nextUnits);
    if (nextUsdc !== lastSyncedUsdc) {
      await database
        .update(wallets)
        .set({ lastSyncedUsdc: nextUsdc })
        .where(and(eq(wallets.userId, userId), eq(wallets.networkMode, "mainnet")));
    }
  } catch {
    // Best-effort watermark sync must never fail a confirmed on-chain action.
  }
}
