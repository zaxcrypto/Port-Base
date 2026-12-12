import { and, eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { wallets } from "@/db/schema";
import { formatUsdc, parseUsdc } from "@/lib/chain";
import { notifySafe } from "@/lib/notifications";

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
        chain: "base",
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
