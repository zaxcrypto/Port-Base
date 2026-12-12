import type { CallError, CallRow } from "@/lib/chat-calls";
import { callInfo } from "@/lib/chat-calls";
import { apiError } from "@/lib/http";
import { mockMode } from "@/lib/api/mocks";

/** Maps a chat-calls result union to an API response: { error: { code, message } } on failure. */
export function callErrorResponse(err: CallError): Response {
  return apiError(err.status, err.code, err.message);
}

export function callDto(call: CallRow) {
  return {
    ...callInfo(call),
    conversationId: call.conversationId,
    callerKeyVersion: call.callerKeyVersion,
    calleeKeyVersion: call.calleeKeyVersion,
    createdAt: call.createdAt.toISOString(),
    answeredAt: call.answeredAt?.toISOString() ?? null,
    connectedAt: call.connectedAt?.toISOString() ?? null,
  };
}

/** Chat calls are real sessions between two browsers; mock mode has no peer, so they fail closed. */
export function callsUnavailableInMock(): Response | null {
  if (!mockMode()) return null;
  return apiError(503, "SERVICE_UNAVAILABLE", "Calls are unavailable in mock mode");
}
