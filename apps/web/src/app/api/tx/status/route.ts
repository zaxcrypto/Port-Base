import { connection } from "next/server";
import { TransactionReceiptNotFoundError } from "viem";
import { getBaseMainnetClient } from "@/lib/cdp";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

/**
 * GET /api/tx/status?txHash=0x...: receipt status for a Base Mainnet transaction, backing the
 * in-flight recovery poller so a reloaded sheet can tell a confirmed swap from a dropped one.
 */
export async function GET(request: Request) {
  return guarded("tx/status", async () => {
    await connection();
    // Every read is a Base RPC call: signed-in callers only, rate limited, never an open proxy.
    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`tx-status:${user.id}`, 120);
    if (limited) return limited;
    const txHash = new URL(request.url).searchParams.get("txHash") ?? "";
    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return apiError(400, "BAD_REQUEST", "txHash must be a 32-byte hex transaction hash");
    const explorerUrl = `https://basescan.org/tx/${txHash}`;
    try {
      const receipt = await getBaseMainnetClient().getTransactionReceipt({ hash: txHash as `0x${string}` });
      return Response.json({ status: receipt.status === "success" ? "confirmed" : "failed", explorerUrl });
    } catch (error) {
      if (error instanceof TransactionReceiptNotFoundError) {
        return Response.json({ status: "pending", explorerUrl });
      }
      throw error;
    }
  });
}
