import { connection } from "next/server";
import { db } from "@/db/client";
import { chatCallSignalRequest, type ChatCallSignalResponse } from "@/lib/api/contract";
import { isUuid } from "@/lib/uuid";
import { addSignal } from "@/lib/chat-calls";
import { apiError, badRequest, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { callErrorResponse, callsUnavailableInMock } from "../../shared";

/** POST /api/chat/calls/[id]/signal, stores an E2EE-encrypted WebRTC signal for the peer. */
async function handlePost(request: Request, ctx: RouteContext<"/api/chat/calls/[id]/signal">) {
  await connection();
  const mock = callsUnavailableInMock();
  if (mock) return mock;
  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`chat-call-signal:${user.id}`, 120);
  if (limited) return limited;

  const parsed = chatCallSignalRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);

  const { id } = await ctx.params;
  const result = await addSignal(db(), { userId: user.id, callId: id, ...parsed.data });
  if (!result.ok) return callErrorResponse(result);
  const s = result.value;
  return Response.json(
    {
      signal: {
        id: s.id,
        callId: s.callId,
        fromUserId: s.fromUserId,
        kind: s.kind,
        ciphertext: s.ciphertext,
        iv: s.iv,
        createdAt: s.createdAt.toISOString(),
      },
    } satisfies ChatCallSignalResponse,
    { status: 201 },
  );
}

export async function POST(request: Request, ctx: RouteContext<"/api/chat/calls/[id]/signal">) {
  if (!isUuid((await ctx.params).id)) {
    return apiError(400, "BAD_REQUEST", "Invalid call ID");
  }
  return guarded("chat/calls:signal", () => handlePost(request, ctx));
}
