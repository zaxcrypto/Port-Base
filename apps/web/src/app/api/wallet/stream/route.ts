import { connection } from "next/server";
import type { Address } from "viem";
import { db } from "@/db/client";
import { circleBlockchainForMode } from "@/lib/chain";
import { lazyCircleWalletProvider } from "@/lib/circle-lazy";
import { apiError } from "@/lib/http";
import { log } from "@/lib/log";
import { networkModeFromRequest } from "@/lib/network-mode";
import { mockMode } from "@/lib/mock-mode";
import { countUnreadNotifications } from "@/lib/notifications";
import { usdcReader } from "@/lib/services";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { limitRequest, rateLimited } from "@/lib/rate-limit";
import { acquireSseSlot } from "@/lib/sse-limits";
import { requireUser } from "@/lib/session";
import {
  subscribeWalletBalanceEvents,
  subscribeWalletLockEvents,
  subscribeWalletNotificationEvents,
} from "@/lib/wallet-events";
import {
  CHAIN_WALLET_LIST_TTL_MS,
  getWalletBalanceSnapshot,
  isWalletBalanceSnapshotFresh,
  setWalletBalanceSnapshot,
  WALLET_SNAPSHOT_TTL_MS,
} from "@/lib/wallet-balance-cache";
import { readWalletLkgSnapshot, writeWalletLkgSnapshot } from "@/lib/wallet-lkg-store";
import { sanitizeMultichainForMode } from "@/lib/wallet-display-state";
import { describeWalletSyncError } from "@/lib/wallet-sync-error";
import { ensureWallet, LegacyScaWalletError, readUsdcBalance } from "@/lib/wallets";
import { readBasePortfolioBalances } from "@/lib/base-balances";
import { getCachedEthUsdPrice } from "@/lib/tokenized-stock-feed";

export const maxDuration = 200;

/** Zero-RPC SSE keep-alive heartbeat interval. */
const HEARTBEAT_MS = 25_000;
const TRAILING_CONFIRM_MS = 4_000;
const STREAM_LIFETIME_MS = 180_000;

/** Bounded race so a hung RPC can never stall a fan-out leg for the whole stream lifetime. */
function withTimeoutMs<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

/**
 * Server-Sent Events stream for real-time Arc Testnet and multi-chain USDC balance updates.
 * Strictly event-driven: pushes once on connect and wakes up immediately when a Circle webhook
 * (`transactions.*`), internal transfer, or manual refresh emits a wallet event for this user.
 * Zero periodic RPC polling.
 */
