import { after, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import type { Address, Hex } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { bridgeTransfers } from "@/db/schema";
import { formatUsdcUnits } from "@/lib/bridge-history";
import { reconcileBridgeTransfer } from "@/lib/bridge-reconcile";
import { sweepPendingBridgeMints } from "@/lib/bridge-sweeper";
import {
  addressToBytes32,
  cctpChainListForMode,
  cctpChainsForMode,
  explorerTxUrl,
  fetchIrisV2Message,
  type CctpChainId,
} from "@/lib/cctp";
import { circleWalletProvider } from "@/lib/circle";
import { apiError, badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import { limitRequest } from "@/lib/rate-limit";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { ensureWallet } from "@/lib/wallets";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const querySchema = z.object({
  sourceChain: z.enum(chainIds),
  burnTxHash: z.string().trim().min(10),
});

async function handleGet(request: Request) {
  await connection();
  const user = await requireUser();
  if (user instanceof Response) return user;
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;
  const limited = await limitRequest(`bridge-check:${user.id}`, 30);
  if (limited) return limited;
  const mode = networkModeFromRequest(request);
  const chains = cctpChainsForMode(mode);
  const chainList = cctpChainListForMode(mode);

  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    sourceChain: url.searchParams.get("sourceChain") ?? undefined,
    burnTxHash: url.searchParams.get("burnTxHash") ?? undefined,
  });
  if (!parsed.success) return badRequest(parsed.error);

  const { sourceChain, burnTxHash } = parsed.data;
  const sourceCfg = chains[sourceChain];

  const dbRows = await db()
    .select()
    .from(bridgeTransfers)
    .where(and(eq(bridgeTransfers.burnTxHash, burnTxHash), eq(bridgeTransfers.networkMode, mode)))
    .limit(1);

  const existingRow = dbRows[0] ?? null;
  // Strict ownership check: if this burnTxHash is recorded for a different user, never leak
  // DB or Iris attestation details to another account.
  if (existingRow && existingRow.userId !== user.id) {
    return apiError(404, "NOT_FOUND", "Bridge transfer not found");
  }

  const dbRow = existingRow;
  const msg = await fetchIrisV2Message(sourceCfg.domainId, burnTxHash, mode).catch(() => null);

  // For unrecorded external deposits (no DB row yet), only return Iris data if the decoded
  // mintRecipient belongs to this user's Fazer wallet.
  if (!dbRow && msg) {
    const decodedRecipientBytes32 =
      (
        msg.decodedMessage as
          | { decodedMessageBody?: { mintRecipient?: string } }
          | undefined
      )?.decodedMessageBody?.mintRecipient ??
      (msg.message && msg.message.length >= 434 ? (`0x${msg.message.slice(370, 434)}` as Hex) : null);
    const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode: mode }).catch(() => null);
    const expectedBytes32 = wallet ? addressToBytes32(wallet.address as Address) : null;
    if (
      !decodedRecipientBytes32 ||
      !expectedBytes32 ||
      decodedRecipientBytes32.toLowerCase() !== expectedBytes32.toLowerCase()
    ) {
      return apiError(404, "NOT_FOUND", "Bridge transfer not found");
    }
  }

  // Self-heal: a row marked 'failed' by a transient error (or stuck 'burned') may already have a
  // destination mint on Iris, upgrade it before deciding what the UI shows.
  let mintTxHash = dbRow?.mintTxHash ?? null;
  let dbStatus = dbRow?.status ?? null;
  if (dbRow && dbRow.status !== "minted") {
    const rec = await reconcileBridgeTransfer(dbRow).catch(() => ({
      minted: false,
      mintTxHash: null,
    }));
    if (rec.minted) {
      mintTxHash = rec.mintTxHash;
      dbStatus = "minted";
    }
  }

  let destChain: CctpChainId | null = (dbRow?.destChain as CctpChainId | undefined) ?? null;
  if (!destChain && msg?.decodedMessage?.destinationDomain !== undefined) {
    const domainNum = Number(msg.decodedMessage.destinationDomain);
    destChain = chainList.find((c) => c.domainId === domainNum)?.id ?? null;
  } else if (!destChain && msg?.message && msg.message.length >= 26) {
    const domainNum = Number.parseInt(msg.message.slice(18, 26), 16);
    destChain = chainList.find((c) => c.domainId === domainNum)?.id ?? null;
  }

  const irisStatus = msg?.status ?? "not_found";
  const isMinted = dbStatus === "minted";

  const decodedBody = (
    msg?.decodedMessage as
      | { decodedMessageBody?: { amount?: string; mintRecipient?: string } }
      | undefined
  )?.decodedMessageBody;

  let amountUsdc: string | null = dbRow
    ? formatUsdcUnits(dbRow.amountUnits)
    : null;
  if (!amountUsdc && decodedBody?.amount && /^\d+$/.test(decodedBody.amount)) {
    amountUsdc = formatUsdcUnits(decodedBody.amount);
  }

  const recipient: string | null =
    dbRow?.recipient ?? decodedBody?.mintRecipient ?? null;

  // An attested auto-mint or a stalled/failed forward for this user is ready: kick a sweep after
  // the response so the user doesn't wait for the cron schedule.
  if (
    dbRow &&
    dbRow.status === "burned" &&
    !dbRow.isManualClaim &&
    (irisStatus === "complete" || dbRow.forwarded)
  ) {
    after(() => sweepPendingBridgeMints(mode).catch(() => {}));
  }

  return Response.json({
    burnTxHash,
    sourceChain,
    destChain,
    amountUsdc,
    recipient,
    irisStatus,
    delayReason: msg?.delayReason ?? null,
    dbStatus,
    forwarded: dbRow?.forwarded ?? false,
    forwardState: msg?.forwardState ?? null,
    forwardTxHash: msg?.forwardTxHash ?? msg?.destinationMintTxHash ?? null,
    mintTxHash,
    mintExplorerUrl: mintTxHash && destChain ? explorerTxUrl(destChain, mintTxHash, mode) : null,
    canMint: irisStatus === "complete" && !isMinted && Boolean(destChain),
  });
}

export async function GET(request: Request) {
  return guarded("bridge/history/check", () => handleGet(request));
}
