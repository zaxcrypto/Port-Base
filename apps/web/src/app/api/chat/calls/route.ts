import { connection } from "next/server";
import { db } from "@/db/client";
import { chatCallStartRequest, type ChatCallResponse } from "@/lib/api/contract";
import { isUserOnline } from "@/lib/chat-events";
import { startCall } from "@/lib/chat-calls";
import { badRequest, guarded } from "@/lib/http";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { callDto, callErrorResponse, callsUnavailableInMock } from "./shared";

/** POST /api/chat/calls, starts a ringing call in a conversation the caller participates in. */
async function handlePost(request: Request) {
  await connection();
  const mock = callsUnavailableInMock();
  if (mock) return mock;
  // Rate-limit and auth run concurrently, the failure order stays the same.
  const [limited, user] = await Promise.all([
    limitRequest(`chat-call:${clientIp(request.headers as Headers)}`, 20),
    requireUser(),
  ]);
  if (limited) return limited;
  if (user instanceof Response) return user;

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
