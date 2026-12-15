"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, Fragment, Suspense, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AppLockGate, type AppLockGateProps } from "@/components/app-lock-gate";
import { BetaAccessGate } from "@/components/beta-access-gate";
import { FazerBootScreen } from "@/components/fazer-boot";
import { MfaLockGate } from "@/components/mfa-lock-gate";
import { MfaStepUpHost } from "@/components/mfa-step-up-modal";
import { ResetNotice } from "@/components/reset-notice";
import { SessionRecoveryCard } from "@/components/session-recovery-card";
import { TwoStepGate } from "@/components/two-step-gate";
import { meResponse } from "@/lib/api/contract";
import { dedupedJsonMeta, invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { writeApiCache } from "@/lib/api/use-api";
import { clearChatCaches } from "@/features/chat/inbox-cache";
import {
  ACTIVE_USER_STORAGE_KEY,
  clearAllUserClientState,
  getActiveUserId,
  guardActiveUserSession,
} from "@/lib/client-state-reset";
import { isExactAppLockExemptPath } from "@/lib/app-lock-state";
import { resetAuthLatch, tripAuthLatch } from "@/lib/auth-latch";
import { subscribeMfaRequired } from "@/lib/mfa-step-up-bus";
import { isOnAnotherSite } from "@/lib/on-another-site";
import { hydrateNetworkModeFromServer, resetNetworkModeHydration } from "@/lib/network-mode-client";
import { readSessionUserCache, useCachedSessionUser, writeSessionUserCache } from "@/lib/session-cache";
import { useShellBootstrap } from "@/lib/shell-bootstrap-context";
import {
  SESSION_EVENT_REFRESH_MIN_GAP_MS,
  SESSION_FETCH_TIMEOUT_MS,
  SESSION_HYDRATION_WATCHDOG_MS,
  SESSION_REFRESH_EVENT,
  SETUP_PATH,
  safeNext,
  sessionHasAppLockCredential,
  sessionRetryDelay,
  sessionRevalidateDelay,
  settleSession,
  type MfaGateMethods,
  type Session,
  toSession,
} from "@/lib/session-state";
import { postSessionSync, subscribeSessionSync } from "@/lib/session-sync";
import { clearExplicitLogout, EXPLICIT_LOGOUT_KEY, markExplicitLogout, TMA_SIGNED_OUT_KEY } from "@/lib/telegram-web-app";
import { useExtensionBootstrapState } from "@/lib/extension-bridge";
import { useExtensionReady } from "@/lib/use-extension-ready";
import { hydrateTwoFactorFromSession, probePlatformPasskeySupport } from "@/lib/use-two-factor-status";
import { ensureStorageAccessBeforeBoot } from "@/lib/use-storage-access";
import { isLandingDemoPath } from "@/features/landing-demo/paths";

type SessionContext = {
  session: Session;
  signOut: () => Promise<void>;
  /** Asks `GET /api/me` again, for a page that waits on a sign-in happening in another tab. */
  refresh: () => Promise<Session>;
};

const Context = createContext<SessionContext | null>(null);

function PanelAppLockGate({ active, ...props }: AppLockGateProps & { active: boolean }) {
  // Focused-pay URLs (/panel?to=<handle>) are NOT exempt: while the App Lock is engaged the
  // pay overlay must show the unlock sheet, not a balance skeleton that never resolves.
  if (!active) return <>{props.children}</>;
  return <AppLockGate {...props} />;
}

function RouteAppLockGate({ pathname, active, ...props }: AppLockGateProps & { pathname: string; active: boolean }) {
  // /call and its compact microphone helper render no wallet or payment UI, so answering
  // an encrypted voice call must never be blocked by the Payment PIN overlay.
  if (isExactAppLockExemptPath(pathname)) return <>{props.children}</>;
  return pathname === "/panel"
    ? <Suspense fallback={active ? <FazerBootScreen embedded /> : null}><PanelAppLockGate active={active} {...props} /></Suspense>
    : active
      ? <AppLockGate {...props} />
      : <>{props.children}</>;
}

const PROTECTED_SHELL_PREFIXES = [
  "/wallet",
  "/send",
  "/claim",
  "/bridge",
  "/swap",
  "/vaults",
  "/gateway",
  "/chat",
  "/settings",
  "/activity",
  "/profile",
  "/refunds",
] as const;

/** Public legal & technical documentation: no session, no App Lock, no shell, same treatment as /terms. */
const PUBLIC_LEGAL_PATHS = new Set(["/terms", "/privacy", "/acceptable-use", "/risk-disclosure", "/security", "/docs"]);

function isPublicDocsPath(pathname: string): boolean {
  return pathname === "/docs" || pathname.startsWith("/docs/");
}

function isProtectedShellPath(pathname: string): boolean {
  return PROTECTED_SHELL_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * True when an anonymous top-level web visitor is viewing a purely public marketing page
 * (`/` or the legal & policy documents) with no cached session summary and no Telegram Mini
 * App initData. On `/` the server already checked session cookies and redirected signed-in
 * sessions to `/wallet`, so firing `/api/me` here would only produce a guaranteed 401
 * serverless invocation.
 */
function canSkipAnonymousMarketingSessionFetch(pathname: string): boolean {
  // The landing demos hold no account data, so they never ask who is signed in.
  if (isLandingDemoPath(pathname)) return true;
  if (pathname !== "/" && !PUBLIC_LEGAL_PATHS.has(pathname) && !isPublicDocsPath(pathname)) return false;
  if (typeof window === "undefined" || window.parent !== window) return false;
  const tgInitData = (window as Window & { Telegram?: { WebApp?: { initData?: string } } }).Telegram?.WebApp?.initData;
  if (tgInitData && tgInitData.length > 0) return false;
  try {
    if (window.localStorage.getItem(ACTIVE_USER_STORAGE_KEY)) return false;
  } catch {
    return false;
  }
  return getActiveUserId() === null && readSessionUserCache() === null;
}

/**
 * Loads the session from `GET /api/me` when the page loads, and again on `refresh()`, and shares it.
 * Sessions are Better Auth's httpOnly cookie, so the browser only ever sees the user that the API returns.
 */
export function SessionProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [session, setSession] = useState<Session>({ status: "loading" });
  // While set, MfaLockGate stays mounted over a navigation so an auth-transit page never flashes.
  const [unlockingFrom, setUnlockingFrom] = useState<string | null>(null);
  // The methods the gate last showed; kept so it can stay mounted through the unlock navigation.
  const [gateMethods, setGateMethods] = useState<MfaGateMethods | null>(null);
  // Which lock gate is (or was most recently) up - MFA first, then the 2SV login password - plus the
  // 2SV gate's props, kept so it can stay mounted through the unlock navigation exactly like the MFA one.
  const [lastGate, setLastGate] = useState<"mfa" | "2sv" | null>(null);
  const [gateTwoStep, setGateTwoStep] = useState<{ hint: string | null; telegramUsername: string | null } | null>(null);
  // Bumped when `/api/me` answers for a different account than this tab last held, so every page
  // remounts and drops data (`useApi` state, forms, profile) it had loaded for the previous account.
  const [accountEpoch, setAccountEpoch] = useState(0);
  // Only the newest request may set the session, so a slow answer can't overwrite a newer one.
  const latest = useRef(0);
  // A failed fetch retries with backoff instead of flipping chrome to signed-out, and
  // opportunistic revalidations (focus/visibility) stay under the /api/me rate limit.
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failures = useRef(0);
  const lastFetched = useRef(0);
  // The backoff timer can't close over `refresh` (self-reference), so it fires through this ref.
  const retry = useRef<() => void>(() => { });
  // Set by the 4-second watchdog while the first `/api/me` read is still unresolved: the tab
  // must never sit on a non-interactive boot screen when the fetch stalls in a throttled tab.
  const [hydrationStalled, setHydrationStalled] = useState(false);
  const [hydrationRetrying, setHydrationRetrying] = useState(false);
  // Set synchronously the moment sign-out starts, before any await: while it stands nothing
  // protected may paint - not the shell, not a skeleton, not the PIN or passkey gate - so the
  // sign-out transition never flashes them on the way to the login page.
  const [signingOut, setSigningOut] = useState(false);
  // Ref mirror for the stable `refresh` closure: while a sign-out transition is in flight no
  // revalidation (focus, storage, retry backoff) may re-apply a session answer - a slow or early
  // `/api/me` could still see the not-yet-dead cookie and flip the tab back to signed-in.
  const signingOutRef = useRef(false);

  const refresh = useCallback(async (): Promise<Session> => {
    const request = ++latest.current;
    const fetchStartedAt = Date.now();
    lastFetched.current = fetchStartedAt;
    let next: Session;
    try {
      const { status, data, errorBody } = await dedupedJsonMeta<unknown>("/api/me", {
        timeoutMs: SESSION_FETCH_TIMEOUT_MS,
        // The session probe is the one read allowed through a latched (signed-out) tab: only a
        // real `/api/me` answer can prove a new sign-in and release the circuit breaker.
        authProbe: true,
      });
      next = toSession(status, data ?? errorBody);
      // Hand the verified answer to `useApi("/api/me")` consumers (wallet, profile) so they mount from
      // it instead of asking the server for the same session a second time.
      if (status === 200 && data) {
        const parsedMe = meResponse.safeParse(data);
        if (parsedMe.success) writeApiCache("/api/me", parsedMe.data);
      }
    } catch {
      next = { status: "unavailable" };
    }
    if (request === latest.current && !signingOutRef.current) {
      if (next.status === "unavailable") {
        // A 5xx/429/network blip is not a sign-out: keep the last known session and retry
        // with backoff so chrome snaps back the moment the API recovers.
        failures.current += 1;
        if (retryTimer.current !== null) clearTimeout(retryTimer.current);
        retryTimer.current = setTimeout(() => {
          retryTimer.current = null;
          retry.current();
        }, sessionRetryDelay(failures.current));
        setSession((current) => settleSession(current, next));
      } else {
        failures.current = 0;
        if (retryTimer.current !== null) {
          clearTimeout(retryTimer.current);
          retryTimer.current = null;
        }
        if (next.status === "signed-in") {
          resetAuthLatch();
          clearExplicitLogout();
          // Guard BEFORE rendering authenticated views: if another account left state in this
          // browser/WebView (interrupted logout, direct OAuth switch, crashed tab), wipe it now.
          if (guardActiveUserSession(next.user.id).switched) setAccountEpoch((epoch) => epoch + 1);
        } else if (next.status === "signed-out") {
          tripAuthLatch();
          let hadStoredUser = false;
          try {
            hadStoredUser = Boolean(localStorage.getItem(ACTIVE_USER_STORAGE_KEY));
          } catch {
            hadStoredUser = false;
          }
          if (getActiveUserId() !== null || hadStoredUser) {
            clearAllUserClientState();
            // The wipe above drops the cached network mode too, so the next sign-in - even of the
            // same account within this page load - hydrates the server preference afresh.
            resetNetworkModeHydration();
          }
        }
        setSession(next);
        if (next.status === "signed-in") {
          // The server-persisted network mode preference hydrates into the client store on every
          // authenticated surface (web, TMA, extension frame), once per user per page load. A local
          // toggle newer than this fetch is never overwritten by it.
          if (next.networkMode) hydrateNetworkModeFromServer(next.user.id, next.networkMode, fetchStartedAt);
          // Sidebar chrome hydrates from this on the next refresh instead of flashing a skeleton.
          writeSessionUserCache(next.user);
          hydrateTwoFactorFromSession(next.security);
          if (next.security.mfaMethods) setGateMethods(next.security.mfaMethods);
          // Chat's E2EE bootstrap can fire before the session resolves (TMA handoff),
          // this event is its "fetch the instant auth is ready" trigger.
          window.dispatchEvent(new CustomEvent("fazer:session-signed-in"));
        } else if (next.status === "mfa-required") {
          setGateMethods(next.methods);
          setLastGate("mfa");
          void probePlatformPasskeySupport();
        } else if (next.status === "2sv-required") {
          setGateTwoStep({ hint: next.hint, telegramUsername: next.telegramUsername });
          setLastGate("2sv");
        }
      }
    }
    return next;
  }, []);

  useEffect(() => {
    let cancelled = false;
    retry.current = () => void refresh();
    const framedOnAnotherSite =
      typeof window !== "undefined" &&
      isOnAnotherSite(
        window.parent !== window,
        window.location.ancestorOrigins ? Array.from(window.location.ancestorOrigins) : undefined,
        window.location.origin,
      );
    if (framedOnAnotherSite) {
      // The session fetch starts immediately, in parallel with the storage-access probe, instead of
      // waiting for it: when cookies already reach the frame (the common case) the probe's latency is
      // pure boot waste. If the fetch answers signed-out while the probe reports no storage access,
      // the cookies never made it into the frame - re-fetch once now that the probe has settled.
      const bootId = setTimeout(() => {
        void Promise.all([ensureStorageAccessBeforeBoot(), refresh()]).then(([probe, first]) => {
          if (cancelled || probe.hasAccess || first.status !== "signed-out") return;
          invalidateSharedFetch("/api/me", { dropInflight: true });
          void refresh();
        });
      }, 0);
      return () => {
        cancelled = true;
        clearTimeout(bootId);
      };
    }
    // A landing demo never settles a session: it shows only the demo identity its shell supplies.
    if (isLandingDemoPath(pathname)) return;
    if (canSkipAnonymousMarketingSessionFetch(pathname)) {
      const id = setTimeout(() => setSession({ status: "signed-out" }), 0);
      return () => {
        cancelled = true;
        clearTimeout(id);
      };
    }
    const id = setTimeout(() => void refresh(), 0);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, [refresh]); // eslint-disable-line react-hooks/exhaustive-deps -- initial boot only; route transitions handled below

  useEffect(() => {
    if (lastFetched.current === 0 && !canSkipAnonymousMarketingSessionFetch(pathname)) {
      void refresh();
    }
  }, [pathname, refresh]);

  useEffect(() => {
    return subscribeMfaRequired(() => {
      invalidateSharedFetch("/api/me");
      void refresh();
    });
  }, [refresh]);

  // Real-time cross-tab session sync: a sign-out (or an explicit session-refresh notice) in any
  // open fazer.pro tab revalidates this tab immediately over BroadcastChannel + storage events,
  // instead of waiting for a focus or visibility change. The notice only triggers a server
  // re-read - it never signs anyone in or out by itself.
  useEffect(() => {
    return subscribeSessionSync((message) => {
      if (message.type === "signed-out" || message.type === "session-refresh") {
        if (message.type === "signed-out") tripAuthLatch();
        invalidateSharedFetch("/api/me");
        void refresh();
      }
    });
  }, [refresh]);

  // Leaving the loading state always clears the watchdog escalation (render-phase reset,
  // so a resolved session can never flash the recovery card).
  const [prevSessionStatus, setPrevSessionStatus] = useState(session.status);
  if (prevSessionStatus !== session.status) {
    setPrevSessionStatus(session.status);
    if (session.status !== "loading") {
      if (hydrationStalled) setHydrationStalled(false);
      if (hydrationRetrying) setHydrationRetrying(false);
    }
  }

  // Hydration watchdog: `status === "loading"` must resolve within a hard bound. Past it the
  // boot screen escalates to an interactive recovery card with Retry and Sign out - never an
  // infinite non-interactive loading view.
  useEffect(() => {
    if (session.status !== "loading") return;
    const timer = setTimeout(() => setHydrationStalled(true), SESSION_HYDRATION_WATCHDOG_MS);
    return () => clearTimeout(timer);
  }, [session.status]);

  // Revalidate when this tab may have missed an auth change: window focus, a TMA handoff's cookie,
  // or coming back online are opportunistic and throttled (deferred to the end of the cooldown, never
  // dropped). A sign-in/out in another tab (storage write) or an explicit `requestSessionRefresh()`
  // is a definite auth change and refreshes immediately.
  useEffect(() => {
    let deferred: ReturnType<typeof setTimeout> | null = null;
    let lastEventRefreshAt = 0;
    // An unlock fires several refresh triggers in a row (SESSION_REFRESH_EVENT, lock-state, focus):
    // collapse them to one /api/me per gap. Cross-tab sign-in/out stays immediate (force).
    const refreshNow = (force = false) => {
      if (deferred !== null) {
        clearTimeout(deferred);
        deferred = null;
      }
      const now = Date.now();
      if (!force && now - lastEventRefreshAt < SESSION_EVENT_REFRESH_MIN_GAP_MS) return;
      lastEventRefreshAt = now;
      invalidateSharedFetch("/api/me");
      void refresh();
    };
    const revalidate = () => {
      if (lastFetched.current === 0 && canSkipAnonymousMarketingSessionFetch(window.location.pathname)) return;
      const wait = sessionRevalidateDelay(lastFetched.current, Date.now());
      if (wait === 0) refreshNow();
      else if (deferred === null) {
        deferred = setTimeout(() => {
          deferred = null;
          revalidate();
        }, wait);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") revalidate();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ACTIVE_USER_STORAGE_KEY || event.key === TMA_SIGNED_OUT_KEY || event.key === EXPLICIT_LOGOUT_KEY) refreshNow(true);
    };
    const onSessionRefreshEvent = () => refreshNow();
    window.addEventListener("focus", revalidate);
    window.addEventListener("online", revalidate);
    window.addEventListener("storage", onStorage);
    window.addEventListener(SESSION_REFRESH_EVENT, onSessionRefreshEvent);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", revalidate);
      window.removeEventListener("online", revalidate);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(SESSION_REFRESH_EVENT, onSessionRefreshEvent);
      document.removeEventListener("visibilitychange", onVisibility);
      if (deferred !== null) clearTimeout(deferred);
      if (retryTimer.current !== null) clearTimeout(retryTimer.current);
    };
  }, [refresh]);

  const signOut = useCallback(async () => {
    // Everything the user sees flips synchronously, before the server round-trip starts: the
    // signing-out state unmounts every protected surface in the same commit, the session reads
    // signed-out so nothing re-engages a lock gate, in-flight `/api/me` answers are dropped, and
    // the client wipes and navigates at once. The logout request then finishes in the background;
    // waiting for it first was what flashed the dashboard skeleton and the PIN gate for seconds.
    setSigningOut(true);
    signingOutRef.current = true;
    tripAuthLatch();
    latest.current++;
    if (retryTimer.current !== null) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    setSession({ status: "signed-out" });
    // Same-tab signal so the extension sync relay clears unified auth, call, and key state at once.
    try {
      window.dispatchEvent(new CustomEvent("fazer:session-signed-out"));
    } catch {
      // Event dispatch is best-effort.
    }
    // Layer 1: wipe ALL user-specific storage, caches, SSE streams, and React context state.
    clearChatCaches();
    clearAllUserClientState();
    resetNetworkModeHydration();
    // Signing out is a choice: the mini app mustn't mint a fresh session on the next open.
    markExplicitLogout();
    router.replace("/sign-in");
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: "{}",
        // A hung sign-out request must not leak the teardown forever.
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // The cookie dies server-side or dies with the browser either way; the client is already reset.
    }
    // Real-time fan-out so every other open fazer.pro tab revalidates (and signs out) instead of
    // waiting for a focus or storage event. This must post only now: sent before the server
    // teardown, other tabs would revalidate against a still-live cookie and stay signed in.
    postSessionSync({ type: "signed-out" });
    router.refresh();
    // Signing out from a gate sitting on the login page itself navigates nowhere, so no pathname
    // change ever releases the transition - but once the teardown settles the server session is
    // dead and the guard has nothing left to protect. Release it here or a fresh sign-in started
    // within the failsafe window would have its session answer discarded.
    if (window.location.pathname === "/sign-in") setSigningOut(false);
  }, [router]);

  // The unlock navigation finished (the path moved), drop the held gate.
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    if (unlockingFrom !== null) setUnlockingFrom(null);
    // The sign-out navigation landed: the destination mounts through the normal pipeline.
    if (signingOut) setSigningOut(false);
  }
  // Refs cannot be written during render, so the guard mirror releases here, a commit after the
  // state does: over-suppressing revalidations for a frame is harmless, re-applying one is not.
  useEffect(() => {
    if (!signingOut) signingOutRef.current = false;
  }, [signingOut]);
  useEffect(() => {
    if (unlockingFrom === null) return;
    const failsafe = setTimeout(() => setUnlockingFrom(null), 8000);
    return () => clearTimeout(failsafe);
  }, [unlockingFrom]);
  // If the sign-out navigation somehow never completes the splash must not stick forever:
  // the session already reads signed-out, so the normal pipeline renders sign-in affordances.
  useEffect(() => {
    if (!signingOut) return;
    const failsafe = setTimeout(() => setSigningOut(false), 8000);
    return () => clearTimeout(failsafe);
  }, [signingOut]);

  const handleMfaUnlocked = useCallback(async () => {
    invalidateSharedFetch("/api/me");
    const next = await refresh();
    if (next.status !== "signed-in") return;
    // Mirror what the auth-transit pages themselves do after sign-in, but under the still-mounted
    // gate, so /setup and /sign-in never flash between unlocking and the destination mounting.
    const dest = safeNext(new URLSearchParams(window.location.search).get("next"));
    const fullySetUp = next.security.password && next.profile !== null;
    let target: string | null = null;
    if (pathname === "/sign-in") {
      target = fullySetUp ? dest : `${SETUP_PATH}?next=${encodeURIComponent(dest)}`;
    } else if (pathname === SETUP_PATH && fullySetUp) {
      target = dest;
    }
    if (target && target !== `${pathname}${window.location.search}`) {
      setUnlockingFrom(pathname);
      router.replace(target);
    }
  }, [pathname, refresh, router]);

  // MFA gates first, then the 2SV login password - they never overlap (`/api/me` answers MFA_REQUIRED
  // before TWO_STEP_REQUIRED). While the unlock navigation is in flight, the gate that was just
  // passed stays mounted so no auth-transit page flashes.
  const activeGate =
    session.status === "mfa-required" ? "mfa" : session.status === "2sv-required" ? "2sv" : unlockingFrom !== null ? lastGate : null;
  useExtensionReady(activeGate === "mfa" || activeGate === "2sv");

  // Public and onboarding routes exempt from App Lock.
  const appLockExempt =
    pathname === "/" ||
    pathname === "/sign-in" ||
    pathname === "/signin" ||
    pathname === "/login" ||
    pathname === "/terms" ||
    pathname === "/privacy" ||
    pathname === "/acceptable-use" ||
    pathname === "/risk-disclosure" ||
    pathname === "/security" ||
    isPublicDocsPath(pathname) ||
    pathname === "/setup" ||
    pathname.startsWith("/setup/") ||
    pathname === "/unlock" ||
    pathname.startsWith("/unlock/") ||
    pathname === "/claim" ||
    pathname.startsWith("/claim/") ||
    pathname === "/instantclaim" ||
    pathname.startsWith("/instantclaim/") ||
    // Static completion pages display no balances or account data and never unlock App Lock.
    pathname === "/panel/auth-complete" ||
    pathname === "/panel/signed-in" ||
    pathname.startsWith("/verify/") ||
    pathname.startsWith("/telegram/") ||
    // Public Fazer profiles carry only public data, so they must never sit behind App Lock
    // or the auth boot gate - not even for a signed-in user whose device is locked.
    pathname.startsWith("/@") ||
    pathname.startsWith("/u/") ||
    // The landing page's framed demos render only local demo state.
    isLandingDemoPath(pathname);

  // Private beta gate: the invite-code wall covers every app surface (including /setup and
  // /panel, so there is no client-side route escape) but never the public money/marketing
  // surfaces - a recipient claiming a payment they are owed is not part of the beta funnel.
  // /setup is deliberately NOT exempt here even though it is for App Lock: holding the user
  // before onboarding step 1 is the whole point of the gate.
  const betaExempt =
    pathname === "/" ||
    pathname === "/sign-in" ||
    pathname === "/signin" ||
    pathname === "/login" ||
    pathname === "/terms" ||
    pathname === "/privacy" ||
    pathname === "/acceptable-use" ||
    pathname === "/risk-disclosure" ||
    pathname === "/security" ||
    isPublicDocsPath(pathname) ||
    pathname === "/claim" ||
    pathname.startsWith("/claim/") ||
    pathname === "/instantclaim" ||
    pathname.startsWith("/instantclaim/") ||
    pathname === "/panel/auth-complete" ||
    pathname === "/panel/signed-in" ||
    pathname.startsWith("/telegram/") ||
    pathname.startsWith("/@") ||
    pathname.startsWith("/u/") ||
    isLandingDemoPath(pathname);
  const betaGated = !betaExempt && session.status === "signed-in" && session.betaRequired === true;

  const cachedSessionUser = useCachedSessionUser();
  const extensionBootstrap = useExtensionBootstrapState();
  const extensionAuthenticatedUserId = extensionBootstrap?.auth.authenticated ? extensionBootstrap.auth.userId : null;
  // A returning browser (cached session summary) or an authenticated extension bridge frame is
  // treated as potentially locked while `/api/me` is in flight: the gate mounts in checking state
  // and its status fetch runs in parallel with the session fetch, so a locked user never sees a
  // frame of home content, the extension popup never cuts from PanelSkeleton to a second boot
  // screen, and an unlocked user loses no time - both answers land in the same roundtrip.
  // Locking EARLIER on a client hint is fail-safe; unlocking still requires the server-verified
  // lease exactly as before.
  const potentiallyLocked = session.status === "loading" && (cachedSessionUser !== null || extensionAuthenticatedUserId !== null);
  const needsAppLock =
    !appLockExempt &&
    ((session.status === "signed-in" && sessionHasAppLockCredential(session.security)) || potentiallyLocked);

  // Cache-first boot: when this browser holds a verified session summary from a previous boot,
  // skip the fullscreen boot splash and render the app shell at once while `/api/me` revalidates.
  // Fail-closed invariants stay intact: shells carry no private data (every API checks the session
  // itself), signed-out revalidation wipes client state and redirects, and App Lock still gates as
  // soon as the real session answers. Child data fetching also starts in parallel with `/api/me`
  // instead of behind it, which collapses the boot waterfall into one roundtrip.
  const waitingForAuthGate =
    !appLockExempt &&
    pathname !== "/panel" && session.status === "loading" &&
    cachedSessionUser === null &&
    !isProtectedShellPath(pathname);

  const handleHydrationRetry = useCallback(() => {
    setHydrationRetrying(true);
    invalidateSharedFetch("/api/me");
    void refresh().finally(() => setHydrationRetrying(false));
  }, [refresh]);

  return (
    <Context.Provider value={{ session, signOut, refresh }}>
      {signingOut && pathname !== "/sign-in" ? (
        // From the click until the login page mounts nothing else may render: the protected
        // shell, its skeletons and every lock gate stay unmounted for the whole transition.
        <FazerBootScreen />
      ) : !isPublicDocsPath(pathname) && activeGate === "mfa" ? (
        <MfaLockGate
          methods={
            session.status === "mfa-required"
              ? session.methods
              : (gateMethods ?? { totp: false, passkey: false, password: false })
          }
          onUnlocked={handleMfaUnlocked}
          onLogout={signOut}
        />
      ) : !isPublicDocsPath(pathname) && activeGate === "2sv" ? (
        <TwoStepGate
          hint={session.status === "2sv-required" ? session.hint : (gateTwoStep?.hint ?? null)}
          telegramUsername={session.status === "2sv-required" ? session.telegramUsername : (gateTwoStep?.telegramUsername ?? null)}
          onUnlocked={handleMfaUnlocked}
          onLogout={signOut}
        />
      ) : betaGated ? (
        <BetaAccessGate onUnlocked={refresh} onSignOut={() => void signOut()} />
      ) : waitingForAuthGate ? (
        hydrationStalled ? (
          <SessionRecoveryCard
            testId="session-hydration-recovery"
            title="Still signing you in"
            retrying={hydrationRetrying}
            onRetry={handleHydrationRetry}
            onSignOut={() => void signOut()}
          />
        ) : (
          <FazerBootScreen />
        )
      ) : !appLockExempt && !isProtectedShellPath(pathname) ? (
        <RouteAppLockGate
          pathname={pathname}
          active={needsAppLock}
          key={accountEpoch}
          userId={session.status === "signed-in" ? session.user.id : cachedSessionUser?.id ?? extensionAuthenticatedUserId}
          onSignOut={signOut}
        >
          <MfaStepUpHost />
          {children}
        </RouteAppLockGate>
      ) : (
        <Fragment key={accountEpoch}>
          <MfaStepUpHost />
          {children}
        </Fragment>
      )}
    </Context.Provider>
  );
}

