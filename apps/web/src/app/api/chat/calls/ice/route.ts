import { connection } from "next/server";
import type { ChatCallIceResponse } from "@/lib/api/contract";
import { apiError, guarded } from "@/lib/http";
import { cloudflareTurnEnv } from "@/lib/env";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";
import { callsUnavailableInMock } from "../shared";

type FetchLike = typeof fetch;

interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
  [key: string]: unknown;
}

/**
 * Fetches fresh TURN credentials from Cloudflare Calls. Fails closed: without
 * CLOUDFLARE_TURN_KEY_ID/CLOUDFLARE_TURN_API_TOKEN there is no ICE config at all, since a
 * STUN-only peer connection on restrictive NATs would silently flap.
 */
export async function fetchIceServers(fetchImpl: FetchLike = fetch): Promise<{ iceServers: IceServer[] }> {
  let keyId: string;
  let token: string;
  try {
    ({ CLOUDFLARE_TURN_KEY_ID: keyId, CLOUDFLARE_TURN_API_TOKEN: token } = cloudflareTurnEnv());
  } catch {
    throw new Error("MISSING_TURN_ENV");
  }

  const response = await fetchImpl(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate-ice-servers`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ttl: 3600 }),
    },
  );
  if (!response.ok) throw new Error(`TURN_CREDENTIALS_FAILED:${response.status}`);
  const body = (await response.json()) as { iceServers?: IceServer[] };
  const servers = Array.isArray(body.iceServers) ? body.iceServers : [];

  // UDP/53 servers confuse NATs that answer DNS themselves; drop any url that pins port 53.
  const filtered = servers
    .map((server) => {
      const urls = (Array.isArray(server.urls) ? server.urls : [server.urls]).filter((url) => !url.includes(":53"));
      return { ...server, urls: urls.length === 1 ? urls[0] : urls };
    })
    .filter((server) => server.urls.length > 0);
  return { iceServers: filtered };
}

/** GET /api/chat/calls/ice, fresh, short-lived ICE servers for RTCPeerConnection. */
async function handleGet(request: Request) {
  await connection();
  const mock = callsUnavailableInMock();
  if (mock) return mock;
  const ip = clientIp(request.headers as Headers);
  const user = await requireUser();
  if (user instanceof Response) {
    const unauthLimited = await limitRequest(`chat-call-ice:unauth:ip:${ip}`, 30);
    return unauthLimited ?? user;
  }
  // Check verified session user bucket first so one abusive account cannot starve shared-NAT peers.
  const userLimited = await limitRequest(`chat-call-ice:u:${user.id}`, 30);
  if (userLimited) return userLimited;
  const ipLimited = await limitRequest(`chat-call-ice:ip:${ip}`, 300);
  if (ipLimited) return ipLimited;

  try {
    const { iceServers } = await fetchIceServers();
    return Response.json({ iceServers } satisfies ChatCallIceResponse, {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "MISSING_TURN_ENV") {
      return apiError(503, "SERVICE_UNAVAILABLE", "Calls are unavailable");
    }
    return apiError(503, "SERVICE_UNAVAILABLE", "Could not reach the TURN service");
  }
}

export async function GET(request: Request) {
  return guarded("chat/calls:ice", () => handleGet(request));
}
