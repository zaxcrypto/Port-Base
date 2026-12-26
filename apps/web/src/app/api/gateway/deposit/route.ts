import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { connection } from "next/server";
import { formatUnits, type Address } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { gatewayDeposits } from "@/db/schema";
import { releaseArcDailySlot, reserveArcDailySlot } from "@/lib/arc-quota";
import { authEnv } from "@/lib/auth";
import { parseUsdc } from "@/lib/chain";
import { armChainSync } from "@/lib/chain-sync-jobs";
import {
  cctpChainsForMode,
  circleBlockchainForCctp,
  nativeGasToUsdCents,
  readChainBalances,
  type CctpChainId,
} from "@/lib/cctp";
import {
  circleWalletProvider,
  ensureCircleChainWallet,
} from "@/lib/circle";
import {
  fetchGatewayBalances,
  GATEWAY_SUPPORTED_CHAIN_IDS,
  getGatewayDepositQuote,
} from "@/lib/gateway";
import { apiError, badRequest, guarded } from "@/lib/http";
import { networkModeFromRequest } from "@/lib/network-mode";
import {
  authorizeAndReserveSpend,
  releaseReservedSpend,
  spendFailureResponse,
} from "@/lib/outbound-spend";
import {
  consumeRelayerGas,
  releaseRelayerGas,
  reserveRelayerGas,
  sanitizeUserFacingTxError,
  withRelayerChainLock,
} from "@/lib/relayer-engine";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";
import {
  deterministicEip3009Nonce,
  executeGaslessRouterGatewayDeposit,
} from "@/lib/usdc-auth";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { ensureWallet } from "@/lib/wallets";
import { limitRequest } from "@/lib/rate-limit";

const chainIds = GATEWAY_SUPPORTED_CHAIN_IDS as unknown as [CctpChainId, ...CctpChainId[]];

const bodySchema = z.object({
  sourceChain: z.enum(chainIds),
  amount: z.string().regex(/^\d+(\.\d{1,6})?$/),
  token: z.enum(["USDC"]).optional().default("USDC"),
  idempotencyKey: z.string().uuid().optional(),
  passkeyAssertion: z.string().min(1).optional(),
  password: z.string().min(1).optional(),
  onAnotherSite: z.boolean().optional(),
});


function depositParamsMismatch(
  existing: typeof gatewayDeposits.$inferSelect,
  sourceChain: string,
  amountUnits: bigint,
  token: string,
): boolean {
  return (
    existing.sourceChain !== sourceChain ||
    existing.token !== token ||
    existing.amountUnits + existing.gasFeeUnits !== amountUnits
  );
}

function depositPayload(existing: typeof gatewayDeposits.$inferSelect) {
  return {
    id: existing.id,
    txHash: existing.txHash,
    approvalTxHash: null,
    depositor: existing.depositor,
    status: existing.status,
  };
}

export const maxDuration = 60;

