import { after, connection } from "next/server";
import { db } from "@/db/client";
import type { ChatCallResponse } from "@/lib/api/contract";
import { acceptCall } from "@/lib/chat-calls";
import { isUuid } from "@/lib/uuid";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { callDto, callErrorResponse, callsUnavailableInMock } from "../../shared";

/** POST /api/chat/calls/[id]/accept, the callee picks up a ringing call. */
async function handlePost(_request: Request, ctx: RouteContext<"/api/chat/calls/[id]/accept">) {
  await connection();
  const mock = callsUnavailableInMock();
  if (mock) return mock;
  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`chat-call:${user.id}`, 30);
  if (limited) return limited;

  const { id } = await ctx.params;
  const result = await acceptCall(db(), { userId: user.id, callId: id, defer: after });
  if (!result.ok) return callErrorResponse(result);
  return Response.json({ call: callDto(result.value) } satisfies ChatCallResponse);
}

export async function POST(request: Request, ctx: RouteContext<"/api/chat/calls/[id]/accept">) {
  if (!isUuid((await ctx.params).id)) {
    return apiError(400, "BAD_REQUEST", "Invalid call ID");
  }
  return guarded("chat/calls:accept", () => handlePost(request, ctx));
}
