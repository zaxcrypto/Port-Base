import { connection } from "next/server";
import { db } from "@/db/client";
import { chatCallEndRequest, type ChatCallResponse } from "@/lib/api/contract";
import { isUuid } from "@/lib/uuid";
import { endCall } from "@/lib/chat-calls";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { callDto, callErrorResponse, callsUnavailableInMock } from "../../shared";

/** POST /api/chat/calls/[id]/end, either participant ends the call (`{ reason?: "timeout"|"hangup"|"failed" }`). */
async function handlePost(request: Request, ctx: RouteContext<"/api/chat/calls/[id]/end">) {
  await connection();
  const mock = callsUnavailableInMock();
  if (mock) return mock;
  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`chat-call:${user.id}`, 30);
  if (limited) return limited;

  const parsed = chatCallEndRequest.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return badRequest(parsed.error);

  const { id } = await ctx.params;
  const result = await endCall(db(), {
    userId: user.id,
    callId: id,
    reason: parsed.data.reason,
    detail: parsed.data.detail,
  });
  if (!result.ok) return callErrorResponse(result);
  return Response.json({ call: callDto(result.value) } satisfies ChatCallResponse);
}

export async function POST(request: Request, ctx: RouteContext<"/api/chat/calls/[id]/end">) {
  if (!isUuid((await ctx.params).id)) {
    return apiError(400, "BAD_REQUEST", "Invalid call ID");
  }
  return guarded("chat/calls:end", () => handlePost(request, ctx));
}