export async function POST(request: Request) {
  return guarded("gateway/deposit", async () => {
    await connection();
    const networkMode = networkModeFromRequest(request);
    const user = await requireUser();
    if (user instanceof Response) return user;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const raw = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    // Tier 1 Self-Move: Vault/Gateway deposit moves USDC from the user's own wallet into their own
    // Gateway balance - zero auth friction (no Passkey, PIN, or 2FA prompt) and exempt from cooldown.
    const { sourceChain, amount, token } = parsed.data;
    const cfg = cctpChainsForMode(networkMode)[sourceChain];
    if (!cfg || cfg.isSolana || !cfg.gaslessRouter) {
      return apiError(400, "BAD_REQUEST", `Chain ${sourceChain} is not enabled for EVM Gateway deposits`);
    }

    const amountUnits = parseUsdc(amount);
    if (amountUnits <= 0n) {
      return apiError(400, "BAD_REQUEST", "Amount must be greater than zero");
    }

    const blockchain = circleBlockchainForCctp(sourceChain, networkMode);
    if (!blockchain) {
      return apiError(400, "BAD_REQUEST", `No Circle wallet blockchain mapping for ${sourceChain}`);
    }

    const opIdempotencyKey = parsed.data.idempotencyKey ?? randomUUID();
    const findExistingDeposit = async () => {
      if (!parsed.data.idempotencyKey) return null;
      const [existing] = await db()
        .select()
        .from(gatewayDeposits)
        .where(
          and(
            eq(gatewayDeposits.userId, user.id),
            eq(gatewayDeposits.networkMode, networkMode),
            eq(gatewayDeposits.idempotencyKey, opIdempotencyKey),
          ),
        )
        .limit(1);
      return existing ?? null;
    };
    const idempotencyResponse = (existing: typeof gatewayDeposits.$inferSelect): Response => {
      if (depositParamsMismatch(existing, sourceChain, amountUnits, token)) {
        return apiError(409, "CONFLICT", "Idempotency key already used with different deposit parameters");
      }
      if (existing.status !== "failed" && existing.txHash) {
        return Response.json(depositPayload(existing));
      }
      if (existing.status !== "failed") {
        return apiError(409, "CONFLICT", "Gateway deposit is already in progress");
      }
      return apiError(409, "CONFLICT", "Previous deposit with this idempotency key failed");
    };
    const existingBeforeStart = await findExistingDeposit();
    if (existingBeforeStart) return idempotencyResponse(existingBeforeStart);

    const rateLimitedUser = await limitRequest(`gw-deposit:${user.id}`, 20);
    if (rateLimitedUser) return rateLimitedUser;
    const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode });
    const chainWallet = await ensureCircleChainWallet(user.id, wallet.address as Address, blockchain, networkMode);
    if (!chainWallet) return apiError(400, "BAD_REQUEST", "That chain is not available on this network");

    const liveBal = await readChainBalances(sourceChain, chainWallet.address, networkMode);
    if (liveBal.usdcUnits < amountUnits) {
      return apiError(400, "INSUFFICIENT_BALANCE", `Insufficient USDC balance on ${cfg.name}`);
    }

    let reservedArcDay: string | null = null;
    let arcSponsoredThisTx = true;
    if (sourceChain === "arc") {
      const slot = await reserveArcDailySlot(db(), user.id, undefined, undefined, networkMode);
      arcSponsoredThisTx = slot.sponsored;
      if (slot.sponsored) {
        reservedArcDay = slot.dayUtc;
      }
    }

    const releaseArc = async () => {
      if (reservedArcDay) {
        await releaseArcDailySlot(db(), user.id, reservedArcDay, undefined, networkMode).catch(() => {});
        reservedArcDay = null;
      }
    };

    const depositQuote = await getGatewayDepositQuote({
      sourceChain,
      amountUnits,
      userAddress: chainWallet.address,
      userId: user.id,
      networkMode,
      ...(sourceChain === "arc" ? { overrideArcFreeAvailable: arcSponsoredThisTx } : {}),
    });
    if (!depositQuote.canDeposit) {
      await releaseArc();
      const status = depositQuote.mode === "insufficient_gas" ? 503 : 400;
      return apiError(status, "BAD_REQUEST", depositQuote.reason || `Cannot deposit on ${cfg.name}`);
    }

    const netDepositUnits = BigInt(depositQuote.netDepositUnits);
    const gasFeeUnits = BigInt(depositQuote.gasFeeUnits);
    const estimatedWei = BigInt(depositQuote.estimatedGasWei ?? "80000000000000");

    const gasRes = await reserveRelayerGas({
      chainId: sourceChain,
      userId: user.id,
      kind: "gateway_deposit",
      idempotencyKey: opIdempotencyKey,
      reservedWei: estimatedWei > 0n ? estimatedWei : 80_000_000_000_000n,
      networkMode,
    });
    if (!gasRes.ok) {
      await releaseArc();
      return apiError(503, "SERVICE_UNAVAILABLE", gasRes.reason);
    }

    const spend = await authorizeAndReserveSpend(db(), {
      userId: user.id,
      networkMode,
      scope: "internal",
      kind: "gateway_deposit",
      chain: sourceChain,
      recipient: chainWallet.address,
      amountUnits,
      idempotencyKey: opIdempotencyKey,
      approval: {
        passkeyAssertion: parsed.data.passkeyAssertion,
        password: parsed.data.password,
      },
      alwaysPasskey: Boolean(parsed.data.onAnotherSite),
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    });
    if (!spend.ok) {
      await releaseRelayerGas(gasRes.reservationId).catch(() => {});
      await releaseArc();
      return spendFailureResponse(spend);
    }

    const releasePreDeposit = async () => {
      if (spend.reserved) {
        await releaseReservedSpend(db(), user.id, amountUnits, spend.dayUtc, networkMode).catch(() => {});
      }
      await releaseRelayerGas(gasRes.reservationId).catch(() => {});
      await releaseArc();
    };

    let depositRowId: string;
    try {
      const initiation = await withRelayerChainLock(`user-gw-deposit:${user.id}:${networkMode}`, async () => {
        const racedExisting = await findExistingDeposit();
        if (racedExisting) {
          return { response: idempotencyResponse(racedExisting) };
        }
        const [pendingRow] = await db()
          .insert(gatewayDeposits)
          .values({
            userId: user.id,
            networkMode,
            sourceChain,
            sourceDomain: cfg.domainId,
            depositor: chainWallet.address,
            token,
            amountUnits: netDepositUnits,
            gasFeeUnits,
            idempotencyKey: opIdempotencyKey,
            status: "submitted",
          })
          .returning({ id: gatewayDeposits.id });
        return { row: pendingRow };
      });
      if (initiation.response) {
        await releasePreDeposit();
        return initiation.response;
      }
      if (!initiation.row) throw new Error("Gateway deposit initiation did not create a row");
      depositRowId = initiation.row.id;
    } catch (err) {
      const pgCode =
        (err as { code?: string; cause?: { code?: string } })?.code ??
        (err as { cause?: { code?: string } })?.cause?.code;
      await releasePreDeposit();
      if (pgCode === "23505") {
        return apiError(409, "CONFLICT", "Gateway deposit is already in progress");
      }
      throw err;
    }

    const wantsStream = request.headers.get("accept")?.includes("application/x-ndjson") ?? false;

    const runDeposit = async (
      emitStep: (step: number, data?: Record<string, unknown>) => void,
    ) => {
      emitStep(1);
      const preLive = await fetchGatewayBalances({
        depositor: chainWallet.address,
        domains: [cfg.domainId],
        token,
        networkMode,
      }).catch(() => ({ totalAvailableUsdc: 0 }));
      const preDomainUsdc = preLive.totalAvailableUsdc;
      const depositUsdc = Number(formatUnits(netDepositUnits, 6));

      emitStep(2);
      const authNonce = deterministicEip3009Nonce("gateway-deposit", user.id, opIdempotencyKey);
      let broadcastedHash: string | null = null;

      let result: { txHash: `0x${string}`; costWei: bigint };
      try {
        result = await executeGaslessRouterGatewayDeposit({
          sourceChain,
          walletId: chainWallet.id,
          depositor: chainWallet.address as Address,
          router: cfg.gaslessRouter!,
          netDepositUnits,
          gasFeeUnits,
          nonce: authNonce,
          networkMode,
          onAuthorized: () => emitStep(3),
          onTxHash: (hash) => {
            broadcastedHash = hash;
            void db()
              .update(gatewayDeposits)
              .set({ txHash: hash })
              .where(eq(gatewayDeposits.id, depositRowId))
              .catch(() => {});
          },
        });
      } catch (err) {
        if (!broadcastedHash) {
          await db()
            .update(gatewayDeposits)
            .set({ status: "failed", errorMessage: err instanceof Error ? err.message : String(err) })
            .where(eq(gatewayDeposits.id, depositRowId))
            .catch(() => {});
          await releasePreDeposit();
        }
        throw err;
      }

      emitStep(4, { txHash: result.txHash });
      const actualCents = await nativeGasToUsdCents(sourceChain, result.costWei, networkMode).catch(() => 0);
      await consumeRelayerGas(gasRes.reservationId, {
        actualWei: result.costWei,
        actualCostCents: actualCents,
      }).catch(() => {});

      const [depositRow] = await db()
        .update(gatewayDeposits)
        .set({
          sponsoredGasCents: depositQuote.gasSponsoredFree ? actualCents : 0,
          txHash: result.txHash,
          status: "indexing",
        })
        .where(eq(gatewayDeposits.id, depositRowId))
        .returning();

      emitStep(5, {
        depositId: depositRow?.id ?? depositRowId,
        indexingUsdc: depositUsdc,
        txHash: result.txHash,
      });
      emitWalletBalanceEvent(user.id);

      let finalStatus: "finalized" | "indexing" = "indexing";
      let totalAvailableUsdc: number | undefined;
      if (wantsStream && depositRow?.id) {
        const deadline = Date.now() + (sourceChain === "arc" ? 20_000 : 45_000);
        while (Date.now() < deadline) {
          const liveNow = await fetchGatewayBalances({
            depositor: chainWallet.address,
            domains: [cfg.domainId],
            token,
            networkMode,
          }).catch(() => null);
          if (liveNow && liveNow.totalAvailableUsdc + 1e-6 >= preDomainUsdc + depositUsdc) {
            await db()
              .update(gatewayDeposits)
              .set({ status: "finalized", finalizedAt: new Date() })
              .where(eq(gatewayDeposits.id, depositRowId));
            finalStatus = "finalized";
            const totalLive = await fetchGatewayBalances({
              depositor: chainWallet.address,
              token,
              networkMode,
            }).catch(() => null);
            totalAvailableUsdc = totalLive?.totalAvailableUsdc;
            emitWalletBalanceEvent(user.id);
            break;
          }
          await new Promise((r) => setTimeout(r, 1500));
        }
      }

      if (finalStatus === "indexing") {
        // Gateway's indexer has not caught up inside the bounded in-request wait: the QStash hop
        // chain finalizes the row event-driven, with no interval or cron dependency.
        void armChainSync({ site: authEnv().BETTER_AUTH_URL, mode: networkMode });
      }

      return {
        id: depositRow?.id ?? depositRowId,
        txHash: result.txHash,
        approvalTxHash: null,
        depositor: chainWallet.address,
        status: finalStatus,
        ...(typeof totalAvailableUsdc === "number" ? { availableUsdc: totalAvailableUsdc } : {}),
      };
    };

    if (!wantsStream) {
      const payload = await runDeposit(() => {});
      return Response.json(payload);
    }

    const encoder = new TextEncoder();
    let currentStep = 1;
    const stream = new ReadableStream({
      async start(controller) {
        const send = (obj: Record<string, unknown>) => {
          controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
        };
        try {
          const payload = await runDeposit((step, data) => {
            currentStep = step;
            send({ step, ...(data ?? {}) });
          });
          send({
            step: payload.status === "finalized" ? 6 : 5,
            done: true,
            ...payload,
          });
        } catch (err) {
          const message = sanitizeUserFacingTxError(err, cfg.shortName);
          send({ error: { message }, step: currentStep });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  });
}
