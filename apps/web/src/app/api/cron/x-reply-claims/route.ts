export const maxDuration = 25;

import { and, eq, sql } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "@/db/client";
import { xClaimMentions } from "@/db/schema";
import { circleRelayRailForMode } from "@/lib/circle";
import { cronAuthorized, runPhase } from "@/lib/cron";
import { claimPolicy, getEscrowEnvironmentConfig } from "@/lib/env";
import { apiError, guarded } from "@/lib/http";
import { claimSignerAccount } from "@/lib/hot-keys";
import { log } from "@/lib/log";
import { NETWORK_MODES, type NetworkMode } from "@/lib/network-mode";
import { runRelayWorker } from "@/lib/relay";
import {
  pollWaitlistClaimMentions,
  readCursor,
  runClaimMentions,
  sendConfirmedClaimReplies,
  X_CLAIM_BACKOFF_CURSOR_NAME,
} from "@/lib/reply-claims";
import { trackingDeps } from "@/lib/services";
import { xBearerToken } from "@/lib/x";
import { botCredentials, fetchXUserById, postXReply, searchXClaimMentions, xBotEnv } from "@/lib/x-bot";

/**
 * The dedicated Claim-with-X-reply worker: polls waitlist-targeted recent search, ingests eligible
 * mentions, settles queued claims, relays them on-chain and posts zero-link confirmations. Kept
 * lightweight enough for a short Vercel cron and safe to run often: every idle path exits before
 * making a single X API call, and a persisted 429 backoff pauses the whole pipeline cleanly.
 */
async function handleGet(request: Request) {
  await connection();
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return apiError(401, "UNAUTHORIZED", "Not authorised");
  }
  const database = db();

  // Fast idle check (one query, zero X API calls): nothing held waiting for replies AND nothing
  // mid-claim means there is nothing to poll, settle or confirm.
  const active = await database.execute<{ busy: boolean }>(sql`
    select
      exists(
        select 1 from "payments"
        where "route" = 'escrow' and "status" = 'held' and "recipient_platform" = 'x'
          and "reply_claim" = true and "claim_password_hash" is null and "is_private" = false
          and "expires_at" > now()
      )
      or exists(
        select 1 from "x_claim_mentions" where "status" in ('pending', 'claiming')
      ) as "busy"
  `);
  if (!active.rows[0]?.busy) return Response.json({ ok: true, idle: true });

  let xClaimBot: {
    bot: { userId: string; username: string };
    bearer: string;
    fetchUser: (userId: string) => ReturnType<typeof fetchXUserById>;
    reply: (inReplyTo: string, text: string) => ReturnType<typeof postXReply>;
  } | null = null;
  try {
    const bot = xBotEnv();
    if (bot) {
      const bearer = xBearerToken();
      const credentials = botCredentials(bot);
      xClaimBot = {
        bot: { userId: bot.X_BOT_USER_ID, username: bot.X_BOT_USERNAME },
        bearer,
        fetchUser: (userId) => fetchXUserById({ userId, bearer }),
        reply: (inReplyTo, text) => postXReply({ credentials, inReplyTo, text }),
      };
    }
  } catch (error) {
    log.error("X claim bot setup failed", { error: error instanceof Error ? error.message : String(error) });
  }
  if (!xClaimBot) return Response.json({ ok: true, skipped: "x_bot_unconfigured" });

  const startTime = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
  const poll = await runPhase(() =>
    pollWaitlistClaimMentions(database, {
      bot: xClaimBot!.bot,
      search: (query, sinceId) => searchXClaimMentions({ query, sinceId, startTime, bearer: xClaimBot!.bearer }),
    }),
  );

  // Replies and relay only run when the shared 429 backoff window has passed.
  const backoffUntil = await readCursor(database, X_CLAIM_BACKOFF_CURSOR_NAME);
  const xBackoffActive = backoffUntil > BigInt(Date.now());

  const modes = {} as Record<NetworkMode, unknown>;
  for (const mode of NETWORK_MODES) {
    let tracking;
    let claimConfig;
    try {
      tracking = trackingDeps(mode);
      const claimSigner = await claimSignerAccount(mode);
      claimConfig = {
        signer: claimSigner,
        escrow: tracking.escrow,
        previousEscrow: tracking.previousEscrow,
        policy: claimPolicy(),
      };
      getEscrowEnvironmentConfig(mode);
    } catch (error) {
      modes[mode] = { ok: true, skipped: error instanceof Error ? error.message : String(error) };
      continue;
    }

    const claimMentions = await runPhase(() =>
      runClaimMentions(database, { networkMode: mode, claim: claimConfig, fetchUser: xClaimBot!.fetchUser }),
    );

    // The relay pass only runs when something actually moved to "claiming" (or was already there):
    // an untouched queue keeps the cron well inside its budget.
    const hasClaiming = await database
      .select({ postId: xClaimMentions.postId })
      .from(xClaimMentions)
      .where(and(eq(xClaimMentions.status, "claiming"), eq(xClaimMentions.networkMode, mode)))
      .limit(1);
    const claimedSomething = claimMentions.ok && "claimed" in claimMentions && (claimMentions.claimed as string[]).length > 0;
    const relay =
      claimedSomething || hasClaiming.length > 0
        ? await runPhase(() => runRelayWorker(database, { rail: circleRelayRailForMode(mode), tracking, networkMode: mode }))
        : null;

    const claimReplies = xBackoffActive
      ? ({ ok: true, skipped: "rate_limited" } as const)
      : await runPhase(() => sendConfirmedClaimReplies(database, { networkMode: mode, reply: xClaimBot!.reply }));

    modes[mode] = { claimMentions, relay, claimReplies };
  }

  return Response.json({ ok: true, poll, modes });
}

export async function GET(request: Request) {
  return guarded("cron/x-reply-claims", () => handleGet(request));
}
