import { authEnv } from "@/lib/auth";
import { answerInteraction, discordPublicKey, verifyDiscordRequest } from "@/lib/discord";
import { apiError, guarded } from "@/lib/http";
import { MAX_WEBHOOK_BODY_BYTES, readBodyCapped } from "@/lib/request-body";

/**
 * Discord's interactions endpoint: the Fazer bot's `/pay`, and the PING Discord sends to check the URL
 * when it's saved. Discord signs every request; anything else gets a 401, which is also how Discord
 * checks that the endpoint verifies at all. The answer only links to the site, so nothing in the
 * request is trusted beyond picking what the link fills in.
 */
async function handlePost(request: Request) {
  const capped = await readBodyCapped(request, MAX_WEBHOOK_BODY_BYTES);
  if (!capped.ok) return apiError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
  const body = capped.text;
  const signed = verifyDiscordRequest({
    publicKey: discordPublicKey(),
    signature: request.headers.get("x-signature-ed25519"),
    timestamp: request.headers.get("x-signature-timestamp"),
    body,
  });
  if (!signed) return apiError(401, "UNAUTHORIZED", "Invalid signature");

  let interaction: unknown;
  try {
    interaction = JSON.parse(body);
  } catch {
    return apiError(400, "BAD_REQUEST", "Invalid interaction");
  }
  if (!interaction || typeof interaction !== "object") return apiError(400, "BAD_REQUEST", "Invalid interaction");
  return Response.json(answerInteraction(interaction, authEnv().BETTER_AUTH_URL));
}

export async function POST(request: Request) {
  return guarded("webhooks/discord", () => handlePost(request));
}
