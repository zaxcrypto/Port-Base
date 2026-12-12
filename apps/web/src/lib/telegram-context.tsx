"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "@/components/session";
import { isLandingDemoPath } from "@/features/landing-demo/paths";
import {
  clearExplicitLogout,
  detectTelegramWebApp,
  hasExplicitLogout,
  isTmaSendStartParamConsumed,
  telegramWindow,
  tmaExchangeCodeStartParam,
  tmaSendPathFromStartParam,
  type TelegramWebApp,
  type TelegramWebAppUser,
} from "@/lib/telegram-web-app";

export interface TelegramWebAppState {
  /** True only inside Telegram's Mini App WebView with signed init data. */
  isTma: boolean;
  webApp: TelegramWebApp | null;
  /** Telegram-signed fields, to send to /api/auth/telegram-mini-app for checking there. */
  initData: string;
  /** `startapp=` deep-link parameter, e.g. `auth_<code>` after an external Google sign-in. */
  startParam: string | null;
  /** The Telegram user from initDataUnsafe (a hint only, the server re-reads the signed data). */
  initDataUser: TelegramWebAppUser | null;
  themeParams: Record<string, string | undefined>;
  /**
   * True once the silent sign-in attempt can no longer land a session (it minted one, the account
   * isn't linked, it was skipped after a manual sign-out, or it failed). Pages that route signed-in
   * visitors elsewhere wait on it so their signed-out view never flashes first. True outside Telegram.
   */
  authReady: boolean;
}

const DETECTED_OUT: TelegramWebAppState = {
  isTma: false,
  webApp: null,
  initData: "",
  startParam: null,
  initDataUser: null,
  themeParams: {},
  authReady: true,
};

const Context = createContext<TelegramWebAppState>(DETECTED_OUT);

/** Hard upper bound for Telegram auth exchanges in mobile WebViews. */
export const TMA_AUTH_TIMEOUT_MS = 3_000;

export function useTelegramWebApp(): TelegramWebAppState {
  return useContext(Context);
}

/**
 * Detects Telegram's Mini App SDK once on mount and, inside the app, tells Telegram the page is
 * ready and expanded, matches its header and background colors to the app's theme, marks the
 * document `data-tma` for CSS hooks, and drives Telegram's BackButton from the path.
 */
function readTelegramState(): TelegramWebAppState {
  const webApp = detectTelegramWebApp(telegramWindow());
  if (!webApp) return DETECTED_OUT;
  const startParam = typeof webApp.initDataUnsafe?.start_param === "string" ? webApp.initDataUnsafe.start_param : null;
  const hasAuthCode = Boolean(tmaExchangeCodeStartParam(startParam ?? undefined));
  return {
    isTma: true,
    webApp,
    initData: webApp.initData,
    startParam,
    initDataUser: webApp.initDataUnsafe?.user ?? null,
    themeParams: webApp.themeParams ?? {},
    authReady: !hasAuthCode && hasExplicitLogout(),
  };
}

