import { after, connection } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { and, eq } from "drizzle-orm";
import { bytesToHex, type Address } from "viem";
import { z } from "zod";
import { db } from "@/db/client";
import { bridgeTransfers } from "@/db/schema";
import { bridgeStreamTick } from "@/lib/bridge-progress";
import { reconcileBridgeTransfer } from "@/lib/bridge-reconcile";
import { sweepPendingBridgeMints } from "@/lib/bridge-sweeper";
import {
  addressToBytes32,
  cctpChainsForMode,
  cctpMessageTransmitterForMode,
  circleBlockchainForCctp,
  explorerTxUrl,
  fetchIrisV2Message,

  type CctpChainId,
} from "@/lib/cctp";
import { circleWalletProvider, ensureCircleChainWallet } from "@/lib/circle";
import { badRequest } from "@/lib/http";
import { log } from "@/lib/log";
import { networkModeFromRequest } from "@/lib/network-mode";
import { requireAppLockReadAccess } from "@/lib/app-lock";
import { limitRequest, rateLimited } from "@/lib/rate-limit";
import { acquireSseSlot } from "@/lib/sse-limits";
import { requireUser } from "@/lib/session";
import {
  SOLANA_MESSAGE_TRANSMITTER_V2,
  solanaAddressToUsdcAtaBytes32,
} from "@/lib/solana-cctp";
import { ensureWallet } from "@/lib/wallets";
import { subscribeWalletLockEvents } from "@/lib/wallet-events";

export const maxDuration = 60;
const STREAM_LIFETIME_MS = 50_000;

const chainIds = Object.keys(cctpChainsForMode("mainnet")) as [CctpChainId, ...CctpChainId[]];

const querySchema = z.object({
  txHash: z
    .string()
    .regex(/^(0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{64,96})$/),
  sourceChain: z.enum(chainIds),
  destChain: z.enum(chainIds),
  autoMint: z.enum(["true", "false"]).default("true"),
  recipient: z.string().optional(),
});

/**
 * Real-time SSE stream for CCTP V2 bridge progress, READ ONLY.
 *
 * It never mints (the sweeper is the single writer for relayer mints, with its reservation and
 * backoff rules) and never marks a transfer failed: a poll loop must not turn transient Iris/DB
 * errors into a user-visible failure. The only write is the idempotent minted upgrade once a
 * destination mint hash exists, same reconcile path the sweeper uses.
 */
