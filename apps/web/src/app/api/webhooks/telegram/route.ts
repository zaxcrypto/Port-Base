import { db } from "@/db/client";
import { authEnv } from "@/lib/auth";
import { apiError, guarded } from "@/lib/http";
import { log } from "@/lib/log";
import { MAX_WEBHOOK_BODY_BYTES, readBodyCapped } from "@/lib/request-body";
import { telegramBotEnv, verifyTelegramRequest, type TelegramUpdate } from "@/lib/telegram";
import { handleTelegramWebhookUpdate } from "@/lib/telegram-bot";

/**
 * The Telegram bot's webhook: handles `message` (group `/send`, `/pay`, and private DM `/claim`,
 * `/start`, `/balance`, `/history`, `/link`, `/help`) and `callback_query` (inline DM claim buttons).
 * Verifies `X-Telegram-Bot-Api-Secret-Token`, deduplicates by `update_id`, and always answers 200
 * after validation so Telegram doesn't infinitely retry handled updates.
 */
async function handlePost(request: Request) {
  const env = telegramBotEnv();
  if (!verifyTelegramRequest(env.TELEGRAM_WEBHOOK_SECRET, request.headers.get("x-telegram-bot-api-secret-token"))) {
    return apiError(401, "UNAUTHORIZED", "Invalid secret token");
  }
  const capped = await readBodyCapped(request, MAX_WEBHOOK_BODY_BYTES);
  if (!capped.ok) return apiError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
  const update = (() => {
    try {
      return JSON.parse(capped.text) as TelegramUpdate;
    } catch {
      return null;
    }
  })();
  if (!update || typeof update !== "object") return apiError(400, "BAD_REQUEST", "Invalid update");

  try {
    await handleTelegramWebhookUpdate(
      {
        db: db(),
        botToken: env.TELEGRAM_BOT_TOKEN,
        botUsername: env.TELEGRAM_BOT_USERNAME,
        site: authEnv().BETTER_AUTH_URL,
      },
      update,
    );
  } catch (error) {
    log.error("telegram webhook processing failed", {
      updateId: typeof update.update_id === "number" ? update.update_id : undefined,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return new Response(null, { status: 200 });
}

export async function POST(request: Request) {
  return guarded("webhooks/telegram", () => handlePost(request));
}
