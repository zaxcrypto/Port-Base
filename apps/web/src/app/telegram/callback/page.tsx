"use client";

import { useEffect } from "react";

/**
 * Relay page for Telegram Login Widget redirects.
 * Telegram returns `#tgAuthResult=<base64>` in the URL hash fragment (which browsers don't send to
 * server routes), so this page reads the fragment and immediately hands it + `state` to the server
 * callback `/api/oauth/telegram/callback` where the `HttpOnly` flow cookie & HMAC-SHA256 are verified.
 */
export default function TelegramCallbackRelayPage() {
  useEffect(() => {
    const search = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const target = new URL("/api/oauth/telegram/callback", window.location.origin);

    const state = search.get("state");
    if (state) target.searchParams.set("state", state);

    const tgAuthResult = hash.get("tgAuthResult") ?? search.get("tgAuthResult");
    if (tgAuthResult) {
      target.searchParams.set("tgAuthResult", tgAuthResult);
    } else if (search.get("code")) {
      target.searchParams.set("code", search.get("code")!);
    } else {
      target.searchParams.set("error", search.get("error") ?? "access_denied");
    }

    window.location.replace(target.toString());
  }, []);

  return (
    <main className="min-h-dvh flex items-center justify-center p-6 text-sm text-muted-foreground">
      Completing Telegram sign-in…
    </main>
  );
}
