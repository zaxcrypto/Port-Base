import { handleCircleWebhookPost, type CircleWebhookKind } from "./circle-webhook-handler";
import { guarded } from "./http";
import type { NetworkMode } from "./network-mode";

export const WEBHOOK_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-circle-signature, x-circle-key-id",
};

/** Circle checks the endpoint with HEAD (or GET/OPTIONS from Circle Console) when a subscription is created. */
export function circleWebhookHead() {
  return new Response(null, { status: 200, headers: WEBHOOK_CORS_HEADERS });
}

export function circleWebhookGet() {
  return Response.json({ ok: true }, { headers: WEBHOOK_CORS_HEADERS });
}

export function circleWebhookOptions() {
  return new Response(null, { status: 204, headers: WEBHOOK_CORS_HEADERS });
}

export function circleWebhookPost(request: Request, mode: NetworkMode, kind: CircleWebhookKind, routeName: string) {
  return guarded(routeName, () => handleCircleWebhookPost(request, mode, kind));
}
