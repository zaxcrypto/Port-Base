import { connection } from "next/server";
import { db } from "@/db/client";
import { isAdminUser } from "@/lib/admin";
import type { ChatCallActiveResponse } from "@/lib/api/contract";
import { getActiveCall } from "@/lib/chat-calls";
import { getOrDefaultChatSettings, hydrateChatPeers } from "@/lib/chat-server";
import { apiError, guarded } from "@/lib/http";
import { respondWithEtag } from "@/lib/etag";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { getRuntimeConfig, isCallAccessAllowed } from "@/lib/runtime-config";
import { coalesceInFlight } from "@/lib/server-coalesce";
import { requireUser } from "@/lib/session";
import { callDto, callsUnavailableInMock } from "../shared";

export const maxDuration = 10;

/**
 * GET /api/chat/calls/active, the user's live call (ringing or accepted) with the peer hydrated,
 * so a reloaded page can resume the call UI instead of losing the session.
 */
async function handleGet(request: Request) {
  await connection();
  const mock = callsUnavailableInMock();
  if (mock) return mock;
  const ip = clientIp(request.headers as Headers);
  const user = await requireUser();
  if (user instanceof Response) {
    const unauthLimited = await limitRequest(`chat-call-read:unauth:ip:${ip}`, 60);
    return unauthLimited ?? user;
  }
  // When voice calls are paused for this user under runtime config, short-circuit immediately
  // without spending DB reads or rate-limit writes on an empty call ledger.
  const runtimeConfig = await getRuntimeConfig(db());
  if (!isCallAccessAllowed(runtimeConfig, isAdminUser(user))) {
    return respondWithEtag(request, { call: null, peer: null } satisfies ChatCallActiveResponse);
  }
  // Check verified session user bucket first so one abusive account cannot starve shared-NAT peers.
  const userLimited = await limitRequest(`chat-call-read:u:${user.id}`, 60);
  if (userLimited) return userLimited;
  const ipLimited = await limitRequest(`chat-call-read:ip:${ip}`, 600);
  if (ipLimited) return ipLimited;

  const payload = await coalesceInFlight(`chat-call-active:${user.id}`, async () => {
    const database = db();
    const call = await getActiveCall(database, user.id);
    if (!call) {
      return { kind: "ok" as const, body: { call: null, peer: null } satisfies ChatCallActiveResponse };
    }
    if (call.callerId !== user.id && call.calleeId !== user.id) {
      return { kind: "forbidden" as const };
    }
    const peerId = call.callerId === user.id ? call.calleeId : call.callerId;
    const mySettings = await getOrDefaultChatSettings(database, user.id);
    const peers = await hydrateChatPeers(database, [peerId], mySettings.showOnlineStatus);
    const peer = peers.get(peerId);
    return {
      kind: "ok" as const,
      body: {
        call: callDto(call),
        peer: peer
          ? {
              id: peer.id,
              name: peer.isVerified ? peer.handle : peer.name,
              handle: peer.handle,
              avatar: peer.avatar,
              isOnline: peer.isOnline,
              activeKeyVersion: peer.activeKeyVersion,
              publicKeys: peer.publicKeys as unknown as Record<string, Record<string, unknown>>,
            }
          : null,
      } satisfies ChatCallActiveResponse,
    };
  });
  if (payload.kind === "forbidden") {
    return apiError(403, "UNAUTHORIZED", "Not a participant of this call");
  }
  return respondWithEtag(request, payload.body);
}

export async function GET(request: Request) {
  return guarded("chat/calls:active", () => handleGet(request));
}
