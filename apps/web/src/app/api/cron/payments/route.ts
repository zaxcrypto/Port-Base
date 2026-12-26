export const maxDuration = 60;

import { and, eq, isNotNull, lt } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "@/db/client";
import { chatMessages, payments as paymentsTable } from "@/db/schema";
import { authEnv } from "@/lib/auth";
import { usdcAddressForMode } from "@/lib/chain";
import { circlePaymentRail, circleRelayRailForMode } from "@/lib/circle";
import { cronAuthorized, cronIdle, runPhase, type CronPhase } from "@/lib/cron";
import { claimLinkSecret, claimPolicy, getEscrowEnvironmentConfig } from "@/lib/env";
import { apiError, guarded } from "@/lib/http";
import { sendAlerts, type Alert } from "@/lib/alerts";
import { claimSignerAccount, hotKeyAlerts } from "@/lib/hot-keys";
import { indexEscrow, reconcileEscrow } from "@/lib/indexer";
import { log } from "@/lib/log";
import { NETWORK_MODES, type NetworkMode } from "@/lib/network-mode";
import { pruneExpired } from "@/lib/prune";
import { runRelayWorker } from "@/lib/relay";
import { runClaimMentions, runReplyClaims, sendConfirmedClaimReplies } from "@/lib/reply-claims";
import { escrowChain, trackingDeps } from "@/lib/services";
import { runPaymentWorker } from "@/lib/tracking";
import { sweepPendingBridgeMints } from "@/lib/bridge-sweeper";
import { sweepPendingGatewayRows } from "@/lib/gateway-reconcile";
import { xBearerToken } from "@/lib/x";
import { botCredentials, fetchXUserById, postXReply, xBotEnv } from "@/lib/x-bot";
import { searchXPosts } from "@/lib/x-users";

/**
 * One worker pass per isolated network mode. Circle clients, relayers, escrow contracts, RPCs,
 * indexer cursors and payment rows are all selected from the row's network mode, so a testnet
 * failure or testnet event can never settle against mainnet state.
 */
