import { and, eq } from "drizzle-orm";
import { connection } from "next/server";
import { cookies } from "next/headers";
import type { Address } from "viem";
import { db } from "@/db/client";
import { wallets } from "@/db/schema";
import { mockMode } from "@/lib/mock-mode";
import { circleBlockchainForMode } from "@/lib/chain";
import { circleWalletProvider, listUserCircleWallets } from "@/lib/circle";
import { isWalletEnvironmentConfigured } from "@/lib/env";
import { respondWithEtag } from "@/lib/etag";
import { apiError, mockResponse } from "@/lib/http";
import { requireUserAllowingSetup } from "@/lib/session";
import { requireMainnetBetaAccess } from "@/lib/beta-access";
import { usdcReader } from "@/lib/services";
import { getWalletBalanceSnapshot } from "@/lib/wallet-balance-cache";
import { runCoalescedWalletSync } from "@/lib/wallet-route-sync";
import { AUX_WALLET_TIMEOUT_MS, raceTimeout, resolveOptionalSolanaWallet } from "@/lib/wallet-solana-provision";
import { readBasePortfolioBalances } from "@/lib/base-balances";
import { getCachedEthUsdPrice } from "@/lib/tokenized-stock-feed";
import { syncIncomingBaseDeposit } from "@/lib/incoming-deposit";
import { describeWalletSyncError } from "@/lib/wallet-sync-error";
import { LegacyScaWalletError, walletResponseFor } from "@/lib/wallets";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { limitRequest } from "@/lib/rate-limit";
import { log } from "@/lib/log";
import { networkModeFromRequest } from "@/lib/network-mode";

export const maxDuration = 10;

/**
 * The signed-in user's wallet and USDC balance, creating the wallet on first use. Both methods are
 * idempotent: a user gets exactly one wallet however often this is called. Response: `walletResponse`.
 */