export function TelegramWebAppProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const landingDemo = isLandingDemoPath(pathname ?? "");
  const { session, refresh } = useSession();
  const [state, setState] = useState<TelegramWebAppState>(readTelegramState);

  useEffect(() => {
    if (state.isTma || typeof window === "undefined") return;
    const syncSdk = () => {
      const next = readTelegramState();
      if (next.isTma) setState(next);
    };
    syncSdk();
    window.addEventListener("fazer:tma-sdk", syncSdk);
    return () => window.removeEventListener("fazer:tma-sdk", syncSdk);
  }, [state.isTma]);
  // Flips when the one silent sign-in attempt below settles, so `authReady` can't regress.
  const [attemptDone, setAttemptDone] = useState(false);

  // Ready + expanded, Telegram-colored chrome, and the CSS hook, once the app is detected.
  useEffect(() => {
    const webApp = state.webApp;
    if (!webApp) return;
    try {
      webApp.ready();
      webApp.expand();
    } catch {
      // Older Telegram builds lack some methods; the page still works.
    }
    const isDark = document.documentElement.classList.contains("dark");
    const background = state.themeParams.bg_color ?? (isDark ? "#0a0c11" : "#F7F8FA");
    try {
      webApp.setHeaderColor?.(state.themeParams.header_color ?? background);
      webApp.setBackgroundColor?.(background);
    } catch {
      // best-effort theming
    }
    document.documentElement.setAttribute("data-tma", "");
    return () => document.documentElement.removeAttribute("data-tma");
  }, [state.webApp, state.themeParams]);

  // Telegram's own back button mirrors the router's, on every page but the root.
  const back = useRef(() => router.back());
  useEffect(() => {
    back.current = () => router.back();
  }, [router]);
  useEffect(() => {
    const button = state.webApp?.BackButton;
    if (!button) return;
    const goBack = () => back.current();
    try {
      button.onClick(goBack);
      if (pathname === "/") button.hide();
      else button.show();
    } catch {
      // BackButton arrived in Bot API 6.1; older builds lack it.
    }
    return () => {
      try {
        button.offClick(goBack);
        button.hide();
      } catch {
        // ignore
      }
    };
  }, [state.webApp, pathname]);

  // A group /send button enters through Telegram's startapp deep link. Open the send sheet once,
  // then leave further navigation alone; auth_<code> handoffs never match this parser. Telegram
  // keeps start_param across a WebView refresh, so a payload the wizard already consumed is never
  // applied again within that WebView session.
  const sendDeepLinkHandled = useRef(false);
  useEffect(() => {
    if (!state.isTma || landingDemo || sendDeepLinkHandled.current) return;
    const target = tmaSendPathFromStartParam(state.startParam ?? undefined);
    if (!target) return;
    sendDeepLinkHandled.current = true;
    if (isTmaSendStartParamConsumed(state.startParam ?? undefined)) return;
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== target) router.replace(target);
  }, [state.isTma, state.startParam, router, landingDemo]);

  // Any sign-in that finishes, the silent mint below, an explicit Google/email sign-in, or the
  // external-browser handoff, re-arms auto sign-in for the next open.
  useEffect(() => {
    if (!state.isTma || session.status !== "signed-in") return;
    clearExplicitLogout();
  }, [state.isTma, session.status]);

  /**
   * Signs the mini app in without asking, once: after an external Google sign-in relaunched the app
   * (`start_param=auth_<code>`) trade the one-time exchange code for its session; otherwise, when the
   * signed init data's Telegram account is linked to a Fazer user, mint a session for it directly,
   * unless they signed out by hand last time, in which case the sign-in page gets to ask first.
   * Anything else leaves the normal sign-in page alone. Runs only while signed out.
   */
  const tried = useRef(false);
  useEffect(() => {
    // Framed landing demos are display-only even inside Telegram: they never mint or exchange a session.
    if (!state.isTma || landingDemo || tried.current) return;
    if (session.status === "loading" || session.status === "signed-in") return;
    tried.current = true;
    void (async () => {
      try {
        const code = tmaExchangeCodeStartParam(state.startParam ?? undefined);
        if (code) {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), TMA_AUTH_TIMEOUT_MS);
          try {
            const res = await fetch("/api/auth/tma/exchange", {
              method: "POST",
              credentials: "include",
              cache: "no-store",
              headers: { "content-type": "application/json" },
              // initData proves this is the Telegram user who started the handoff.
              body: JSON.stringify({ code, initData: state.initData }),
              signal: controller.signal,
            });
            if (res.ok) {
              await refresh();
              return;
            }
          } catch {
            // fall through to the init data attempt
          } finally {
            clearTimeout(timeout);
          }
        }
        if (hasExplicitLogout()) return;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), TMA_AUTH_TIMEOUT_MS);
        try {
          const res = await fetch("/api/auth/telegram-mini-app", {
            method: "POST",
            credentials: "include",
            cache: "no-store",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ initData: state.initData }),
            signal: controller.signal,
          });
          const body = (await res.json().catch(() => null)) as { ok?: boolean; linked?: boolean } | null;
          if (res.ok && body?.ok === true && body.linked === true) await refresh();
        } catch {
          // no session minted: the sign-in page shows as usual
        } finally {
          clearTimeout(timeout);
        }
      } finally {
        setAttemptDone(true);
      }
    })();
  }, [state.isTma, state.initData, state.startParam, session.status, refresh, landingDemo]);

  // `/api/me` or an auth exchange can stall in a throttled mobile WebView. `authReady` still has a
  // hard upper bound so the landing page is never trapped behind the splash.
  useEffect(() => {
    if (!state.isTma || attemptDone || session.status === "signed-in") return;
    const watchdog = setTimeout(() => setAttemptDone(true), TMA_AUTH_TIMEOUT_MS);
    return () => clearTimeout(watchdog);
  }, [state.isTma, attemptDone, session.status]);

  const authReady = !state.isTma || landingDemo || state.authReady || session.status === "signed-in" || attemptDone;
  const value = useMemo(() => ({ ...state, authReady }), [state, authReady]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