export function useSession(): SessionContext {
  const value = useContext(Context);
  if (!value) throw new Error("useSession must be used inside SessionProvider");
  return value;
}

/**
 * Wraps pages that need an account. Signed-out visitors go to sign-in and come back afterwards, and
 * someone who hasn't set the password that approves payments sets it first (#122). The page keeps
 * rendering, so it stays in the prerendered shell and instant navigation still validates. Nothing private
 * lives in these shells: account data comes from API routes that check the session themselves. Without a
 * session API yet, the page simply shows. While a password reset waits, every page says so, so someone
 * who didn't start it sees it in time to cancel.
 */
export function RequireSession({ children, fallback = null }: { children: React.ReactNode; fallback?: React.ReactNode }) {
  const { session } = useSession();
  const { initialUser, appLockVerifiedUnlocked, appLockLocked } = useShellBootstrap();
  const serverBootstrapped = session.status === "loading" && initialUser !== null && (appLockVerifiedUnlocked || appLockLocked);
  const router = useRouter();
  const pathname = usePathname();
  const needsPassword = session.status === "signed-in" && !session.security.password;
  const needsProfile = session.status === "signed-in" && session.profile === null;
  const needsSetup = needsPassword || needsProfile;

  useEffect(() => {
    // Keep the query too, so /send?to=sam from the extension panel comes back with its handle.
    const here = encodeURIComponent(pathname + window.location.search);
    if (session.status === "signed-out") router.replace(`/sign-in?next=${here}`);
    else if (needsSetup) router.replace(`${SETUP_PATH}?next=${here}`);
  }, [session.status, needsSetup, pathname, router]);

  // Strict: nothing behind a session renders until signed in, 2FA verified, 2SV verified, and setup (wallet, password, Fazer ID) is finished.
  if (
    (session.status === "loading" && !serverBootstrapped) ||
    session.status === "signed-out" ||
    session.status === "mfa-required" ||
    session.status === "2sv-required" ||
    needsSetup
  ) {
    return <>{fallback}</>;
  }

  return (
    <>
      {session.status === "signed-in" && session.security.resetAfter ? <ResetNotice resetAfter={session.security.resetAfter} /> : null}
      {children}
    </>
  );
}
