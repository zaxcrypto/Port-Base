import { connection } from "next/server";
import { z } from "zod";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import {
  getBridgePolicySnapshot,
  getBridgeRelayerBalancesSnapshot,
  listAdminBridgeOps,
  updateBridgeChainRule,
  updateBridgeSettings,
} from "@/lib/bridge-policy";
import { cctpChainListForMode, cctpChainsForMode, type CctpChainId } from "@/lib/cctp";
import { badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { limitRequest } from "@/lib/rate-limit";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const patchSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("settings"),
    bridgeEnabled: z.boolean().optional(),
    autoMintEnabled: z.boolean().optional(),
    minAutoMintUsdc: z.number().min(0).max(10_000).optional(),
    maxDailyUserAutoMints: z.number().int().min(1).max(1000).optional(),
    sponsorSolanaAtaRent: z.boolean().optional(),
    gasBufferPct: z.number().int().min(0).max(200).optional(),
    treasuryEvmAddress: z.string().trim().nullable().optional(),
    treasurySolanaAddress: z.string().trim().nullable().optional(),
  }),
  z.object({
    type: z.literal("chain"),
    chainId: z.enum(chainIds),
    enabled: z.boolean().optional(),
    autoMintEnabled: z.boolean().optional(),
    maxSingleMintUsd: z.number().min(0.01).max(100).optional(),
    dailyCapUsd: z.number().min(0).max(100_000).optional(),
    minRelayerReserveUsd: z.number().min(0).max(100_000).optional(),
    platformFeeBps: z.number().int().min(0).max(500).optional(),
    recoverGasFee: z.boolean().optional(),
  }),
]);

async function handleGet(request: Request) {
  await connection();
  const mode = networkModeFromRequest(request);
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const limited = await limitRequest(`admin-bridge-read:${admin.id}`, 60);
  if (limited) return limited;

  const [snapshot, relayerBalances, ops] = await Promise.all([
    getBridgePolicySnapshot(undefined, mode),
    getBridgeRelayerBalancesSnapshot(mode),
    listAdminBridgeOps(mode),
  ]);

  return Response.json({
    dayUtc: snapshot.dayUtc,
    settings: {
      bridgeEnabled: snapshot.settings.bridgeEnabled,
      autoMintEnabled: snapshot.settings.autoMintEnabled,
      minAutoMintUsdc: Number(snapshot.settings.minAutoMintUsdcUnits) / 1_000_000,
      maxDailyUserAutoMints: snapshot.settings.maxDailyUserAutoMints,
      sponsorSolanaAtaRent: snapshot.settings.sponsorSolanaAtaRent,
      gasBufferPct: snapshot.settings.gasBufferPct,
      treasuryEvmAddress: snapshot.settings.treasuryEvmAddress,
      treasurySolanaAddress: snapshot.settings.treasurySolanaAddress,
    },
    chains: cctpChainListForMode(mode).map((chain) => ({
      id: chain.id,
      name: chain.name,
      shortName: chain.shortName,
      icon: chain.icon,
      rule: snapshot.chainRules[chain.id],
      spend: snapshot.todaySpend[chain.id],
      relayer: relayerBalances[chain.id],
    })),
    transfers: ops.transfers.map((t) => ({
      id: t.id,
      userId: t.userId,
      burnTxHash: t.burnTxHash,
      sourceChain: t.sourceChain,
      destChain: t.destChain,
      amountUsdc: (Number(t.amountUnits) / 1_000_000).toFixed(2),
      recipient: t.recipient,
      isManualClaim: t.isManualClaim,
      status: t.status,
      mintTxHash: t.mintTxHash,
      sponsoredGasUsd: (t.sponsoredGasCents / 100).toFixed(2),
      feeUsdc: (Number(t.feeUnits) / 1_000_000).toFixed(4),
      errorMessage: t.errorMessage,
      createdAt: t.createdAt.toISOString(),
    })),
    audits: ops.audits.map((a) => ({
      id: a.id,
      adminEmail: a.adminEmail,
      action: a.action,
      details: a.details,
      createdAt: a.createdAt.toISOString(),
    })),
  });
}

async function handlePatch(request: Request) {
  const mode = networkModeFromRequest(request);
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const limited = await limitRequest(`admin-bridge-write:${admin.id}`, 20);
  if (limited) return limited;

  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);

  const data = parsed.data;
  if (data.type === "settings") {
    const patch = {
      ...(data.bridgeEnabled !== undefined ? { bridgeEnabled: data.bridgeEnabled } : {}),
      ...(data.autoMintEnabled !== undefined ? { autoMintEnabled: data.autoMintEnabled } : {}),
      ...(data.minAutoMintUsdc !== undefined
        ? { minAutoMintUsdcUnits: BigInt(Math.round(data.minAutoMintUsdc * 1_000_000)) }
        : {}),
      ...(data.maxDailyUserAutoMints !== undefined
        ? { maxDailyUserAutoMints: data.maxDailyUserAutoMints }
        : {}),
      ...(data.sponsorSolanaAtaRent !== undefined
        ? { sponsorSolanaAtaRent: data.sponsorSolanaAtaRent }
        : {}),
      ...(data.gasBufferPct !== undefined ? { gasBufferPct: data.gasBufferPct } : {}),
      ...(data.treasuryEvmAddress !== undefined
        ? { treasuryEvmAddress: data.treasuryEvmAddress || null }
        : {}),
      ...(data.treasurySolanaAddress !== undefined
        ? { treasurySolanaAddress: data.treasurySolanaAddress || null }
        : {}),
    };
    await updateBridgeSettings(patch, mode);
    await logAdminAction(admin, "bridge.settings.update", {
      ...data,
      networkMode: mode,
    });
    return Response.json({ ok: true });
  }

  const patch = {
    ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
    ...(data.autoMintEnabled !== undefined ? { autoMintEnabled: data.autoMintEnabled } : {}),
    ...(data.maxSingleMintUsd !== undefined
      ? { maxSingleMintCents: Math.round(data.maxSingleMintUsd * 100) }
      : {}),
    ...(data.dailyCapUsd !== undefined ? { dailyCapCents: Math.round(data.dailyCapUsd * 100) } : {}),
    ...(data.minRelayerReserveUsd !== undefined
      ? { minRelayerReserveCents: Math.round(data.minRelayerReserveUsd * 100) }
      : {}),
    ...(data.platformFeeBps !== undefined ? { platformFeeBps: data.platformFeeBps } : {}),
    ...(data.recoverGasFee !== undefined ? { recoverGasFee: data.recoverGasFee } : {}),
  };
  await updateBridgeChainRule(data.chainId, patch, mode);
  await logAdminAction(admin, "bridge.chain.update", {
    ...data,
  });
  return Response.json({ ok: true });
}

export async function GET(request: Request) {
  return guarded("admin/bridge", () => handleGet(request));
}

export async function PATCH(request: Request) {
  return guarded("admin/bridge", () => handlePatch(request));
}
