import { connection } from "next/server";
import { isAddress, type Address } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { parseUsdc } from "@/lib/chain";
import { evaluateBridgeGasQuote } from "@/lib/bridge-policy";
import {
  cctpChainListForMode,
  cctpChainsForMode,
  circleBlockchainForCctp,
  readChainBalances,
  type CctpChainId,
} from "@/lib/cctp";
import {
  circleWalletProvider,
  ensureCircleChainWallet,
  listUserCircleWallets,
} from "@/lib/circle";
import { isCdpConfigured } from "@/lib/cdp";
import { EnvironmentConfigError, getCircleEnvironmentConfig } from "@/lib/env";
import { apiError, badRequest, guarded } from "@/lib/http";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { log } from "@/lib/log";
import { networkModeFromRequest } from "@/lib/network-mode";
import { currentUser } from "@/lib/session";
import { isValidSolanaAddress } from "@/lib/solana-cctp";
import { ensureWallet } from "@/lib/wallets";
import { describeWalletSyncError } from "@/lib/wallet-sync-error";
import { clientIp, limitRequest } from "@/lib/rate-limit";

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const querySchema = z.object({
  source: z.enum(chainIds).optional(),
  dest: z.enum(chainIds).optional(),
  amount: z.string().regex(/^\d+(\.\d{1,6})?$/).optional(),
  isManualClaim: z.enum(["true", "false"]).optional(),
  fastTransfer: z.enum(["true", "false"]).optional(),
  walletAddress: z.string().optional(),
  destWalletAddress: z.string().optional(),
});

// The mode-capability probe must match what each rail actually runs on: testnet wallets are
// Circle W3S, mainnet wallets are CDP smart accounts. Probing Circle for mainnet reported the
// mode unconfigured on deployments whose CDP mainnet rail is fully live.
function isNetworkModeConfigured(mode: "mainnet" | "testnet"): boolean {
  if (mode === "mainnet") return isCdpConfigured();
  try {
    getCircleEnvironmentConfig(mode);
    return true;
  } catch (error) {
    if (error instanceof EnvironmentConfigError) return false;
    throw error;
  }
}

/**
 * Bounded race for optional upstream work in this read path: neither a slow Circle API nor a
 * blackholed RPC may ever pin the fee quote open-endedly - the client retries a prompt error,
 * but skeletons that never resolve are the one outcome that is not acceptable here.
 */