export async function GET(request: Request) {
  await connection();
  const mode = networkModeFromRequest(request);
  if (mockMode()) {
    const { mockWalletStreamResponse } = await import("@/lib/api/mocks");
    return mockWalletStreamResponse(request, mode);
  }
  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`wallet-stream:${user.id}`, 30);
  if (limited) return limited;

  // Locked sessions never stream or read private data: the server re-verifies the unlock
  // cookie and force-lock state on every connect, so a locked tab cannot keep leeching balances.
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;

  // The per-minute limit caps new connections but each stream lives up to 180s, so concurrent
  // streams per user (and per instance) are capped separately, else one account could hold dozens
  // of simultaneous multi-chain RPC refresh loops open at once.
  let evicted = false;
  let closeStream: (() => void) | null = null;
  const sseSlot = acquireSseSlot("wallet-stream", user.id, {
    onEvict: () => {
      evicted = true;
      closeStream?.();
    },
  });
  if (!sseSlot) return rateLimited(3);

  let wallet: Awaited<ReturnType<typeof ensureWallet>>;
  try {
    wallet = await ensureWallet(db(), user.id, lazyCircleWalletProvider, {
      networkMode: mode,
      failOpenValidationOnUpstreamError: true,
    });
  } catch (error) {
    sseSlot.release();
    if (error instanceof LegacyScaWalletError) {
      return apiError(409, "CONFLICT", error.message);
    }
    log.error("[wallet-stream] failed", {
      chain: circleBlockchainForMode(mode),
      mode,
      userId: user.id,
      status: 503,
      ...describeWalletSyncError(error),
    });
    return apiError(503, "SERVICE_UNAVAILABLE", "Couldn't load your wallet right now. Try again in a moment.");
  }
  const reader = usdcReader(mode);
  const encoder = new TextEncoder();

  // Hoisted so the stream's `cancel` callback can reach it: when the response body is
  // cancelled (client disconnect, test teardown) the subscriptions, timers and the SSE slot
  // must release immediately instead of lingering until the 50s rotation timer.
  const stream = new ReadableStream({
    async start(controller) {
      if (evicted) {
        sseSlot.release();
        try {
          controller.close();
        } catch {
          // already closed
        }
        return;
      }
      let closed = false;
      let inFlight = false;
      let pendingRefresh = false;
      let pendingRefreshFresh = false;
      let lastBalance = "";
      let lastMultiChain = "";
      let cachedChainWallets: Record<string, { id: string; address: Address }> = {};
      let chainWalletsLoadedAt = 0;
      const lastKnownChainBalances: Record<string, { usdc: number; gas: number }> = {};

      const balanceKeyFor = (balance: string, solanaAddress?: string, evmChainAddress?: string) =>
        `${balance}:${solanaAddress ?? ""}:${evmChainAddress ?? ""}`;

      const enqueueBalance = (
        balance: string,
        solanaAddress?: string,
        evmChainAddress?: string,
        balanceReadAt?: number,
        stale?: boolean,
        eth?: { ethBalance?: string; ethPrice?: number; ethUsdValue?: number },
      ) => {
        if (closed) return;
        const payload = JSON.stringify({
          networkMode: mode,
          wallet: {
            address: wallet.address,
            blockchain: circleBlockchainForMode(mode),
            balance,
            ...(solanaAddress ? { solanaAddress } : {}),
            ...(evmChainAddress ? { evmChainAddress } : {}),
            ...(typeof balanceReadAt === "number" ? { balanceReadAt } : {}),
            ...(stale ? { stale: true, source: "cache" as const } : {}),
            ...(eth ?? {}),
          },
        });
        controller.enqueue(encoder.encode(`event: balance\ndata: ${payload}\n\n`));
      };

      const enqueueMultichain = (balances: Record<string, { usdc: number; gas: number }>) => {
        if (closed) return;
        controller.enqueue(
          encoder.encode(`event: multichain\ndata: ${JSON.stringify({ networkMode: mode, balances })}\n\n`),
        );
      };

      // Full revalidation: Arc balance plus the multi-chain RPC fan-out. Runs only on cold
      // start (no cached snapshot), on a stale snapshot, or when a real balance event fires -
      // never merely because a client rotated its SSE connection.
      const pushBalances = async (opts: { freshChainBalances?: boolean } = {}) => {
        if (closed) return;
        if (inFlight) {
          pendingRefresh = true;
          pendingRefreshFresh ||= opts.freshChainBalances === true;
          return;
        }
        inFlight = true;
        try {
          if (mode === "mainnet") {
            // The mainnet rail is a Base CDP Smart Account: there are no Circle chain wallets
            // to enumerate and no Solana leg, so one bounded Multicall3 batch reads USDC, ETH
            // and every B20 stock balance at once.
            const readAt = Date.now();
            const [portfolioSettled, ethPriceSettled] = await Promise.allSettled([
              withTimeoutMs(
                readBasePortfolioBalances(wallet.address, { walletOnly: true, fresh: opts.freshChainBalances }),
                6_000,
                "base portfolio read",
              ),
              withTimeoutMs(getCachedEthUsdPrice(), 4_000, "eth price read"),
            ]);

            let emittedBalance: string | undefined;
            let ethNumber = 0;
            if (portfolioSettled.status === "fulfilled") {
              const portfolio = portfolioSettled.value;
              emittedBalance = portfolio.usdc;
              ethNumber = portfolio.ethNumber;
              const ethPrice = ethPriceSettled.status === "fulfilled" ? ethPriceSettled.value : undefined;
              const balanceKey = `mainnet:${portfolio.usdc}:${portfolio.eth}`;
              if (balanceKey !== lastBalance && !closed) {
                lastBalance = balanceKey;
                enqueueBalance(portfolio.usdc, undefined, undefined, readAt, false, {
                  ethBalance: portfolio.eth,
                  ...(typeof ethPrice === "number"
                    ? { ethPrice, ethUsdValue: portfolio.ethNumber * ethPrice }
                    : {}),
                });
              }
            } else {
              log.warn("[wallet-stream] base portfolio read failed", {
                userId: user.id,
                ...describeWalletSyncError(portfolioSettled.reason),
              });
              // Degrade in order: a single USDC read, the persisted LKG snapshot, then a
              // degraded zero so the client always settles instead of hanging on "Syncing".
              let balance = await withTimeoutMs(
                readUsdcBalance(reader, wallet.address, mode),
                6_000,
                "base usdc read",
              ).catch(() => null);
              let fallbackReadAt = readAt;
              let stale = false;
              if (balance === null) {
                const fallback =
                  getWalletBalanceSnapshot(user.id, mode) ??
                  (await readWalletLkgSnapshot(db(), user.id, mode, wallet.address).catch(() => null));
                if (fallback) {
                  balance = fallback.balance;
                  fallbackReadAt =
                    "readAt" in fallback ? fallback.readAt : (fallback.balanceReadAt ?? fallback.updatedAt);
                  stale = true;
                }
              }
              emittedBalance = balance ?? "0";
              ethNumber = lastKnownChainBalances.base?.gas ?? 0;
              const balanceKey = `mainnet:${emittedBalance}:${stale}`;
              if (balanceKey !== lastBalance && !closed) {
                lastBalance = balanceKey;
                enqueueBalance(
                  emittedBalance,
                  undefined,
                  undefined,
                  balance === null ? 0 : fallbackReadAt,
                  stale || balance === null,
                );
              }
            }

            // The primary chain always keys the multichain payload so the client's
            // `onMultiChain` settles its rows even on a degraded path.
            const balances = { base: { usdc: Number(emittedBalance) || 0, gas: ethNumber } };
            const serialized = JSON.stringify(balances);
            if (serialized !== lastMultiChain && !closed) {
              lastMultiChain = serialized;
              enqueueMultichain(balances);
            }
            if (emittedBalance !== undefined) {
              // Persist through to the Postgres-backed LKG store (the write updates the
              // in-memory L1 too): scale-to-zero instances must serve real multichain data
              // on cold connects, not an empty map that re-skeletons every row.
              void writeWalletLkgSnapshot(db(), {
                userId: user.id,
                mode,
                walletAddress: wallet.address,
                balance: emittedBalance,
                readAt,
                multichain: balances,
              });
            }
          } else {
          // Testnet-only legs: the Circle/CCTP graph (Solana, Circle SDK) loads here, never on mainnet.
          const [{ cctpChainListForMode, circleBlockchainForCctp, readChainBalancesCached }, { ensureCircleChainWallet, listUserCircleWallets }] =
            await Promise.all([import("@/lib/cctp"), import("@/lib/circle")]);
          const solanaBlockchainKey = mode === "testnet" ? "SOL-DEVNET" : "SOL";
          // The chain-wallet list barely ever changes; the per-instance TTL cache inside
          // listUserCircleWallets dedupes this across connects and refresh cycles.
          if (Date.now() - chainWalletsLoadedAt > CHAIN_WALLET_LIST_TTL_MS) {
            chainWalletsLoadedAt = Date.now();
            cachedChainWallets = await withTimeoutMs(
              listUserCircleWallets(user.id, wallet.address, {
                ttlMs: CHAIN_WALLET_LIST_TTL_MS,
                networkMode: mode,
              }),
              4_000,
              "circle chain wallet list",
            ).catch(() => cachedChainWallets);
            if (!cachedChainWallets[solanaBlockchainKey]) {
              const solWallet = await withTimeoutMs(
                ensureCircleChainWallet(user.id, wallet.address, solanaBlockchainKey, mode),
                4_000,
                "solana chain wallet ensure",
              ).catch(() => null);
              if (solWallet) {
                cachedChainWallets[solanaBlockchainKey] = solWallet;
              }
            }
          }

          const solanaAddress = cachedChainWallets[solanaBlockchainKey]?.address;
          const otherEvmAddr =
            cachedChainWallets[mode === "testnet" ? "BASE-SEPOLIA" : "BASE"]?.address ||
            cachedChainWallets[mode === "testnet" ? "ARB-SEPOLIA" : "ARB"]?.address;
          const evmChainAddress =
            otherEvmAddr && otherEvmAddr.toLowerCase() !== wallet.address.toLowerCase()
              ? otherEvmAddr
              : undefined;
          // `readAt` is stamped before the chain reads start so it conservatively precedes
          // whatever state the RPC observes; clients use it as a freshness high-water mark.
          // Primary Arc balance and multi-chain reads run via Promise.allSettled so a single
          // Arc RPC failure never skips healthy Base/Arbitrum/Solana balances.
          const readAt = Date.now();
          const [arcSettled, multichainSettled] = await Promise.allSettled([
            withTimeoutMs(readUsdcBalance(reader, wallet.address, mode), 6_000, "primary balance read"),
            Promise.allSettled(
              cctpChainListForMode(mode).map(async (c) => {
                const chainWallet = cachedChainWallets[circleBlockchainForCctp(c.id, mode)];
                const addr = c.isSolana
                  ? chainWallet?.address
                  : chainWallet?.address ?? wallet.address;
                // No readable address means the balance is unknown, not zero: a transiently
                // failed chain-wallet lookup must never write a false zero over a real balance.
                if (!addr) return null;
                const b = await withTimeoutMs(
                  readChainBalancesCached(c.id, addr, mode, {
                    userId: user.id,
                    fresh: opts.freshChainBalances,
                  }),
                  6_000,
                  `chain balance ${c.id}`,
                );
                const val = { usdc: b.usdc, gas: b.gas };
                lastKnownChainBalances[c.id] = val;
                return [c.id, val] as const;
              }),
            ),
          ]);

          let snapshotArcBalance: string | undefined;
          let snapshotReadAt = readAt;
          if (arcSettled.status === "fulfilled") {
            snapshotArcBalance = arcSettled.value;
            const balanceKey = balanceKeyFor(arcSettled.value, solanaAddress, evmChainAddress);
            if (balanceKey !== lastBalance && !closed) {
              lastBalance = balanceKey;
              enqueueBalance(arcSettled.value, solanaAddress, evmChainAddress, readAt);
            }
          } else {
            log.warn("[wallet-stream] primary balance read failed", {
              chain: circleBlockchainForMode(mode),
              mode,
              userId: user.id,
              ...describeWalletSyncError(arcSettled.reason),
            });
            const fallback =
              getWalletBalanceSnapshot(user.id, mode) ??
              (await readWalletLkgSnapshot(db(), user.id, mode, wallet.address).catch(() => null));
            if (fallback) {
              snapshotArcBalance = fallback.balance;
              snapshotReadAt =
                "readAt" in fallback
                  ? fallback.readAt
                  : (fallback.balanceReadAt ?? fallback.updatedAt);
              const balanceKey = balanceKeyFor(fallback.balance, solanaAddress, evmChainAddress);
              if (balanceKey !== lastBalance && !closed) {
                lastBalance = balanceKey;
                enqueueBalance(fallback.balance, solanaAddress, evmChainAddress, snapshotReadAt, true);
              }
            } else if (!closed) {
              // A cold user whose primary RPC is slow or down must still receive a `balance`
              // event: emit a degraded zero (marked stale) rather than leaving the client on
              // "Syncing balance..." forever.
              const balanceKey = balanceKeyFor("0", solanaAddress, evmChainAddress);
              if (balanceKey !== lastBalance) {
                lastBalance = balanceKey;
                enqueueBalance("0", solanaAddress, evmChainAddress, 0, true);
              }
            }
          }

          const chainList = cctpChainListForMode(mode);
          // Zero-overwrite protection: a failed or unreadable chain falls back to this stream's
          // last successful read, then to the persisted instance snapshot, and is omitted entirely
          // when nothing is known - never written as a false zero. Clients merge partial payloads
          // over their last-known state, so an omitted chain keeps its previous value on screen
          // instead of flashing $0.00 during a transient RPC blip.
          const snapshotFallback = getWalletBalanceSnapshot(user.id, mode)?.multichain;
          const carryKnown = (
            chainId: string,
          ): readonly [string, { usdc: number; gas: number }] | null => {
            const known = lastKnownChainBalances[chainId] ?? snapshotFallback?.[chainId];
            return known ? ([chainId, known] as const) : null;
          };
          const entries = (
            multichainSettled.status === "fulfilled"
              ? multichainSettled.value.map((settled, idx) => {
                  if (settled.status === "fulfilled" && settled.value) return settled.value;
                  return carryKnown(chainList[idx]!.id);
                })
              : chainList.map((c) => carryKnown(c.id))
          ).filter((e): e is readonly [string, { usdc: number; gas: number }] => e !== null);
          // An empty fan-out still emits a keyed payload anchored on the primary chain so the
          // client's `onMultiChain` always settles instead of skeletoning rows forever.
          const balances =
            entries.length > 0
              ? Object.fromEntries(entries)
              : { arc: { usdc: Number(snapshotArcBalance ?? "0") || 0, gas: 0 } };
          const serialized = JSON.stringify(balances);
          if (serialized !== lastMultiChain && !closed) {
            lastMultiChain = serialized;
            enqueueMultichain(balances);
          }
          // Persist the fresh snapshot so later connects (rotation or new tabs) can serve
          // cache-first without any RPC fan-out. Only update when we have a real Arc balance.
          // This goes through to the Postgres-backed LKG store (updating the in-memory L1
          // too): serverless instances scale to zero constantly, and a memory-only snapshot
          // meant cold connects served an empty multichain map - the exact reason token rows
          // re-skeletoned on every cold start despite being read minutes before.
          if (snapshotArcBalance !== undefined) {
            void writeWalletLkgSnapshot(db(), {
              userId: user.id,
              mode,
              walletAddress: wallet.address,
              balance: snapshotArcBalance,
              ...(solanaAddress ? { solanaAddress } : {}),
              ...(evmChainAddress ? { evmChainAddress } : {}),
              readAt: snapshotReadAt,
              multichain: balances,
            });
          }
          }
        } catch {
          // Transient RPC error; keep stream open for next event or fallback sync
        } finally {
          inFlight = false;
          if (pendingRefresh && !closed) {
            const freshChainBalances = pendingRefreshFresh;
            pendingRefresh = false;
            pendingRefreshFresh = false;
            void pushBalances({ freshChainBalances });
          }
        }
      };

      // A balance event triggers one immediate revalidation plus a single trailing confirm
      // read a few seconds later. Circle's webhook can arrive a moment before the public RPC
      // node visible to this instance has indexed the deposit block; the trailing read heals
      // that misread (and rewrites the snapshot) without any hot polling. Bursts collapse to
      // one timer, and each event costs at most two fan-outs.
      let trailingTimer: ReturnType<typeof setTimeout> | null = null;
      const unsubscribe = subscribeWalletBalanceEvents(user.id, () => {
        const balanceBeforeEvent = lastBalance;
        void (async () => {
          await pushBalances({ freshChainBalances: true });
          // The trailing confirm exists only to heal the race where Circle's webhook arrives
          // before the public RPC node has indexed the deposit block. When the first fan-out
          // already reflects the event (the balance key moved), the second read is pure waste.
          if (lastBalance !== balanceBeforeEvent) return;
          if (trailingTimer) clearTimeout(trailingTimer);
          trailingTimer = setTimeout(() => {
            trailingTimer = null;
            void pushBalances({ freshChainBalances: true });
          }, TRAILING_CONFIRM_MS);
        })();
      });

      const unsubscribeNotifications = subscribeWalletNotificationEvents(user.id, (payload) => {
        if (closed) return;
        // Notification events are stamped with the mode they were written in: the other mode's
        // counts must never push down this stream.
        if (payload.networkMode && payload.networkMode !== mode) return;
        try {
          controller.enqueue(
            encoder.encode(`event: notification\ndata: ${JSON.stringify(payload)}\n\n`),
          );
        } catch {
          close();
        }
      });

      // App Lock closes the stream outright: a locked session must not keep receiving
      // balance or notification events while it waits out the rotation timer.
      const unsubscribeLock = subscribeWalletLockEvents(user.id, () => close());

      const heartbeatTimer = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          close();
        }
      }, HEARTBEAT_MS);

      const close = () => {
        if (closed) return;
        closed = true;
        sseSlot.release();
        unsubscribe();
        unsubscribeNotifications();
        unsubscribeLock();
        clearInterval(heartbeatTimer);
        clearTimeout(lifetimeTimer);
        if (trailingTimer) clearTimeout(trailingTimer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      closeStream = close;

      const lifetimeTimer = setTimeout(() => {
        try {
          controller.enqueue(encoder.encode("retry: 3000\nevent: close\ndata: {\"reason\":\"rotate\"}\n\n"));
        } catch {
          // already closed
        }
        close();
      }, STREAM_LIFETIME_MS);

      request.signal.addEventListener("abort", close);

      const initialUnread = await countUnreadNotifications(db(), user.id, mode).catch(() => null);
      if (typeof initialUnread === "number" && !closed) {
        controller.enqueue(
          encoder.encode(
            `event: notification\ndata: ${JSON.stringify({ unreadCount: initialUnread, networkMode: mode })}\n\n`,
          ),
        );
      }

      // Cache-first connect: serve the last-known snapshot with zero RPC fan-out. Only a
      // cold start (no snapshot at all) or a stale snapshot triggers one full revalidation;
      // every balance-changing event revalidates and refreshes the cache from then on.
      const snapshot = getWalletBalanceSnapshot(user.id, mode);
      if (snapshot && !closed) {
        const cleanMultichain = sanitizeMultichainForMode(mode, snapshot.multichain);
        lastBalance = balanceKeyFor(snapshot.balance, snapshot.solanaAddress, snapshot.evmChainAddress);
        lastMultiChain = JSON.stringify(cleanMultichain);
        for (const [chainId, val] of Object.entries(cleanMultichain)) {
          lastKnownChainBalances[chainId] = val;
        }
        enqueueBalance(snapshot.balance, snapshot.solanaAddress, snapshot.evmChainAddress, snapshot.balanceReadAt);
        enqueueMultichain(cleanMultichain);
        if (!isWalletBalanceSnapshotFresh(snapshot)) {
          void pushBalances();
        }
      } else {
        // Cold-instance connect (rotation landed on an instance with no in-memory snapshot):
        // hydrate from the Postgres-backed LKG store - one indexed SELECT - instead of paying
        // for an immediate ~8-chain RPC fan-out. The fan-out only runs when the LKG row is
        // missing entirely or stale beyond the snapshot TTL; otherwise the next real balance
        // event (or the TTL expiry on a later rotation) revalidates.
        const lkg = await readWalletLkgSnapshot(db(), user.id, mode, wallet.address).catch(() => null);
        if (lkg && !closed) {
          const cleanMultichain = sanitizeMultichainForMode(mode, lkg.multichain);
          setWalletBalanceSnapshot(user.id, mode, {
            balance: lkg.balance,
            multichain: cleanMultichain,
            balanceReadAt: lkg.readAt,
          });
          lastBalance = balanceKeyFor(lkg.balance);
          lastMultiChain = JSON.stringify(cleanMultichain);
          for (const [chainId, val] of Object.entries(cleanMultichain)) {
            lastKnownChainBalances[chainId] = val;
          }
          enqueueBalance(lkg.balance, undefined, undefined, lkg.readAt, true);
          enqueueMultichain(cleanMultichain);
          if (Date.now() - lkg.readAt >= WALLET_SNAPSHOT_TTL_MS) {
            void pushBalances();
          }
        } else if (!closed) {
          await pushBalances();
        }
      }
    },
    cancel() {
      closeStream?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
