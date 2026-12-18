import { connection } from "next/server";
import { db } from "@/db/client";
import type { ChatCallSignalsResponse } from "@/lib/api/contract";
import { listSignals } from "@/lib/chat-calls";
import { isUuid } from "@/lib/uuid";
import { apiError, guarded } from "@/lib/http";
import { limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { callErrorResponse, callsUnavailableInMock } from "../../shared";

/** GET /api/chat/calls/[id]/signals?after=<id>, signals addressed to the caller, oldest first. */
async function handleGet(request: Request, ctx: RouteContext<"/api/chat/calls/[id]/signals">) {
  await connection();
  const mock = callsUnavailableInMock();
  if (mock) return mock;
  const user = await requireUser();
  if (user instanceof Response) return user;
  const limited = await limitRequest(`chat-call-signals:${user.id}`, 120);
  if (limited) return limited;

  const raw = new URL(request.url).searchParams.get("after");
  const afterId = raw ? Number.parseInt(raw, 10) : undefined;
  if (raw && (!Number.isSafeInteger(afterId) || (afterId as number) < 0)) {
    return apiError(400, "BAD_REQUEST", "Invalid signal cursor");
  }

  const { id } = await ctx.params;
  const result = await listSignals(db(), { userId: user.id, callId: id, afterId });
  if (!result.ok) return callErrorResponse(result);
  return Response.json({
    signals: result.value.map((s) => ({
      id: s.id,
      callId: s.callId,
      fromUserId: s.fromUserId,
      kind: s.kind,
      ciphertext: s.ciphertext,
      iv: s.iv,
      createdAt: s.createdAt.toISOString(),
    })),
  } satisfies ChatCallSignalsResponse);
}

export async function GET(request: Request, ctx: RouteContext<"/api/chat/calls/[id]/signals">) {
  if (!isUuid((await ctx.params).id)) {
    return apiError(400, "BAD_REQUEST", "Invalid call ID");
  }
  return guarded("chat/calls:signals", () => handleGet(request, ctx));
}
