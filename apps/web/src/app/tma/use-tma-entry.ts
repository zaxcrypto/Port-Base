"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect } from "react";
import { useSession } from "@/components/session";
import { useTelegramWebApp } from "@/lib/telegram-context";

export function useTmaEntry() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { isTma, authReady, webApp } = useTelegramWebApp();
  const { session } = useSession();
  const query = searchParams.toString();
  const next = `${pathname}${query ? `?${query}` : ""}`;

  const signedIn = session.status === "signed-in";
  const setupComplete = signedIn && session.security.password && session.profile !== null;

  useEffect(() => {
    if (!isTma || !authReady || session.status === "loading" || signedIn) return;
    router.replace(`/sign-in?next=${encodeURIComponent(next)}`);
  }, [isTma, authReady, session.status, signedIn, next, router]);

  useEffect(() => {
    if (!isTma || !signedIn || setupComplete) return;
    router.replace(`/setup?next=${encodeURIComponent(next)}`);
  }, [isTma, signedIn, setupComplete, next, router]);

  const close = useCallback(() => {
    if (webApp?.close) {
      webApp.close();
      return;
    }
    router.replace("/wallet");
  }, [webApp, router]);

  return {
    isTma,
    webApp,
    ready: Boolean(isTma && setupComplete),
    waiting: Boolean(isTma && (!authReady || session.status === "loading" || (signedIn && !setupComplete))),
    close,
  };
}