async function withBounded<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function handleGet(request: Request) {
  await connection();
  const mode = networkModeFromRequest(request);
  const chainList = cctpChainListForMode(mode);
  const solanaBlockchain = circleBlockchainForCctp("solana", mode);
  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    source: url.searchParams.get("source") ?? undefined,
    dest: url.searchParams.get("dest") ?? undefined,
    amount: url.searchParams.get("amount") ?? undefined,
    isManualClaim: url.searchParams.get("isManualClaim") ?? undefined,
    fastTransfer: url.searchParams.get("fastTransfer") ?? undefined,
    walletAddress: url.searchParams.get("walletAddress") ?? undefined,
    destWalletAddress: url.searchParams.get("destWalletAddress") ?? undefined,
  });
  if (!parsed.success) return badRequest(parsed.error);

  const user = await currentUser();
  if (user) {
    const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
    if (lockBlock) return lockBlock;
  }
  const ip = clientIp(request.headers);
  const rateLimitedReq = await limitRequest(`quote-bridge:${user ? user.id : `ip:${ip}`}`, 30);
  if (rateLimitedReq) return rateLimitedReq;
  if (!user) {
    const anonGlobalLimited = await limitRequest("quote-bridge-anon-global", 60);
    if (anonGlobalLimited) return anonGlobalLimited;
  }

  if (user && !isNetworkModeConfigured(mode)) {
    return Response.json({
      fazerWalletAddress: null,
      solanaWalletAddress: null,
      quote: null,
      balances: null,
      skipped: "unconfigured_network_mode",
    });
  }

  let fazerWallet: Awaited<ReturnType<typeof ensureWallet>> | null = null;
  let userCircleWallets: Record<string, { id: string; address: Address }> = {};
  if (user) {
    try {
      [fazerWallet, userCircleWallets] = await Promise.all([
        // Read-only fee estimation: like /api/wallet, a Circle validation blip on an existing DB
        // wallet must never 503 the quote - the stored address is all a fee estimate needs.
        // Provisioning a brand-new wallet and every signing path stay strictly fail-closed.
        withBounded(
          ensureWallet(db(), user.id, circleWalletProvider, { networkMode: mode, failOpenValidationOnUpstreamError: true }),
          8_000,
          null,
        ),
        withBounded(
          listUserCircleWallets(user.id, undefined, { networkMode: mode }).catch(() => ({} as Record<string, { id: string; address: Address }>)),
          4_000,
          {} as Record<string, { id: string; address: Address }>,
        ),
      ]);
    } catch (error) {
      log.warn("bridge/quote wallet ensure failed", {
        mode,
        source: parsed.data.source ?? null,
        dest: parsed.data.dest ?? null,
        ...describeWalletSyncError(error),
      });
      return apiError(503, "SERVICE_UNAVAILABLE", "Wallet service is temporarily unavailable. Try again in a moment.");
    }
  }

  if (user && fazerWallet && parsed.data.dest) {
    const destBlockchain = circleBlockchainForCctp(parsed.data.dest, mode);
    if (!userCircleWallets[destBlockchain]) {
      // Opportunistic provisioning for the burn path, strictly bounded: this shares Circle's
      // in-flight provisioning with the wallet-prewarm fan-out, and an unbounded wait here was
      // what pinned Review Bridge on "Verifying fees..." whenever the wallet service degraded.
      const destWallet = await withBounded(
        ensureCircleChainWallet(user.id, fazerWallet.address, destBlockchain, mode).catch(() => null),
        5_000,
        null,
      );
      if (destWallet) {
        userCircleWallets[destBlockchain] = destWallet;
      }
    }
  }

  const sourceWalletUnconnected = parsed.data.walletAddress === "none";
  const explicitAddress =
    parsed.data.walletAddress && isAddress(parsed.data.walletAddress)
      ? (parsed.data.walletAddress as Address)
      : null;
  const useFazerPerChainWallets = Boolean(
    user &&
      fazerWallet &&
      !sourceWalletUnconnected &&
      (!explicitAddress || explicitAddress.toLowerCase() === fazerWallet.address.toLowerCase()),
  );
  const targetAddress: Address | null = sourceWalletUnconnected
    ? null
    : explicitAddress ?? fazerWallet?.address ?? null;

  const isSolDest = parsed.data.dest === "solana";
  const internalDestWalletAddress = parsed.data.dest
    ? userCircleWallets[circleBlockchainForCctp(parsed.data.dest, mode)]?.address ?? null
    : null;
  const gasTargetAddress: string | null = isSolDest
    ? (parsed.data.destWalletAddress && isValidSolanaAddress(parsed.data.destWalletAddress)
        ? parsed.data.destWalletAddress.trim()
        : internalDestWalletAddress)
    : parsed.data.destWalletAddress && isAddress(parsed.data.destWalletAddress)
      ? (parsed.data.destWalletAddress as Address)
      : internalDestWalletAddress ?? targetAddress ?? fazerWallet?.address ?? null;

  const amountUnits = parsed.data.amount ? parseUsdc(parsed.data.amount) : 0n;
  const isManualClaim = parsed.data.isManualClaim === "true";
  const fastTransfer = parsed.data.fastTransfer !== "false";

  // When a specific route (source/dest) is being quoted on Review Bridge, only refresh balances for
  // those chains so an unrelated chain's slow RPC can never stall fee verification.
  const chainsToBalance =
    parsed.data.source || parsed.data.dest
      ? chainList.filter((c) => c.id === parsed.data.source || c.id === parsed.data.dest)
      : chainList;

  const readBoundedBalance = async (chainId: CctpChainId, chainAddr: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const b = await Promise.race([
        readChainBalances(chainId, chainAddr, mode),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 6_000);
        }),
      ]);
      return b ? { usdc: b.usdc, gas: b.gas } : null;
    } catch {
      return null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const [quote, balances] = await Promise.all([
    parsed.data.dest
      ? withBounded(
          evaluateBridgeGasQuote(parsed.data.dest, gasTargetAddress, {
            userId: user?.id,
            amountUnits,
            sourceChainId: parsed.data.source,
            isManualClaim,
            fastTransfer,
            networkMode: mode,
          }),
          10_000,
          null,
        ).then((q) => {
          // A null quote here means the evaluation blew its 10s budget (slow RPC or Circle fee
          // upstream): answer promptly instead of hanging past the client's own abort timer.
          if (q === null) {
            log.warn("bridge/quote evaluation exceeded time budget", {
              mode,
              source: parsed.data.source ?? null,
              dest: parsed.data.dest ?? null,
            });
          }
          return q;
        })
      : Promise.resolve(null),
    user && targetAddress
      ? Promise.all(
          chainsToBalance.map(async (c) => {
            const chainAddr = c.isSolana
              ? userCircleWallets[solanaBlockchain]?.address
              : useFazerPerChainWallets
                ? userCircleWallets[circleBlockchainForCctp(c.id, mode)]?.address ?? fazerWallet!.address
                : targetAddress;
            if (!chainAddr) return [c.id, { usdc: 0, gas: 0 }] as const;
            const b = await readBoundedBalance(c.id, chainAddr);
            return b ? ([c.id, b] as const) : null;
          }),
        ).then((entries) => {
          const valid = entries.filter((e): e is readonly [CctpChainId, { usdc: number; gas: number }] => e !== null);
          return valid.length > 0 ? Object.fromEntries(valid) : null;
        })
      : Promise.resolve(null),
  ]);

  return Response.json({
    fazerWalletAddress: fazerWallet?.address ?? null,
    solanaWalletAddress: userCircleWallets[solanaBlockchain]?.address ?? null,
    quote,
    balances,
  });
}

export async function GET(request: Request) {
  return guarded("bridge/quote", () => handleGet(request));
}
