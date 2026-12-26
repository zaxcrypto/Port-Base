import { verifyGatewayMintBroadcast } from "@/lib/gateway-reconcile";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { connection } from "next/server";
import { formatUnits, isAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { gatewayMints } from "@/db/schema";
import { releaseArcDailySlot, reserveArcDailySlot } from "@/lib/arc-quota";
import { authEnv } from "@/lib/auth";
import { armChainSync } from "@/lib/chain-sync-jobs";
import { getBridgePolicySnapshot, resolveBridgeTreasuryAddress } from "@/lib/bridge-policy";
import { formatUsdc, parseUsdc } from "@/lib/chain";
import {
  cctpChainsForMode,
  circleBlockchainForCctp,
  RECEIVE_MESSAGE_GAS_LIMIT,
  type CctpChainId,
} from "@/lib/cctp";
import {
  circleWalletProvider,
  ensureCircleChainWallet,
  listUserCircleWallets,
  signGatewayBurnIntentWithCircleWallet,
} from "@/lib/circle";
import {
  buildGatewayBurnIntentTypedData,
  buildUserGatewayBalanceSources,
  estimateCircleGatewayFeeReserveUnits,
  fetchGatewayBalances,
  GATEWAY_SUPPORTED_CHAIN_IDS,
  getGatewayQuote,
  maxBurnableFromDomainUnits,
  relayGatewayMintOnDestination,
  relayGatewayMintOnSolana,
  resolveSolanaGatewayTreasuryAddress,
  submitGatewayTransfer,
  type GatewayTransferSignedItem,
} from "@/lib/gateway";
import { isValidSolanaAddress } from "@/lib/solana-cctp";
import { apiError, badRequest, guarded } from "@/lib/http";
import { verifyTwoFactorStepUp } from "@/lib/mfa";
import { networkModeFromRequest } from "@/lib/network-mode";
import { notifySafe } from "@/lib/notifications";
import {
  authorizeAndReserveSpend,
  releaseReservedSpend,
  spendFailureResponse,
} from "@/lib/outbound-spend";
import {
  consumeRelayerGas,
  releaseRelayerGas,
  reserveRelayerGas,
  withRelayerChainLock,
} from "@/lib/relayer-engine";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { requireUser } from "@/lib/session";
import { stepUpRp } from "@/lib/step-up";
import { normalizeEcdsaSignature65 } from "@/lib/usdc-auth";
import { emitWalletBalanceEvent } from "@/lib/wallet-events";
import { ensureWallet } from "@/lib/wallets";
import { limitRequest } from "@/lib/rate-limit";

const chainIds = GATEWAY_SUPPORTED_CHAIN_IDS as unknown as [CctpChainId, ...CctpChainId[]];

const bodySchema = z.object({
  destChain: z.enum(chainIds),
  sourceChain: z.enum(chainIds).optional(),
  amount: z.string().regex(/^\d+(\.\d{1,6})?$/),
  token: z.enum(["USDC", "EURC"]).optional().default("USDC"),
  recipient: z.string().optional(),
  useForwarder: z.boolean().optional().default(false),
  // Optional pre-signed BurnIntent from external browser wallet
  burnIntent: z.record(z.string(), z.unknown()).optional(),
  burnSignature: z.string().regex(/^0x[0-9a-fA-F]+$/).optional(),
  depositor: z.string().optional(),
  idempotencyKey: z.string().uuid().optional(),
  passkeyAssertion: z.string().min(1).optional(),
  password: z.string().min(1).optional(),
  onAnotherSite: z.boolean().optional(),
});


const bytes32Schema = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const externalBurnIntentSchema = z
  .object({
    maxBlockHeight: z.string().regex(/^\d+$/),
    maxFee: z.string().regex(/^\d+$/),
    spec: z
      .object({
        version: z.literal(1),
        sourceDomain: z.number().int(),
        destinationDomain: z.number().int(),
        sourceContract: bytes32Schema,
        destinationContract: bytes32Schema,
        sourceToken: bytes32Schema,
        destinationToken: bytes32Schema,
        sourceDepositor: bytes32Schema,
        destinationRecipient: bytes32Schema,
        sourceSigner: bytes32Schema,
        destinationCaller: bytes32Schema,
        value: z.string().regex(/^\d+$/),
        salt: bytes32Schema,
        hookData: z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/),
      })
      .strict(),
  })
  .strict();