export async function GET(request: Request) {
  await connection();
  const user = await requireUser();
  if (user instanceof Response) return user;
  const mode = networkModeFromRequest(request);
  const chains = cctpChainsForMode(mode);

  const limited = await limitRequest(`bridge-stream:${user.id}`, 30);
  if (limited) return limited;

  // Locked sessions never stream or read private data: the server re-verifies the unlock
  // cookie and force-lock state on every connect, so a locked tab cannot keep leeching balances.
  const lockBlock = await requireAppLockReadAccess(db(), request, user.id);
  if (lockBlock) return lockBlock;

  // Every open stream polls Circle's Iris API every 3s for up to 50s, so concurrent streams per
  // user (and per instance) are capped separately from the per-minute connect limit: without this
  // one account could multiply Fazer's Iris API usage ~25x.
  let evicted = false;
  let closeStream: (() => void) | null = null;
  const sseSlot = acquireSseSlot("bridge-stream", user.id, {
    onEvict: () => {
      evicted = true;
      closeStream?.();
    },
  });
  if (!sseSlot) return rateLimited(3);

  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    txHash: url.searchParams.get("txHash"),
    sourceChain: url.searchParams.get("sourceChain"),
    destChain: url.searchParams.get("destChain"),
    autoMint: url.searchParams.get("autoMint") ?? "true",
    recipient: url.searchParams.get("recipient") ?? undefined,
  });
  if (!parsed.success) {
    sseSlot.release();
    return badRequest(parsed.error);
  }

  const { txHash, sourceChain, destChain, autoMint, recipient } = parsed.data;
  const sourceCfg = chains[sourceChain];
  const destCfg = chains[destChain];
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      let timer: ReturnType<typeof setInterval> | undefined;
      let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;
      let inFlight = false;

      const send = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      const unsubscribeLock = subscribeWalletLockEvents(user.id, () => close());

      const close = () => {
        if (closed) return;
        closed = true;
        sseSlot.release();
        unsubscribeLock();
        if (timer !== undefined) {
          clearInterval(timer);
          timer = undefined;
        }
        if (lifetimeTimer !== undefined) {
          clearTimeout(lifetimeTimer);
          lifetimeTimer = undefined;
        }
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      closeStream = close;
      if (evicted) {
        close();
        return;
      }

      lifetimeTimer = setTimeout(() => {
        try {
          controller.enqueue(encoder.encode("retry: 3000\nevent: close\ndata: {\"reason\":\"rotate\"}\n\n"));
        } catch {
          // already closed
        }
        close();
      }, STREAM_LIFETIME_MS);

      request.signal.addEventListener("abort", close);


      send("status", {
        step: 3,
        phase: "attesting",
        burnTxHash: txHash,
        burnExplorerUrl: explorerTxUrl(sourceChain, txHash, mode),
      });

      const readyToClaim = (message: string, attestation: string) => {
        send("status", {
          step: 4,
          phase: "ready_to_claim",
          message,
          attestation,
          messageTransmitter: destCfg.isSolana
            ? SOLANA_MESSAGE_TRANSMITTER_V2.toBase58()
            : cctpMessageTransmitterForMode(mode),
          destChainId: destCfg.chain?.id ?? 0,
        });
        close();
      };

      // Ownership check for burns that have no DB row in this account: the CCTP mintRecipient or
      // messageSender must be one of the user's wallets (messageSender is the router contract for
      // router-era burns, so a user's own row is the primary proof, this is the fallback).
      const messageBelongsToUser = async (
        message: string,
      ): Promise<boolean> => {
        if (message.length < 434) return true; // can't decode → don't block, DB row governs
        const wallet = await ensureWallet(db(), user.id, circleWalletProvider, { networkMode: mode });
        const [sourceWallet, destWallet] = await Promise.all([
          sourceChain === "arc"
            ? Promise.resolve({ id: wallet.circleWalletId, address: wallet.address })
            : ensureCircleChainWallet(user.id, wallet.address, circleBlockchainForCctp(sourceChain, mode), mode),
          destChain === "arc"
            ? Promise.resolve({ id: wallet.circleWalletId, address: wallet.address })
            : ensureCircleChainWallet(user.id, wallet.address, circleBlockchainForCctp(destChain, mode), mode),
        ]);
        const mintRecipientBytes32 = `0x${message.slice(370, 434)}`.toLowerCase();
        const messageSenderBytes32 =
          message.length >= 562 ? `0x${message.slice(498, 562)}`.toLowerCase() : null;
        const userBytes32 = new Set<string>([addressToBytes32(wallet.address).toLowerCase()]);
        const addWalletBytes32 = (addr: string, isSol?: boolean) => {
          if (isSol) {
            userBytes32.add(bytesToHex(new PublicKey(addr).toBytes()).toLowerCase());
            userBytes32.add(solanaAddressToUsdcAtaBytes32(addr, mode).toLowerCase());
          } else {
            userBytes32.add(addressToBytes32(addr as Address).toLowerCase());
          }
        };
        if (!sourceWallet || !destWallet) return true;
        addWalletBytes32(sourceWallet.address, sourceCfg.isSolana);
        addWalletBytes32(destWallet.address, destCfg.isSolana);
        void recipient;
        return (
          userBytes32.has(mintRecipientBytes32) ||
          (messageSenderBytes32 !== null && userBytes32.has(messageSenderBytes32))
        );
      };

      const tick = async () => {
        if (closed || inFlight) return;
        inFlight = true;
        try {
          const result = await bridgeStreamTick(
            { autoMint: autoMint === "true" },
            {
              loadRow: async () => {
                const [row] = await db()
                  .select({
                    status: bridgeTransfers.status,
                    mintTxHash: bridgeTransfers.mintTxHash,
                    forwarded: bridgeTransfers.forwarded,
                    isManualClaim: bridgeTransfers.isManualClaim,
                  })
                  .from(bridgeTransfers)
                  .where(
                    and(
                      eq(bridgeTransfers.burnTxHash, txHash),
                      eq(bridgeTransfers.networkMode, mode),
                      eq(bridgeTransfers.userId, user.id),
                    ),
                  )
                  .limit(1);
                return row ?? null;
              },
              fetchMessage: () => fetchIrisV2Message(sourceCfg.domainId, txHash, mode),
              markMinted: async () => {
                const [row] = await db()
                  .select()
                  .from(bridgeTransfers)
                  .where(
                    and(
                      eq(bridgeTransfers.burnTxHash, txHash),
                      eq(bridgeTransfers.networkMode, mode),
                      eq(bridgeTransfers.userId, user.id),
                    ),
                  )
                  .limit(1);
                if (row) {
                  await reconcileBridgeTransfer(row);
                }
              },
              kickSweep: () => {
                after(() => sweepPendingBridgeMints(mode).catch(() => {}));
              },
              // A row scoped to this user is already proof; only check the message when there is none.
              authorized: undefined,
            },
          );

          if (result.type === "minted") {
            if (result.mintTxHash) {
              send("minted", {
                mintTxHash: result.mintTxHash,
                mintExplorerUrl: explorerTxUrl(destChain, result.mintTxHash, mode),
              });
              send("status", {
                step: 5,
                phase: "completed",
                mintTxHash: result.mintTxHash,
                mintExplorerUrl: explorerTxUrl(destChain, result.mintTxHash, mode),
              });
            }
            close();
            return;
          }
          if (result.type === "forwarding") {
            send("status", {
              step: 4,
              phase: "minting",
              forwarded: true,
              statusText: "Circle is completing your transfer",
            });
            return;
          }
          if (result.type === "minting") {
            send("status", { step: 4, phase: "minting" });
            return;
          }
          if (result.type === "ready_to_claim") {
            const authorized = await messageBelongsToUser(result.message);
            if (!authorized) {
              send("status", {
                phase: "error",
                errorMessage: "Bridge transaction does not belong to your Fazer wallet",
              });
              close();
              return;
            }
            readyToClaim(result.message, result.attestation);
            return;
          }
          if (result.type === "unauthorized") {
            send("status", {
              phase: "error",
              errorMessage: "Bridge transaction does not belong to your Fazer wallet",
            });
            close();
            return;
          }
          // "attesting" / "pending": keep polling.
        } catch (err) {
          // Transient failures (Iris, DB, RPC) are logged and the stream keeps polling, a poll
          // loop must never mark a transfer failed.
          log.warn("bridge stream tick failed", {
            burn: txHash,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          inFlight = false;
        }
      };

      await tick();
      const startedAt = Date.now();
      const scheduleNext = () => {
        if (closed) return;
        // Adaptive cadence: fast finality usually lands inside 15s, so poll tightly at
        // first, then drop to a slow lane. Attestations that take minutes no longer burn
        // an Iris fetch plus a DB read every 3s for the whole stream lifetime.
        const delay = Date.now() - startedAt < 15_000 ? 3_000 : 9_000;
        timer = setTimeout(() => {
          void tick().finally(scheduleNext);
        }, delay);
      };
      if (!closed) scheduleNext();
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
