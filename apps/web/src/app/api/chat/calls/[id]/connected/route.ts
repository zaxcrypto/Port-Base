import { connection } from "next/server";
import { db } from "@/db/client";
import type { ChatCallConnectedResponse } from "@/lib/api/contract";
import { markCallConnected } from "@/lib/chat-calls";
import { isUuid } from "@/lib/uuid";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { callErrorResponse, callsUnavailableInMock } from "../../shared";

/** POST /api/chat/calls/[id]/connected, a peer reports its PeerConnection reached "connected". */
async function handlePost(_request: Request, ctx: RouteContext<"/api/chat/calls/[id]/connected">) {
  await connection();
  const mock = callsUnavailableInMock();
  if (mock) return mock;
  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`chat-call:${user.id}`, 30);
  if (limited) return limited;

  const { id } = await ctx.params;
  const result = await markCallConnected(db(), { userId: user.id, callId: id });
  if (!result.ok) return callErrorResponse(result);
  return Response.json({
    connectedAt: result.value.connectedAt?.toISOString() ?? null,
    serverNow: new Date().toISOString(),
  } satisfies ChatCallConnectedResponse);
}

export async function POST(request: Request, ctx: RouteContext<"/api/chat/calls/[id]/connected">) {
  if (!isUuid((await ctx.params).id)) {
    return apiError(400, "BAD_REQUEST", "Invalid call ID");
  }
  return guarded("chat/calls:connected", () => handlePost(request, ctx));
}