function mintParamsMismatch(
  existing: typeof gatewayMints.$inferSelect,
  destChain: string,
  recipient: string,
  amountUnits: bigint,
  token: string,
  isSolana: boolean,
): boolean {
  const recipientMatches = isSolana
    ? existing.recipient === recipient
    : existing.recipient.toLowerCase() === recipient.toLowerCase();
  return (
    existing.destChain !== destChain ||
    !recipientMatches ||
    existing.amountUnits !== amountUnits ||
    existing.token !== token
  );
}

function mintPayload(existing: typeof gatewayMints.$inferSelect) {
  return {
    id: existing.id,
    status: existing.status,
    transferId: existing.transferId,
    mintTxHash: existing.mintTxHash,
  };
}

export const maxDuration = 60;

export async function POST(request: Request) {
  return guarded("gateway/mint", async () => {
    await connection();
    const networkMode = networkModeFromRequest(request);
    const user = await requireUser();
    if (user instanceof Response) return user;
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;

    const raw = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return badRequest(parsed.error);

    const bodyStepUpToken =
      typeof (raw as { stepUpToken?: unknown } | null)?.stepUpToken === "string"
        ? (raw as { stepUpToken: string }).stepUpToken
        : undefined;

    const { destChain, amount, token, burnIntent, burnSignature } = parsed.data;
    if ((burnIntent && !burnSignature) || (!burnIntent && burnSignature)) {
      return apiError(400, "BAD_REQUEST", "burnIntent and burnSignature must be provided together");
    }
    const dstCfg = cctpChainsForMode(networkMode)[destChain];
    if (!dstCfg) {
      return apiError(400, "BAD_REQUEST", `Unsupported destination chain ${destChain}`);
    }
    // Always execute Solana mints directly via our Solana relayer so mintTxHash is immediately returned
    const useForwarder = dstCfg.isSolana ? false : parsed.data.useForwarder;

    const amountUnits = parseUsdc(amount);
    if (amountUnits <= 0n) {
      return apiError(400, "BAD_REQUEST", "Amount must be greater than zero");
    }
    // A Solana mint below the floor can never cover its own destination costs - relayer fee,
    // used-nonce rent, and potentially the recipient ATA rent the relayer pays up front. The
    // floor is an economic one, so testnet stays loose enough for QA.
    if (dstCfg.isSolana) {
      const solanaMinimum = networkMode === "testnet" ? 1_000n : 1_000_000n;
      if (amountUnits < solanaMinimum) {
        return apiError(
          400,
          "BAD_REQUEST",
          `Solana mints start at $${Number(solanaMinimum) / 1e6} - smaller amounts cannot cover destination gas and rent.`,
        );
      }
    }

    const rateLimitedUser = await limitRequest(`gw-mint:${user.id}`, 20);
    if (rateLimitedUser) return rateLimitedUser;
    const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode });
    const depositor = wallet.address as Address;

    const rawRecipient = parsed.data.recipient?.trim();
    let recipient: string;
    let ownDestAddress: string;
    if (dstCfg.isSolana) {
      const solWallet = await ensureCircleChainWallet(
        user.id,
        wallet.address,
        circleBlockchainForCctp("solana", networkMode),
        networkMode,
      );
      if (!solWallet) return apiError(400, "BAD_REQUEST", "No Solana wallet available on this network");
      ownDestAddress = solWallet.address;
      if (rawRecipient) {
        if (!isValidSolanaAddress(rawRecipient)) {
          return apiError(400, "BAD_REQUEST", "Invalid Solana destination address");
        }
        recipient = rawRecipient;
      } else {
        recipient = solWallet.address;
      }
    } else {
      ownDestAddress = wallet.address;
      if (rawRecipient) {
        if (!isAddress(rawRecipient) || rawRecipient.toLowerCase() === "0x0000000000000000000000000000000000000000") {
          return apiError(400, "BAD_REQUEST", "Invalid EVM destination address");
        }
        recipient = rawRecipient as Address;
      } else {
        const destBlockchain = circleBlockchainForCctp(destChain, networkMode);
        if (destBlockchain) {
          const destWallet = await ensureCircleChainWallet(
            user.id,
            wallet.address as Address,
            destBlockchain,
          networkMode,
          );
          if (!destWallet) return apiError(400, "BAD_REQUEST", "That chain is not available on this network");
          ownDestAddress = destWallet.address;
          recipient = destWallet.address;
        } else {
          recipient = wallet.address as Address;
        }
      }
    }

    const opIdempotencyKey = parsed.data.idempotencyKey ?? randomUUID();
    const findExistingMint = async () => {
      if (!parsed.data.idempotencyKey) return null;
      const [existing] = await db()
        .select()
        .from(gatewayMints)
        .where(
          and(
            eq(gatewayMints.userId, user.id),
            eq(gatewayMints.networkMode, networkMode),
            eq(gatewayMints.idempotencyKey, opIdempotencyKey),
          ),
        )
        .limit(1);
      return existing ?? null;
    };
    const mintIdempotencyResponse = (existing: typeof gatewayMints.$inferSelect): Response => {
      if (mintParamsMismatch(existing, destChain, recipient, amountUnits, token, dstCfg.isSolana === true)) {
        return apiError(409, "CONFLICT", "Idempotency key already used with different mint parameters");
      }
      if (existing.status === "finalized") {
        return Response.json(mintPayload(existing));
      }
      if (existing.status === "signed" || existing.status === "attested" || existing.status === "minting") {
        return apiError(409, "CONFLICT", "Gateway mint is already in progress");
      }
      return apiError(409, "CONFLICT", "Previous mint with this idempotency key failed");
    };
    const existingBeforeStart = await findExistingMint();
    if (existingBeforeStart) return mintIdempotencyResponse(existingBeforeStart);

    // 3-Tier Verification Policy:
    // - Tier 1 (own-wallet withdrawal: recipient strictly matches user's own dest wallet): zero auth friction.
    // - Tier 2 (external destination): Passkey or 6-Digit PIN only (Google Authenticator rejected).
    const isExternalRecipient = recipient.toLowerCase() !== ownDestAddress.toLowerCase();
    const mfa = isExternalRecipient
      ? await verifyTwoFactorStepUp(request, {
          userId: user.id,
          actionScope: "gateway",
          isInternal: false,
          bodyStepUpToken,
        })
      : { ok: true as const, verified: false, method: undefined };
    if (!mfa.ok) return mfa.response;

    // 1. Allocate source domain(s) across all user EVM wallets (supports sweeping multiple chains in 1 mint)
    let sourceChain: CctpChainId | undefined = parsed.data.sourceChain;
    const chainWallets = await listUserCircleWallets(user.id, undefined, { networkMode }).catch(() => ({}));
    const balanceSources = buildUserGatewayBalanceSources(depositor, chainWallets, networkMode);
    const liveBalances = await fetchGatewayBalances({
      depositor,
      sources: balanceSources,
      token,
      networkMode,
    });

    // 2. Compute Fazer fee quote (Arc = 0% + free up to 50/day; other chains = 0.05% + dest gas in USDC)
    let reservedArcDay: string | null = null;
    const quote = await getGatewayQuote({
      destChain,
      amountUnits,
      networkMode,
      recipientAddress: dstCfg.isSolana ? recipient : null,
    });
    let receiveUnits = BigInt(quote.receiveUnits);
    let gasFeeUnits = BigInt(quote.gasFeeUnits);
    const platformFeeUnits = BigInt(quote.platformFeeUnits);

    if (destChain === "arc") {
      const slot = await reserveArcDailySlot(db(), user.id, undefined, undefined, networkMode);
      if (slot.sponsored) {
        reservedArcDay = slot.dayUtc;
      } else {
        // Tx #51+ on Arc: 0% Fazer fee, recover exact ~$0.004 USDC Arc mint gas
        gasFeeUnits = 4_000n;
        receiveUnits = amountUnits > gasFeeUnits ? amountUnits - gasFeeUnits : 0n;
      }
    }

    const releaseArc = async () => {
      if (reservedArcDay) {
        await releaseArcDailySlot(db(), user.id, reservedArcDay, undefined, networkMode).catch(() => {});
        reservedArcDay = null;
      }
    };

    const totalFeeUnits = platformFeeUnits + gasFeeUnits;
    if (receiveUnits <= 0n) {
      await releaseArc();
      return apiError(400, "BAD_REQUEST", "Amount is too small to cover destination gas recovery");
    }

    const policy = await getBridgePolicySnapshot(user.id, networkMode);
    const evmTreasury = resolveBridgeTreasuryAddress("arc", policy.settings, networkMode);
    const solanaTreasury = dstCfg.isSolana ? resolveSolanaGatewayTreasuryAddress(networkMode) : null;
    const feeRecipient: string | null = dstCfg.isSolana
      ? solanaTreasury
      : evmTreasury && isAddress(evmTreasury)
        ? evmTreasury
        : null;
    const hasTreasuryFee = totalFeeUnits > 0n && Boolean(feeRecipient);
    const extraFeeIntentBudget = hasTreasuryFee
      ? totalFeeUnits + estimateCircleGatewayFeeReserveUnits(totalFeeUnits, sourceChain ?? "base")
      : 0n;
    const requiredBurnableUnits = receiveUnits + extraFeeIntentBudget;

    const userAllocations: Array<{ chainId: CctpChainId; units: bigint }> = [];
    if (sourceChain) {
      const srcCfgCheck = cctpChainsForMode(networkMode)[sourceChain];
      if (!srcCfgCheck || srcCfgCheck.isSolana) {
        await releaseArc();
        return apiError(400, "BAD_REQUEST", `Source chain ${sourceChain} is not supported for EVM Gateway burn`);
      }
      const domainBal = liveBalances.balances.find((b) => b.chainId === sourceChain);
      if (domainBal) {
        const burnable = maxBurnableFromDomainUnits(parseUsdc(domainBal.balance), sourceChain);
        if (burnable < requiredBurnableUnits) {
          await releaseArc();
          return apiError(
            400,
            "BAD_REQUEST",
            `Max mintable from ${srcCfgCheck.shortName} is ${formatUnits(burnable, 6)} ${token} after Circle Gateway protocol fees`,
          );
        }
      }
      userAllocations.push({ chainId: sourceChain, units: receiveUnits });
    } else {
      const eligibleBalances = liveBalances.balances
        .filter((b) => b.chainId && !cctpChainsForMode(networkMode)[b.chainId].isSolana && b.balanceUsdc > 0)
        .sort((a, b) => b.balanceUsdc - a.balanceUsdc);

      const totalAvailUnits = eligibleBalances.reduce((sum, b) => sum + parseUsdc(b.balance), 0n);
      const totalBurnableUnits = eligibleBalances.reduce(
        (sum, b) => sum + maxBurnableFromDomainUnits(parseUsdc(b.balance), b.chainId),
        0n,
      );
      if (totalAvailUnits < requiredBurnableUnits) {
        await releaseArc();
        return apiError(
          400,
          "BAD_REQUEST",
          `Insufficient unified Gateway balance (${formatUnits(totalAvailUnits, 6)} ${token} available)`,
        );
      }
      if (totalBurnableUnits < requiredBurnableUnits) {
        await releaseArc();
        return apiError(
          400,
          "BAD_REQUEST",
          `Max mintable balance is ${formatUnits(totalBurnableUnits, 6)} ${token} after Circle Gateway protocol fees`,
        );
      }

      let remaining = receiveUnits;
      for (const b of eligibleBalances) {
        if (remaining <= 0n || !b.chainId) break;
        const rawBurnable = maxBurnableFromDomainUnits(parseUsdc(b.balance), b.chainId);
        // Reserve room on primary domain for the atomic treasury fee BurnIntent when applicable
        const effectiveBurnable =
          userAllocations.length === 0 && rawBurnable > extraFeeIntentBudget
            ? rawBurnable - extraFeeIntentBudget
            : userAllocations.length === 0
              ? 0n
              : rawBurnable;
        if (effectiveBurnable <= 0n) continue;
        const take = remaining <= effectiveBurnable ? remaining : effectiveBurnable;
        userAllocations.push({ chainId: b.chainId, units: take });
        remaining -= take;
      }
      if (userAllocations.length === 0 || remaining > 0n) {
        await releaseArc();
        return apiError(
          400,
          "BAD_REQUEST",
          `Max mintable balance is ${formatUnits(totalBurnableUnits, 6)} ${token} after Circle Gateway protocol fees`,
        );
      }
      sourceChain = userAllocations[0].chainId;
    }

    const srcCfg = cctpChainsForMode(networkMode)[sourceChain];
    if (!srcCfg || srcCfg.isSolana) {
      await releaseArc();
      return apiError(400, "BAD_REQUEST", `Source chain ${sourceChain} is not supported for EVM Gateway burn`);
    }

    if (burnIntent) {
      const validIntent = externalBurnIntentSchema.safeParse(burnIntent);
      if (!validIntent.success) {
        await releaseArc();
        return apiError(400, "BAD_REQUEST", "Invalid external Gateway burn intent");
      }
      const expectedIntent = buildGatewayBurnIntentTypedData({
        sourceChain,
        destChain,
        depositor,
        sourceSigner: depositor,
        recipient,
        amountUnits: receiveUnits,
        networkMode,
      }).message;
      const spec = validIntent.data.spec;
      const expectedSpec = expectedIntent.spec;
      const bytes32Keys = [
        "sourceContract",
        "destinationContract",
        "sourceToken",
        "destinationToken",
        "sourceDepositor",
        "destinationRecipient",
        "sourceSigner",
        "destinationCaller",
      ] as const;
      const specMatches =
        spec.version === 1 &&
        spec.sourceDomain === srcCfg.domainId &&
        spec.destinationDomain === dstCfg.domainId &&
        spec.value === receiveUnits.toString() &&
        BigInt(validIntent.data.maxFee) <= BigInt(expectedIntent.maxFee) &&
        BigInt(validIntent.data.maxBlockHeight) > 0n &&
        bytes32Keys.every(
          (key) => spec[key].toLowerCase() === String(expectedSpec[key]).toLowerCase(),
        );
      if (!specMatches) {
        await releaseArc();
        return apiError(400, "BAD_REQUEST", "External Gateway burn intent does not match this mint");
      }
    }

    let mintRow: typeof gatewayMints.$inferSelect;
    try {
      const initiation = await withRelayerChainLock(`user-gw-mint:${user.id}:${networkMode}`, async () => {
        const racedExisting = await findExistingMint();
        if (racedExisting) {
          return { response: mintIdempotencyResponse(racedExisting) };
        }
        const [row] = await db()
          .insert(gatewayMints)
          .values({
            userId: user.id,
            networkMode,
            sourceChain,
            sourceDomain: srcCfg.domainId,
            destChain,
            destDomain: dstCfg.domainId,
            depositor,
            recipient,
            token,
            amountUnits,
            receiveUnits,
            platformFeeUnits,
            gasFeeUnits,
            burnIntentJson: burnIntent ?? {},
            burnSignature: burnSignature ?? null,
            idempotencyKey: opIdempotencyKey,
            useForwarder,
            status: "signed",
          })
          .returning();
        return { row };
      });
      if (initiation.response) {
        await releaseArc();
        return initiation.response;
      }
      if (!initiation.row) throw new Error("Gateway mint initiation did not create a row");
      mintRow = initiation.row;
    } catch (err) {
      const pgCode =
        (err as { code?: string; cause?: { code?: string } })?.code ??
        (err as { cause?: { code?: string } })?.cause?.code;
      await releaseArc();
      if (pgCode === "23505") {
        return apiError(409, "CONFLICT", "Gateway mint is already in progress");
      }
      throw err;
    }

    let durable = false;
    const markMintInitiationFailed = async (message: string) => {
      if (durable) return;
      await db()
        .update(gatewayMints)
        .set({ status: "failed", errorMessage: message })
        .where(and(eq(gatewayMints.id, mintRow.id), eq(gatewayMints.status, "signed")))
        .catch(() => {});
    };

    // Pre-flight destination relayer native gas BEFORE burning user's Gateway balance
    let destGasResId: string | null = null;
    if (!useForwarder) {
      const estDestWei = dstCfg.isSolana ? 4_000_000n : RECEIVE_MESSAGE_GAS_LIMIT * 25_000_000_000n;
      const gasRes = await reserveRelayerGas({
        chainId: destChain,
        userId: user.id,
        kind: "gateway_mint",
        idempotencyKey: opIdempotencyKey,
        reservedWei: estDestWei,
        networkMode,
      });
      if (!gasRes.ok) {
        await markMintInitiationFailed(gasRes.reason ?? "Destination relayer is unavailable");
        await releaseArc();
        return apiError(503, "SERVICE_UNAVAILABLE", gasRes.reason);
      }
      destGasResId = gasRes.reservationId;
    }

    const releasePreMint = async () => {
      if (destGasResId) {
        await releaseRelayerGas(destGasResId).catch(() => {});
        destGasResId = null;
      }
      await releaseArc();
    };

    const spend = await authorizeAndReserveSpend(db(), {
      userId: user.id,
      networkMode,
      scope: isExternalRecipient ? "external" : "internal",
      kind: "gateway_mint",
      // What the user reviewed: a mint of this amount to this recipient on the destination chain.
      // The source-chain allocation is server-side batching they never see (and cannot predict
      // when approvals bind) - it is never part of the approval hash.
      chain: destChain,
      recipient,
      amountUnits,
      idempotencyKey: opIdempotencyKey,
      approval: {
        passkeyAssertion: parsed.data.passkeyAssertion,
        password: parsed.data.password,
        verifiedMfaMethod: mfa.method,
      },
      alwaysPasskey: Boolean(parsed.data.onAnotherSite),
      rp: stepUpRp(authEnv().BETTER_AUTH_URL),
    });
    if (!spend.ok) {
      await markMintInitiationFailed("Spend authorization was not completed");
      await releasePreMint();
      return spendFailureResponse(spend);
    }

    const wantsStream = request.headers.get("accept")?.includes("application/x-ndjson") ?? false;

    const executeMint = async (
      emitStep: (step: number, data?: Record<string, unknown>) => void,
    ): Promise<{
      statusCode: number;
      body: Record<string, unknown>;
    }> => {
      emitStep(1, { recipient });
      // 3. Build & sign EIP-712 BurnIntent(s) across all allocated source domains
      emitStep(2);
      const signedItems: GatewayTransferSignedItem[] = [];
      let storedSig: Hex = "0x";

      if (burnIntent && burnSignature) {
        storedSig = burnSignature as Hex;
        signedItems.push({ burnIntent, signature: storedSig });
      } else {
        let feeRemaining = hasTreasuryFee ? totalFeeUnits : 0n;

        for (let idx = 0; idx < userAllocations.length; idx++) {
          const alloc = userAllocations[idx];
          const blockchain = circleBlockchainForCctp(alloc.chainId, networkMode);
          const allocCfg = cctpChainsForMode(networkMode)[alloc.chainId];
          if (!blockchain || !allocCfg || allocCfg.isSolana || !allocCfg.chain) {
            await releasePreMint();
            return {
              statusCode: 400,
              body: { error: { code: "BAD_REQUEST", message: `Unsupported source chain ${alloc.chainId}` } },
            };
          }
          const sourceWallet = await ensureCircleChainWallet(user.id, wallet.address as Address, blockchain, networkMode);
          if (!sourceWallet) {
            await releasePreMint();
            return {
              statusCode: 400,
              body: { error: { code: "BAD_REQUEST", message: "That chain is not available on this network" } },
            };
          }

          // User wallets are Circle EOAs: sign BurnIntent directly via Circle `signTypedData`
          // (`ecrecover === depositor`), eliminating any on-chain `addDelegate` transaction or native gas!
          const userTypedData = buildGatewayBurnIntentTypedData({
            sourceChain: alloc.chainId,
            destChain,
            depositor: sourceWallet.address as Address,
            sourceSigner: sourceWallet.address as Address,
            recipient,
            amountUnits: alloc.units,
            networkMode,
          });
          const rawUserSig = await signGatewayBurnIntentWithCircleWallet({
            walletId: sourceWallet.id,
            typedData: userTypedData as unknown as Record<string, unknown>,
            memo: `Fazer Gateway Mint (${allocCfg.shortName} -> ${dstCfg.shortName})`,
            networkMode,
          });
          const userSig = normalizeEcdsaSignature65(rawUserSig);
          if (idx === 0) {
            storedSig = userSig;
          }
          signedItems.push({ burnIntent: userTypedData.message, signature: userSig });

          if (idx === 0 && feeRemaining > 0n && feeRecipient) {
            const feeTypedData = buildGatewayBurnIntentTypedData({
              sourceChain: alloc.chainId,
              destChain,
              depositor: sourceWallet.address as Address,
              sourceSigner: sourceWallet.address as Address,
              recipient: feeRecipient,
              amountUnits: feeRemaining,
              networkMode,
            });
            const rawFeeSig = await signGatewayBurnIntentWithCircleWallet({
              walletId: sourceWallet.id,
              typedData: feeTypedData as unknown as Record<string, unknown>,
              memo: `Fazer Gateway Fee (${dstCfg.shortName})`,
              networkMode,
            });
            const feeSig = normalizeEcdsaSignature65(rawFeeSig);
            signedItems.push({ burnIntent: feeTypedData.message, signature: feeSig });
            feeRemaining = 0n;
          }
        }
      }

      // 4. Persist the COMPLETE ordered signed bundle (all source allocations + fee intent +
      // forwarding mode + networkMode) BEFORE calling Circle /transfer so crash recovery replays
      // the exact immutable original request (never a partial single-item submission).
      const persistedBundle = {
        __fazerBundleVersion: 2 as const,
        items: signedItems,
        feeRecipientSolanaOwner: dstCfg.isSolana && hasTreasuryFee ? feeRecipient : null,
        enableForwarder: useForwarder,
        networkMode,
      };
      await db()
        .update(gatewayMints)
        .set({
          burnIntentJson: persistedBundle as unknown as Record<string, unknown>,
          burnSignature: storedSig,
        })
        .where(eq(gatewayMints.id, mintRow.id));

      durable = true;
      // 5. Submit to Circle Gateway API (/v1/transfer) for instant attestation
      emitStep(3);
      let transferRes;
      try {
        transferRes = await submitGatewayTransfer(signedItems, { enableForwarder: useForwarder, networkMode });
      } catch {
        // The provider may have accepted the transfer. Preserve both the bundle and spend.
        return { statusCode: 200, body: { id: mintRow.id, status: "signed", warning: "Transfer awaiting reconciliation", quote } };
      }

      await db()
        .update(gatewayMints)
        .set({
          status: "attested",
          transferId: transferRes.transferId ?? null,
          attestation: transferRes.attestation,
          attestationSig: transferRes.signature,
        })
        .where(eq(gatewayMints.id, mintRow.id));

      emitStep(4, transferRes.transferId ? { transferId: transferRes.transferId } : undefined);
      // If Circle Forwarding Service handles the destination mint, wait for gateway.mint.forwarded webhook
      if (useForwarder) {
        emitWalletBalanceEvent(user.id);
        void armChainSync({ site: authEnv().BETTER_AUTH_URL, mode: networkMode });
        return {
          statusCode: 200,
          body: {
            id: mintRow.id,
            status: "attested",
            transferId: transferRes.transferId ?? null,
            mintTxHash: null,
            quote,
          },
        };
      }

      // 6. Execute GatewayMinter.gatewayMint via Fazer's relayer (user pays 0 native gas)
      try {
        const onTxHash = async (mintTxHash: string) => {
          await db().update(gatewayMints).set({ mintTxHash })
            .where(and(eq(gatewayMints.id, mintRow.id), eq(gatewayMints.status, "attested")));
          emitStep(4, { mintTxHash });
        };
        const { txHash } = dstCfg.isSolana
          ? await relayGatewayMintOnSolana({
              recipientSolanaOwner: recipient,
              feeRecipientSolanaOwner: hasTreasuryFee ? feeRecipient : null,
              attestation: transferRes.attestation,
              attestationSig: transferRes.signature,
              networkMode,
              onTxHash,
            })
          : await relayGatewayMintOnDestination({
              destChain,
              attestation: transferRes.attestation,
              attestationSig: transferRes.signature,
              networkMode,
              onTxHash,
            });

        if (await verifyGatewayMintBroadcast({ destChain, txHash, mode: networkMode, recipient, receiveUnits, createdAt: mintRow.createdAt }) !== "confirmed") {
          throw new Error("Mint confirmation pending");
        }
        const [won] = await db()
          .update(gatewayMints)
          .set({
            status: "finalized",
            mintTxHash: txHash,
            finalizedAt: new Date(),
          })
          .where(and(eq(gatewayMints.id, mintRow.id), eq(gatewayMints.status, "attested"), eq(gatewayMints.mintTxHash, txHash))).returning({id: gatewayMints.id});
        if (!won) return { statusCode: 200, body: { id: mintRow.id, status: "attested", quote } };
        if (destGasResId) {
          await consumeRelayerGas(destGasResId).catch(() => {});
        }

        emitWalletBalanceEvent(user.id);
        await notifySafe(db(), {
          userId: user.id,
          networkMode,
          type: "payment",
          title: "Gateway Mint Completed",
          body: `Minted ${formatUsdc(receiveUnits)} ${token} on ${dstCfg.name}.`,
          dedupeKey: `gateway-mint:${mintRow.id}`,
          metadata: {
            category: "gateway",
            actionUrl: "/gateway?tab=history",
            actionLabel: "View Gateway",
            sourceChain: srcCfg.name,
            destChain: dstCfg.name,
            amountUsdc: formatUsdc(receiveUnits),
            status: "Completed",
          },
        });
        return {
          statusCode: 200,
          body: {
            id: mintRow.id,
            status: "finalized",
            transferId: transferRes.transferId ?? null,
            mintTxHash: txHash,
            quote,
          },
        };
      } catch {
        // Leave as `attested` so /api/cron/gateway-sync or /admin retries cleanly, zero stuck funds
        const msg = "Mint confirmation pending";
        await db()
          .update(gatewayMints)
          .set({ errorMessage: msg, retryCount: 1 })
          .where(eq(gatewayMints.id, mintRow.id));
        void armChainSync({ site: authEnv().BETTER_AUTH_URL, mode: networkMode });

        return {
          statusCode: 200,
          body: {
            id: mintRow.id,
            status: "attested",
            transferId: transferRes.transferId ?? null,
            mintTxHash: null,
            warning: msg,
            quote,
          },
        };
      }
    };

    if (!wantsStream) {
      try {
        const res = await executeMint(() => {});
        if (res.statusCode >= 400 && spend.reserved) {
          await releaseReservedSpend(db(), user.id, amountUnits, spend.dayUtc, networkMode).catch(() => {});
        }
        return Response.json(res.body, { status: res.statusCode });
      } catch (err) {
        await markMintInitiationFailed(err instanceof Error ? err.message : "Gateway mint failed");
        if (!durable && spend.reserved) {
          await releaseReservedSpend(db(), user.id, amountUnits, spend.dayUtc, networkMode).catch(() => {});
        }
        throw err;
      }
    }

    const encoder = new TextEncoder();
    let currentStep = 1;
    const stream = new ReadableStream({
      async start(controller) {
        const send = (obj: Record<string, unknown>) => {
          controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
        };
        try {
          const res = await executeMint((step, data) => {
            currentStep = step;
            send({ step, ...(data ?? {}) });
          });
          if (res.statusCode >= 400) {
            if (!durable && spend.reserved) {
              await releaseReservedSpend(db(), user.id, amountUnits, spend.dayUtc, networkMode).catch(() => {});
            }
            const errMsg =
              (res.body.error as { message?: string } | undefined)?.message || "Gateway mint failed";
            send({ error: { message: errMsg }, step: currentStep });
          } else {
            send({ step: 5, done: true, ...res.body });
          }
        } catch (err) {
          await markMintInitiationFailed(err instanceof Error ? err.message : "Gateway mint failed");
          if (!durable && spend.reserved) {
            await releaseReservedSpend(db(), user.id, amountUnits, spend.dayUtc, networkMode).catch(() => {});
          }
          const message = err instanceof Error ? err.message : "Gateway mint failed";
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
