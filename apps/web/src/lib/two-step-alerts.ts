import type { Database } from "@/db/client";
import { renderTwoStepSecurityAlertEmail } from "./email-templates";
import { log } from "./log";
import { notifySafe } from "./notifications";
import { sendMessageBody, telegramSendMessage } from "./telegram";

/**
 * Mandatory security alerts for Two-Step Verification events, fanning out to every channel the
 * account owner actually watches: in-app notification, account email, and the bound Telegram
 * account through the bot. All best-effort - a channel being down never blocks the security change
 * itself, and failures land in the structured log only.
 */

export type TwoStepAlertEvent =
  | "enabled"
  | "disabled"
  | "password_changed"
  | "password_reset"
  | "telegram_relinked"
  | "backup_code_regenerated";

const EVENT_COPY: Record<TwoStepAlertEvent, { title: string; detail: string }> = {
  enabled: {
    title: "Two-Step Verification Enabled",
    detail:
      "Two-Step Verification was just enabled on your Fazer account. Every sign-in now requires your login password in addition to your email or Google sign-in.",
  },
  disabled: {
    title: "Two-Step Verification Disabled",
    detail: "Two-Step Verification was just disabled on your Fazer account. Sign-ins no longer require your login password.",
  },
  password_changed: {
    title: "Two-Step Verification Password Changed",
    detail: "Your Fazer Two-Step Verification login password was just changed.",
  },
  password_reset: {
    title: "Two-Step Verification Password Reset",
    detail: "Your Fazer Two-Step Verification login password was just reset through account recovery, and a new backup recovery code was generated.",
  },
  telegram_relinked: {
    title: "Two-Step Verification Telegram Re-Linked",
    detail: "The Telegram account used for your Fazer Two-Step Verification recovery was just changed.",
  },
  backup_code_regenerated: {
    title: "Two-Step Verification Backup Code Regenerated",
    detail: "Your Fazer Two-Step Verification backup recovery code was just regenerated. Any previously saved code no longer works.",
  },
};

const DEFAULT_FROM = "Fazer <login@fazer.pro>";

/** The email half of a 2SV security alert, through Resend. Never throws. */
export async function sendTwoStepAlertEmail(p: {
  email: string;
  event: TwoStepAlertEvent;
  cooldown?: boolean;
  env?: { RESEND_API_KEY?: string; EMAIL_FROM?: string };
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const env = p.env ?? { RESEND_API_KEY: process.env.RESEND_API_KEY, EMAIL_FROM: process.env.EMAIL_FROM };
  if (!env.RESEND_API_KEY || !p.email) return false;
  const copy = EVENT_COPY[p.event];
  const rendered = renderTwoStepSecurityAlertEmail({ event: copy.title, detail: copy.detail, cooldown: p.cooldown === true });
  const fetchImpl = p.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
    signal: AbortSignal.timeout(10_000),
      method: "POST",
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || DEFAULT_FROM,
        to: [p.email],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      }),
    });
    await res.text().catch(() => "");
    if (!res.ok) {
      log.error("Resend refused the 2SV security alert email", { status: res.status, event: p.event });
      return false;
    }
    return true;
  } catch (err) {
    log.error("Failed to send the 2SV security alert email", {
      event: p.event,
      reason: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/** The Telegram half of a 2SV security alert, delivered by the bot to the bound account. Never throws. */
export async function sendTwoStepTelegramAlert(p: {
  botToken: string;
  telegramUserId: string;
  event: TwoStepAlertEvent;
  cooldown?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const copy = EVENT_COPY[p.event];
  const lines = [
    `🔐 ${copy.title}`,
    "",
    copy.detail,
    ...(p.cooldown
      ? [
          "",
          "⚠️ Outbound transfers and external bridges are paused for 24 hours. Moving funds between your own Fazer wallets and claiming incoming payments remain available.",
        ]
      : []),
    "",
    "If this wasn't you, open Fazer → Settings → Login Protection immediately.",
  ];
  try {
    const result = await telegramSendMessage(p.botToken, sendMessageBody(p.telegramUserId, lines.join("\n")), p.fetchImpl ?? fetch);
    if (!result.sent) {
      log.error("Telegram refused the 2SV security alert", { status: result.status, event: p.event });
    }
    return result.sent;
  } catch (err) {
    log.error("Failed to send the 2SV Telegram alert", {
      event: p.event,
      reason: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * All three channels at once. `dedupeKey` makes the in-app copy idempotent; email and Telegram are
 * fire-and-forget so a slow mailer never stretches the request that triggered the alert.
 */
export async function alertTwoStepEvent(
  database: Database,
  p: {
    userId: string;
    email?: string | null;
    telegramUserId?: string | null;
    botToken?: string | null;
    event: TwoStepAlertEvent;
    cooldown?: boolean;
    fetchImpl?: typeof fetch;
  },
): Promise<void> {
  const copy = EVENT_COPY[p.event];
  await notifySafe(database, {
    userId: p.userId,
    type: "security",
    title: copy.title,
    body: copy.detail,
    dedupeKey: `security:2sv:${p.event}:${p.userId}:${Date.now()}`,
  });
  const sends: Promise<unknown>[] = [];
  if (p.email) sends.push(sendTwoStepAlertEmail({ email: p.email, event: p.event, cooldown: p.cooldown, fetchImpl: p.fetchImpl }));
  if (p.telegramUserId && p.botToken) {
    sends.push(
      sendTwoStepTelegramAlert({ botToken: p.botToken, telegramUserId: p.telegramUserId, event: p.event, cooldown: p.cooldown, fetchImpl: p.fetchImpl }),
    );
  }
  await Promise.allSettled(sends);
}
