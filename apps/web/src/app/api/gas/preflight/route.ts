import { connection } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { computeLiveGasPreflight } from "@/lib/gas-preflight";
import { apiError, badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { resolveUserBaseAddress } from "@/lib/base-balances";
import { mockMode } from "@/lib/api/mocks";

const bodySchema = z.object({
  actionType: z.enum(["swap", "send", "vault"]),
  spentToken: z.string().min(1),
  amount: z.string().min(1),
});

/**
 * Deterministic pre-flight gas routing for every money-moving review screen: the client renders
 * the exact fee line and disable state from this answer, and the matching execute route
 * re-validates the same computation server-side before building the user operation.
 */
export async function POST(request: Request) {
  return guarded("gas/preflight", async () => {
    await connection();
    const raw = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    // Mock fixtures answer before auth, same as every other mock route: the mock browser never
    // carries a Better Auth session. Production runtimes never take this branch.
    if (mockMode()) {
      return Response.json({
        route: "PAYMASTER_TOKEN_DEDUCT",
        canExecute: true,
        estimatedGasEth: "0.000012",
        estimatedGasUsd: "0.02",
        gasFeeTokenAmount: "0.02",
        gasFeeTokenUnits: "20000",
        displayFee: "~$0.02 (0.02 USDC)",
        message: null,
        treasuryAddress: null,
      });
    }

    const mode = networkModeFromRequest(request);
    if (mode !== "mainnet") {
      return apiError(400, "BAD_REQUEST", "Gas preflight is only available on mainnet.");
    }

    const user = await requireUser();
    if (user instanceof Response) return user;
    const limited = await limitRequest(`gas-preflight:${user.id}`, 120);
    if (limited) return limited;

    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    let walletAddress: `0x${string}` | null;
    try {
      walletAddress = await resolveUserBaseAddress(user.id, { readOnly: true });
    } catch {
      return apiError(503, "SERVICE_UNAVAILABLE", "Could not verify Base gas right now. Please retry.");
    }
    if (!walletAddress) {
      return Response.json({
        route: "INSUFFICIENT_GAS",
        canExecute: false,
        estimatedGasEth: "0",
        estimatedGasUsd: "0.00",
        gasFeeTokenAmount: null,
        gasFeeTokenUnits: null,
        displayFee: "Unavailable",
        message: "Base wallet is not provisioned yet.",
        treasuryAddress: null,
      });
    }

    const preflight = await computeLiveGasPreflight({
      actionType: parsed.data.actionType,
      spentTokenSymbol: parsed.data.spentToken,
      amount: parsed.data.amount,
      walletAddress,
      userId: user.id,
    }).catch(() => null);
    if (!preflight) return apiError(503, "SERVICE_UNAVAILABLE", "Could not verify Base gas right now. Please retry.");
    return Response.json(preflight);
  });
}
