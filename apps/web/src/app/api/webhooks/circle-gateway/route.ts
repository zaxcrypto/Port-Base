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

/** Mainnet Circle Gateway notifications. Testnet signatures and chains are rejected before mutation. */
export async function POST(request: Request) {
  return circleWebhookPost(request, "mainnet", "gateway", "webhooks/circle-gateway");
}