async function handleGet(request: Request) {
  await connection();
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return apiError(401, "UNAUTHORIZED", "Not authorised");
  }
  const database = db();
  if (await cronIdle(database)) return Response.json({ ok: true, idle: true });

  let xClaimBot: {
    fetchUser: (userId: string) => ReturnType<typeof fetchXUserById>;
    reply: (inReplyTo: string, text: string) => ReturnType<typeof postXReply>;
  } | null = null;
  try {
    const bot = xBotEnv();
    if (bot) {
      const bearer = xBearerToken();
      const credentials = botCredentials(bot);
      xClaimBot = {
        fetchUser: (userId) => fetchXUserById({ userId, bearer }),
        reply: (inReplyTo, text) => postXReply({ credentials, inReplyTo, text }),
      };
    }
  } catch (error) {
    log.error("X claim bot setup failed", { error: error instanceof Error ? error.message : String(error) });
  }

  async function runModePass(mode: NetworkMode) {
    let escrow;
    try {
      escrow = getEscrowEnvironmentConfig(mode);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.warn("skipping unconfigured network mode cron pass", { mode, error: message });
      const skipped = { ok: true as const, skipped: message };
      return {
        payments: skipped,
        claimMentions: skipped,
        replyClaims: skipped,
        relay: skipped,
        claimReplies: null,
        index: skipped,
        reconciliation: skipped,
      };
    }
    const tracking = trackingDeps(mode);
    const relayRail = circleRelayRailForMode(mode);
    // Load claim signer lazily inside claim phases only so a missing/bad signer key never blocks
    // the refund worker, payment worker, indexer, or alerts.
    const loadClaimConfig = async () => ({
      signer: await claimSignerAccount(mode),
      escrow: tracking.escrow,
      previousEscrow: tracking.previousEscrow,
      policy: claimPolicy(),
    });

    const payments = await runPhase(() =>
      runPaymentWorker(database, { rail: circlePaymentRail, tracking, networkMode: mode }),
    );
    const claimMentions = await runPhase(async () =>
      runClaimMentions(database, {
        networkMode: mode,
        claim: await loadClaimConfig(),
        fetchUser: xClaimBot?.fetchUser,
      }),
    );
    const replyClaims: CronPhase<{ checked: number; claimed: string[]; errors: number; skipped?: string }> =
      process.env.ENABLE_LEGACY_X_SEARCH_CLAIMS === "true"
        ? await runPhase(async () =>
            runReplyClaims(database, {
              networkMode: mode,
              search: (query) => searchXPosts(query, xBearerToken()),
              claim: await loadClaimConfig(),
              site: authEnv().BETTER_AUTH_URL,
              claimSecret: claimLinkSecret(),
            }),
          )
        : { ok: true, checked: 0, claimed: [], errors: 0, skipped: "legacy_search_disabled" };
    const relay = await runPhase(() =>
      runRelayWorker(database, { rail: relayRail, tracking, networkMode: mode }),
    );
    const claimReplies = xClaimBot
      ? await runPhase(() => sendConfirmedClaimReplies(database, { networkMode: mode, reply: xClaimBot.reply }))
      : null;

    const chain = escrowChain(mode, tracking.escrow);
    const index = await runPhase(async () => {
      const site = authEnv().BETTER_AUTH_URL;
      // The legacy escrow keeps its own pass from its own deploy block, with previousEscrow unset
      // (its rows are "current" there). The V2 pass carries previousEscrow so legacy rows never
      // double-count as deposits into the new contract.
      const legacyPass =
        tracking.previousEscrow && escrow.legacyDeployBlock !== undefined
          ? await indexEscrow(database, escrowChain(mode, tracking.previousEscrow), {
              networkMode: mode,
              escrow: tracking.previousEscrow,
              previousEscrow: undefined,
              startBlock: escrow.legacyDeployBlock,
              site,
            })
          : null;
      const current = await indexEscrow(database, chain, {
        networkMode: mode,
        escrow: tracking.escrow,
        previousEscrow: tracking.previousEscrow,
        startBlock: escrow.deployBlock,
        site,
      });
      return { legacy: legacyPass, current };
    });
    const reconciliation = await runPhase(() => reconcileEscrow(database, chain, { ...tracking, networkMode: mode }));

    return { payments, claimMentions, replyClaims, relay, claimReplies, index, reconciliation };
  }

  const modePasses = {} as Record<NetworkMode, Awaited<ReturnType<typeof runModePass>>>;
  for (const mode of NETWORK_MODES) modePasses[mode] = await runModePass(mode);
  const pruned = await runPhase(() => pruneExpired(database));
  // Disappearing chat messages: bounded by the chat_messages_expires_at partial index.
  const expiredChat = await runPhase(async () => {
    const deleted = await database
      .delete(chatMessages)
      .where(and(isNotNull(chatMessages.expiresAt), lt(chatMessages.expiresAt, new Date())));
    return { expiredChatMessagesDeleted: deleted.rowCount ?? 0 };
  });
  const combinedPayments = Object.values(modePasses).flatMap((pass) =>
    pass.payments.ok && "stuck" in pass.payments ? pass.payments.stuck : [],
  );
  const alertList: Alert[] = [];
  if (combinedPayments.length > 0) {
    alertList.push({ key: "stuck-payments", text: `${combinedPayments.length} payment(s) pending for over 10 minutes: ${combinedPayments.join(", ")}` });
  }
  for (const [mode, pass] of Object.entries(modePasses)) {
    if (!pass.reconciliation.ok || !("orphanDeposits" in pass.reconciliation)) continue;
    const r = pass.reconciliation;
    if (r.orphanDeposits.length > 0) {
      alertList.push({ key: `orphan-deposits:${mode}`, text: `${mode} escrow deposits no payment accounts for: ${r.orphanDeposits.join(", ")}` });
    }
    if (!r.balance.ok) {
      const b = r.balance;
      const usdcAddr = usdcAddressForMode(mode as NetworkMode).toLowerCase();
      const usdcAsset = r.assets?.find((a) => a.token === usdcAddr);
      if (usdcAsset?.error) {
        // Mirror non-USDC handling: an RPC read error on an empty bucket (0 held, 0 pending) is
        // logged as a warning rather than emitting a misleading "holds 0; expects 0 to 0" alert.
        if (b.held + b.pending > 0n) {
          alertList.push({
            key: `escrow-balance:${mode}`,
            text: `${mode} escrow USDC cannot be read on-chain (${usdcAsset.error.slice(0, 120)}); the database expects ${b.held} held + ${b.pending} pending`,
          });
        } else {
          log.warn("escrow USDC balance read failed on empty bucket", {
            mode,
            error: usdcAsset.error.slice(0, 160),
          });
        }
      } else {
        alertList.push({
          key: `escrow-balance:${mode}`,
          text: `${mode} escrow holds ${b.onChain} units; the database expects ${b.held} to ${b.held + b.pending}`,
        });
      }
    }
    for (const a of r.assets ?? []) {
      if (a.token === usdcAddressForMode(mode as NetworkMode).toLowerCase()) continue;
      // Rows with nothing held or pending have nothing at stake: the failure stays in the pass
      // report for a person to read, but nobody needs waking up over an empty bucket.
      if (!a.ok && a.held + a.pending > 0n) {
        alertList.push({
          key: `escrow-asset:${mode}:${a.token}`,
          text: a.error
            ? `${mode} escrow asset ${a.token} cannot be read on-chain (${a.error.slice(0, 120)}); the database expects ${a.held} held + ${a.pending} pending`
            : `${mode} escrow holds ${a.onChain} units of ${a.token}${a.heldTotal !== null ? ` (contract heldTotal ${a.heldTotal})` : ""}; the database expects ${a.held} to ${a.held + a.pending}`,
        });
      }
    }
  }
  // Overdue escrow refund alert (#121): warn operators if any held deposit is >15m past expiry.
  const overdueCutoff = new Date(Date.now() - 15 * 60 * 1000);
  for (const mode of NETWORK_MODES) {
    try {
      const overdueRows = await database
        .select({ id: paymentsTable.id, escrowDepositId: paymentsTable.escrowDepositId })
        .from(paymentsTable)
        .where(
          and(
            eq(paymentsTable.networkMode, mode),
            eq(paymentsTable.status, "held"),
            isNotNull(paymentsTable.expiresAt),
            lt(paymentsTable.expiresAt, overdueCutoff),
          ),
        )
        .limit(20);
      if (overdueRows.length > 0) {
        const summary = overdueRows
          .map((row) => (row.escrowDepositId ? `${row.id}(deposit #${row.escrowDepositId})` : row.id))
          .join(", ");
        alertList.push({
          key: `overdue-refunds:${mode}`,
          text: `${overdueRows.length} ${mode} escrow deposit(s) overdue for refund by >15m: ${summary}`,
        });
      }
    } catch (error) {
      log.warn("overdue refund alert query failed", {
        mode,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  // Hot key drift alerts (opt-in env thresholds; mainnet only). Never fails the cron.
  try {
    alertList.push(...(await hotKeyAlerts(database, "mainnet")));
  } catch (error) {
    log.warn("hot key alerts failed", { error: error instanceof Error ? error.message : String(error) });
  }
  const alerts = await runPhase(() =>
    sendAlerts(database, alertList, { webhookUrl: process.env.ALERT_WEBHOOK_URL }).then(() => ({})),
  );

  const bridgeSweeps: Record<string, CronPhase<Awaited<ReturnType<typeof sweepPendingBridgeMints>>>> = {};
  const gatewaySweeps: Record<string, CronPhase<Awaited<ReturnType<typeof sweepPendingGatewayRows>>>> = {};
  for (const mode of NETWORK_MODES) {
    bridgeSweeps[mode] = await runPhase(() => sweepPendingBridgeMints(mode));
    gatewaySweeps[mode] = await runPhase(() => sweepPendingGatewayRows(database, mode));
  }

  const phases = { modes: modePasses, bridgeSweeps, gatewaySweeps, pruned, expiredChat, alerts };
  const flatPhases = Object.values(modePasses).flatMap((pass) => Object.values(pass));
  for (const result of flatPhases) {
    if (result && typeof result === "object" && "ok" in result && !result.ok) {
      log.error("cron pass phase failed", { error: "error" in result ? result.error : "unknown" });
    }
  }
  const body = JSON.stringify(
    { ok: flatPhases.every((phase) => !phase || phase.ok) && pruned.ok && expiredChat.ok && alerts.ok, ...phases },
    (_key, value) => (typeof value === "bigint" ? value.toString() : value),
  );
  return new Response(body, { headers: { "content-type": "application/json" } });
}

export async function GET(request: Request) {
  return guarded("cron/payments", () => handleGet(request));
}
