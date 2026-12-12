import { circleWebhookGet, circleWebhookHead, circleWebhookOptions, circleWebhookPost } from "@/lib/circle-webhook-routing";

export function HEAD() {
  return circleWebhookHead();
}

export function GET() {
  return circleWebhookGet();
}

export function OPTIONS() {
  return circleWebhookOptions();
}

/** Testnet Circle Gateway notifications. Mainnet signatures and chains are rejected before mutation. */
export async function POST(request: Request) {
  return circleWebhookPost(request, "testnet", "gateway", "webhooks/circle-gateway-testnet");
}
