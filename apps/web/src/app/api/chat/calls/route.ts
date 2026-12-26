import { connection } from "next/server";
import { db } from "@/db/client";
import { isAdminUser } from "@/lib/admin";
import { chatCallStartRequest, type ChatCallResponse } from "@/lib/api/contract";
import { isUserOnline } from "@/lib/chat-events";
import { startCall } from "@/lib/chat-calls";
import { apiError, badRequest, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { getRuntimeConfig, isCallAccessAllowed } from "@/lib/runtime-config";
import { requireUser } from "@/lib/session";
import { callDto, callErrorResponse, callsUnavailableInMock } from "./shared";

/** POST /api/chat/calls, starts a ringing call in a conversation the caller participates in. */
async function handlePost(request: Request) {
  await connection();
  const mock = callsUnavailableInMock();
  if (mock) return mock;
  const ip = clientIp(request.headers as Headers);
  const user = await requireUser();
  if (user instanceof Response) {
    const unauthLimited = await limitRequest(`chat-call:unauth:ip:${ip}`, 20);
    return unauthLimited ?? user;
  }
  // Check verified session user bucket first so one abusive caller cannot exhaust the shared-NAT IP ceiling.
  const userLimited = await limitRequest(`chat-call:u:${user.id}`, 20);
  if (userLimited) return userLimited;
  const ipLimited = await limitRequest(`chat-call:ip:${ip}`, 200);
  if (ipLimited) return ipLimited;

  const runtimeConfig = await getRuntimeConfig(db());
  if (!isCallAccessAllowed(runtimeConfig, isAdminUser(user))) {
    return apiError(403, "FORBIDDEN", "Voice calls are coming soon.");
  }

  const parsed = chatCallStartRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);

  const result = await startCall(db(), {
    userId: user.id,
    conversationId: parsed.data.conversationId,
    callerKeyVersion: parsed.data.callerKeyVersion,
    calleeKeyVersion: parsed.data.calleeKeyVersion,
  });
  if (!result.ok) return callErrorResponse(result);
  return Response.json(
    { call: callDto(result.value), calleeOnline: isUserOnline(result.value.calleeId) } satisfies ChatCallResponse,
    { status: 201 },
  );
}

export async function POST(request: Request) {
  return guarded("chat/calls:create", () => handlePost(request));
}