async function wallet(request: Request) {
  const mode = networkModeFromRequest(request);
  const user = await requireUserAllowingSetup();
  if (user instanceof Response) return user;
  // This endpoint creates the wallet on first use. Testnet creation is open to everyone;
  // mainnet creation stays closed during private beta until an invite code passes.
  if (mode === "mainnet") {
    const betaBlock = await requireMainnetBetaAccess(db(), user);
    if (betaBlock) return betaBlock;
  }
  const limited = await limitRequest(`wallet:${user.id}`, 60);
  if (limited) return limited;

  const url = new URL(request.url);
  const force = url.searchParams.get("force") === "1" || url.searchParams.get("fresh") === "1";
  if (force) {
    // Forced refreshes bypass the balance cache and fan out to upstream RPCs, so they get a
    // tighter per-user limit on top of the general one: a client loop can't amplify RPC load.
    const forceLimited = await limitRequest(`wallet-force:${user.id}`, 8);
    if (forceLimited) return forceLimited;
  }

  const database = db();
  const lockBlock = await requireAppLockReadAccess(database, request, user.id);
  if (lockBlock) return lockBlock;

  if (!isWalletEnvironmentConfigured(mode)) {
    const [existing] = await database
      .select({ address: wallets.address })
      .from(wallets)
      .where(and(eq(wallets.userId, user.id), eq(wallets.networkMode, mode)))
      .limit(1);
    if (existing) {
      const snapshot = getWalletBalanceSnapshot(user.id, mode);
      return respondWithEtag(
        request,
        {
          wallet: {
            address: existing.address,
            blockchain: circleBlockchainForMode(mode),
            networkMode: mode,
            balance: snapshot?.balance ?? "0",
            ...(typeof snapshot?.balanceReadAt === "number" ? { balanceReadAt: snapshot.balanceReadAt } : {}),
            solanaStatus: "unavailable" as const,
            unconfigured: true,
          },
        },
        { mode, wallet: existing.address },
      );
    }
    return Response.json(
      { wallet: null, unconfigured: true, networkMode: mode },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const startedAt = Date.now();

  try {
    const { value: data, cacheHit, coalesced } = await runCoalescedWalletSync(
      user.id,
      mode,
      async () => {
        if (mode === "mainnet") {
          // The mainnet rail is a Base CDP Smart Account: no Circle chain wallets or Solana
          // exist here, so skip both fan-outs and hydrate the wallet plus Base ETH portfolio
          // instead. ETH enrichment is strictly best-effort and never fails the response.
          const payload = await walletResponseFor(database, user.id, circleWalletProvider, usdcReader(mode), {
            networkMode: mode,
            freshBalance: force,
            failOpenValidationOnUpstreamError: true,
            degradeOnBalanceError: true,
          });
          payload.wallet.solanaStatus = "unavailable";
          // Only a verified live read may advance the deposit marker: a cached or degraded balance
          // must never fire (or swallow) a "Deposit Received" notification.
          if (payload.wallet.source === "live" && !payload.wallet.stale) {
            void syncIncomingBaseDeposit(database, {
              userId: user.id,
              walletAddress: payload.wallet.address,
              liveUsdc: payload.wallet.balance,
            }).catch(() => {});
          }
          const [basePortfolioSettled, ethPriceSettled] = await Promise.allSettled([
            raceTimeout(readBasePortfolioBalances(payload.wallet.address as Address, { walletOnly: true, fresh: force }), 4_000, "base portfolio read"),
            raceTimeout(getCachedEthUsdPrice(), 4_000, "eth price read"),
          ]);
          if (basePortfolioSettled.status === "fulfilled" && ethPriceSettled.status === "fulfilled") {
            payload.wallet.ethBalance = basePortfolioSettled.value.eth;
            payload.wallet.ethPrice = ethPriceSettled.value;
            payload.wallet.ethUsdValue = basePortfolioSettled.value.ethNumber * ethPriceSettled.value;
          } else {
            log.warn("[wallet-sync] base portfolio enrichment failed", {
              userId: user.id,
              mode,
              portfolioError:
                basePortfolioSettled.status === "rejected"
                  ? basePortfolioSettled.reason instanceof Error
                    ? basePortfolioSettled.reason.message
                    : String(basePortfolioSettled.reason)
                  : undefined,
              ethPriceError:
                ethPriceSettled.status === "rejected"
                  ? ethPriceSettled.reason instanceof Error
                    ? ethPriceSettled.reason.message
                    : String(ethPriceSettled.reason)
                  : undefined,
            });
          }
          return payload;
        }
        const [walletSettled, solSettled, chainWalletsSettled] = await Promise.allSettled([
          walletResponseFor(database, user.id, circleWalletProvider, usdcReader(mode), {
            networkMode: mode,
            freshBalance: force,
            failOpenValidationOnUpstreamError: true,
            degradeOnBalanceError: true,
          }),
          resolveOptionalSolanaWallet(database, user.id, mode),
          raceTimeout(
            listUserCircleWallets(user.id, undefined, { ttlMs: 30_000, networkMode: mode }),
            AUX_WALLET_TIMEOUT_MS,
            "wallet chain-wallet list",
          ),
        ]);
        if (walletSettled.status === "rejected") {
          throw walletSettled.reason;
        }
        const payload = walletSettled.value;
        if (solSettled.status === "fulfilled" && solSettled.value.address) {
          payload.wallet.solanaAddress = solSettled.value.address;
          payload.wallet.solanaStatus = "ready";
        } else {
          if (solSettled.status === "rejected") {
            log.warn("[wallet-sync] solana wallet auxiliary lookup failed", {
              userId: user.id,
              mode,
              error: solSettled.reason instanceof Error ? solSettled.reason.message : String(solSettled.reason),
            });
          }
          payload.wallet.solanaStatus = "pending";
        }
        const chainWalletsMap =
          chainWalletsSettled.status === "fulfilled"
            ? chainWalletsSettled.value
            : ({} as Record<string, { id: string; address: Address }>);
        if (chainWalletsSettled.status === "rejected") {
          log.warn("[wallet-sync] wallet chain-wallet list failed", {
            userId: user.id,
            mode,
            error:
              chainWalletsSettled.reason instanceof Error
                ? chainWalletsSettled.reason.message
                : String(chainWalletsSettled.reason),
          });
        }
        const otherEvmAddr = mode === "testnet"
          ? chainWalletsMap["BASE-SEPOLIA"]?.address || chainWalletsMap["ARB-SEPOLIA"]?.address
          : chainWalletsMap.BASE?.address || chainWalletsMap.ARB?.address;
        if (otherEvmAddr && otherEvmAddr.toLowerCase() !== payload.wallet.address.toLowerCase()) {
          payload.wallet.evmChainAddress = otherEvmAddr;
        }
        return payload;
      },
      { force },
    );
    const latencyMs = Date.now() - startedAt;
    const logFn = data.wallet.stale ? log.warn : log.info;
    logFn("[wallet-sync]", {
      chain: circleBlockchainForMode(mode),
      mode,
      userId: user.id,
      latencyMs,
      status: 200,
      cacheHit,
      force,
      coalesced,
      source: data.wallet.source ?? "live",
      stale: Boolean(data.wallet.stale),
    });
    return respondWithEtag(request, { ...data, networkMode: mode }, { mode, wallet: data.wallet });
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    if (error instanceof LegacyScaWalletError) {
      return apiError(409, "CONFLICT", error.message);
    }
    log.error("[wallet-sync] failed", {
      chain: circleBlockchainForMode(mode),
      mode,
      userId: user.id,
      latencyMs,
      status: 503,
      cacheHit: false,
      ...describeWalletSyncError(error),
    });
    return apiError(503, "SERVICE_UNAVAILABLE", "Couldn't load your wallet right now. Try again in a moment.");
  }
}

async function getMockWallet(request: Request) {
  const { getDynamicMockWallet, resetDynamicMockWallet } = await import("@/lib/api/mocks");
  const cookieStore = await cookies();
  const sessionCookie = cookieStore.get("fazer_mock_session")?.value;
  if (!sessionCookie || sessionCookie === "signed-out") {
    return mockResponse({ status: 401, body: { error: { code: "UNAUTHORIZED", message: "Sign in to continue" } } });
  }
  let walletAddr = cookieStore.get("fazer_mock_wallet")?.value || getDynamicMockWallet();
  if (!walletAddr || walletAddr === "0x1111111111111111111111111111111111111111") {
    walletAddr = resetDynamicMockWallet();
  }
  const mode = networkModeFromRequest(request);
  return mockResponse({
    status: 200,
    body: {
      networkMode: mode,
      wallet: {
        address: walletAddr,
        blockchain: mode === "mainnet" ? "BASE" : "ARC-TESTNET",
        balance: "125.5",
        // The mainnet demo wallet carries a small gas position so the ETH portfolio row
        // renders real data locally instead of a permanent zero.
        ...(mode === "mainnet" ? { ethBalance: "0.0234", ethPrice: 3312.5, ethUsdValue: 77.51 } : {}),
      },
    },
  });
}

export async function GET(request: Request) {
  await connection();
  if (mockMode()) return getMockWallet(request);
  return wallet(request);
}

export async function POST(request: Request) {
  if (mockMode()) return getMockWallet(request);
  return wallet(request);
}
