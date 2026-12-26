"use client";

import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { ArrowLeft, ChevronRight, Fingerprint, KeyRound, Loader2, LogOut, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { FazerBootScreen } from "@/components/fazer-boot";
import { BlurredHomeSkeleton } from "@/components/mfa-lock-gate";
import { PinPad } from "@/components/pin-pad";
import { SessionRecoveryCard } from "@/components/session-recovery-card";
import {
  APP_LOCK_CHANNEL,
  APP_LOCK_CHECKING_WATCHDOG_MS,
  APP_LOCK_EXTERNAL_EVENT,
  APP_LOCK_STALE_RECHECK_DELAY_MS,
  APP_LOCK_STATUS_FETCH_TIMEOUT_MS,
  APP_LOCK_STORAGE_KEY,
  APP_LOCK_SYNC_THROTTLE_MS,
  APP_LOCK_WINDOW_MS,
  clearTmaAppLockAlive,
  hasTmaAppLockAliveMarker,
  isAppLockIdleExpired,
  isSharedAppLockBlocked,
  markTmaAppLockAlive,
  parseSharedAppLockState,
  readSharedAppLockState,
  reconcileAppLockWithServerStatus,
  writeSharedAppLockState,
  resolvePrimaryAppLockView,
  type AppLockMethods,
  type AppLockView,
} from "@/lib/app-lock-state";
import { isPasskeyCeremonyInFlight, PasskeyError, runPasskeyAuthentication } from "@/lib/passkey";
import { pinProblem } from "@/lib/pin-rules";
import { extensionFetch } from "@/lib/extension-bridge";
import { requestSessionRefresh } from "@/lib/session-state";
import { subscribeSessionSync } from "@/lib/session-sync";
import { useExtensionReady } from "@/lib/use-extension-ready";
import { useExtensionSurface } from "@/lib/extension-surface";
import { useTelegramWebApp } from "@/lib/telegram-context";
import { isTelegramWebViewEnvironment, tmaLaunchProofHeaders } from "@/lib/telegram-web-app";
import { usePersonalization } from "@/lib/personalization";
import { markWalletNeedsPostUnlockRefresh } from "@/lib/use-live-wallet";
import { isCompactLockSurfaceEnv } from "@/lib/lock-mascot-themes";
import { MobileExtensionFullScreenLock } from "@/components/mobile-extension-lock-screen";

function appLockStatusSignal(): AbortSignal {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(APP_LOCK_STATUS_FETCH_TIMEOUT_MS);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), APP_LOCK_STATUS_FETCH_TIMEOUT_MS);
  return controller.signal;
}

/**
 * Coalesces server-lock POSTs within a short window: Telegram WebViews fire
 * deactivated/visibilitychange in bursts and the cold-launch path plus the recheck refusal can
 * each issue a lock for the same logical lock event. Locking is idempotent server-side, so the
 * duplicate is pure waste. The stamp resets on every successful unlock, so a genuine relock
 * after an unlock can never be swallowed.
 */
let lastServerLockIssuedAt = 0;

function issueServerLock(): Promise<unknown> | null {
  const now = Date.now();
  if (now - lastServerLockIssuedAt < 2_000) return null;
  lastServerLockIssuedAt = now;
  return extensionFetch("/api/security/app-lock/lock", { method: "POST", credentials: "include", cache: "no-store" }).catch(() => null);
}

export const APP_LOCK_IDLE_MS = APP_LOCK_WINDOW_MS;
export const APP_LOCK_EXTEND_THROTTLE_MS = 2 * 60 * 1000;

type LockState =
  | { kind: "checking" }
  | { kind: "unlocked"; methods: AppLockMethods }
  | { kind: "locked"; methods: AppLockMethods };

type GateView = "checking" | "choose" | "create-pin" | "migrate-pin" | "forgot-pin" | "passkey-recovery" | AppLockView;

/**
 * The one lock-view selection rule. "create-pin" is reserved for methodless accounts (nothing to
 * verify yet); a legacy Security Password account upgrades to a PIN by proving that password; a
 * credentialed account is never offered PIN creation as a way past the lock.
 */
function lockViewFor(methods: AppLockMethods, webAuthnAvailable: boolean): GateView {
  if (!methods.pin && !methods.passkey && !methods.totp && methods.legacyPassword !== true) return "create-pin";
  const primary = resolvePrimaryAppLockView(methods, webAuthnAvailable);
  if (primary === "pin" && !methods.pin) return methods.legacyPassword === true ? "migrate-pin" : "passkey";
  return primary;
}

const DEFAULT_APP_LOCK_METHODS: AppLockMethods = { passkey: false, pin: true, totp: false };

export interface AppLockGateProps {
  /** Server-verified lock state for this exact render. Client storage and hint cookies never seed it. */
  serverLockState?: "unlocked" | "locked" | "checking";
  /** Server-verified unlock methods accompanying serverLockState. */
  serverMethods?: AppLockMethods;
  /** Server-verified App Lock arming state; false suppresses the no-methods pin-flash heuristic. */
  serverAppLockRequired?: boolean;
  /** Called after a factor verifies and the server mints the unlock cookie. */
  onUnlocked?: () => void;
  /** Signed-in user ID used to isolate persisted App Lock state across accounts. */
  userId?: string | null;
  /** User display handle / Fazer ID for the lock header. */
  handle?: string | null;
  /** User avatar URL if set. */
  avatarUrl?: string | null;
  /** Called on Sign out; clears session + lock cookie. */
  onSignOut: () => Promise<void> | void;
  children: React.ReactNode;
}

/**
 * Universal App Lock gate wrapping every authenticated Fazer route.
 * Sensitive children do NOT mount until the server confirms a valid, unexpired unlock cookie.
 * Renders Fazer's BlurredHomeSkeleton behind the canonical FAZER_WIZARD bottom sheet,
 * matching the existing 2FA / step-up verification UI. Once unlocked, tracks real user
 * activity and locks immediately after 30 minutes of idle time (live idle timer plus
 * wall-clock check on tab return / foregrounding).
 */
function subscribeMobileViewport(callback: () => void): () => void {
  const media = window.matchMedia("(max-width: 767px)");
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function readMobileViewport(): boolean {
  return window.matchMedia("(max-width: 767px)").matches;
}

function subscribeWebAuthnSupport(): () => void {
  return () => { };
}

function readWebAuthnSupport(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined";
}

function readServerWebAuthnSupport(): boolean {
  return false;
}

function subscribeHydrated(): () => void {
  return () => {};
}

function readHydrated(): boolean {
  return true;
}

function readServerHydrated(): boolean {
  return false;
}

export function AppLockGate({
  serverLockState,
  serverMethods,
  serverAppLockRequired,
  onUnlocked,
  userId,
  handle,
  avatarUrl,
  onSignOut,
  children,
}: AppLockGateProps) {
  // Zero-flash invariant: protected children never mount before the server verifies the unlock
  // cookie and force-lock state. There is no client-side optimistic unlock path - editing
  // localStorage or cookies in DevTools can never reveal balances or transaction forms, not even
  // for a frame. When a server layout already verified this exact render, that verified state is
  // the initial state; otherwise the fail-closed checking state fills the verification window.
  const webAuthnOk = useSyncExternalStore(subscribeWebAuthnSupport, readWebAuthnSupport, readServerWebAuthnSupport);
  const hydrated = useSyncExternalStore(subscribeHydrated, readHydrated, readServerHydrated);
  const [state, setState] = useState<LockState>(() => {
    const methods = serverMethods ?? DEFAULT_APP_LOCK_METHODS;
    if (serverLockState === "unlocked") return { kind: "unlocked", methods };
    if (serverLockState === "locked") return { kind: "locked", methods };
    return { kind: "checking" };
  });
  useExtensionReady(state.kind === "locked");
  const [view, setView] = useState<GateView>(() => {
    if (serverLockState !== "locked") return "checking";
    if (!serverMethods) return "checking";
    const methods = serverMethods;
    // Defer locking the view while passkey is enrolled so SSR (where WebAuthn is unavailable)
    // never freezes `view` to "pin" and flashes PIN for 2-3s before /status returns.
    if (methods.passkey) return "checking";
    return lockViewFor(methods, webAuthnOk);
  });
  const [createPinStep, setCreatePinStep] = useState<"enter" | "confirm">("enter");
  const [draftPin, setDraftPin] = useState("");
  const [migratePassword, setMigratePassword] = useState("");
  const [migratePasswordDone, setMigratePasswordDone] = useState(false);

  const [pin, setPin] = useState("");
  const [totp, setTotp] = useState("");
  const [resetOtp, setResetOtp] = useState("");
  const [resetStep, setResetStep] = useState<"otp" | "enter" | "confirm">("otp");
  const [resetDraftPin, setResetDraftPin] = useState("");
  const [resetNeedsFreshSignIn, setResetNeedsFreshSignIn] = useState(false);
  const [resetOtpSent, setResetOtpSent] = useState(false);
  const [pkRecovery, setPkRecovery] = useState<{ active: boolean; ready: boolean; readyAt: string | null } | null>(null);
  const [pkRecoveryStep, setPkRecoveryStep] = useState<"status" | "otp" | "enter" | "confirm">("status");
  const [pkRecoveryOtp, setPkRecoveryOtp] = useState("");
  const [pkRecoveryDraftPin, setPkRecoveryDraftPin] = useState("");
  const [pkRecoveryNeedsFreshSignIn, setPkRecoveryNeedsFreshSignIn] = useState(false);
  const [pkRecoveryOtpSent, setPkRecoveryOtpSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shakeKey, setShakeKey] = useState(0);
  const [passkeyAttempted, setPasskeyAttempted] = useState(false);
  // Bumped by the recovery card's Retry action to re-run the initial status check.
  const [statusCheckNonce, setStatusCheckNonce] = useState(0);
  // Set by the 4-second watchdog while the first status check is still in flight: the tab must
  // never sit on a non-interactive boot screen when the fetch stalls in a throttled tab.
  const [checkingStalled, setCheckingStalled] = useState(false);
  const extensionSurface = useExtensionSurface();
  const { isTma, webApp } = useTelegramWebApp();
  const { palette } = usePersonalization();
  // The TMA flag is read through a ref inside the server-status effects so a late Telegram SDK
  // injection never re-runs the check, while synchronous WebView detection ensures cold-launch
  // enforcement never misses the window while telegram-web-app.js is still downloading.
  const isTmaRef = useRef(isTma || isTelegramWebViewEnvironment());
  const webAppRef = useRef(webApp);
  const appLockRequiredRef = useRef(
    typeof serverAppLockRequired === "boolean"
      ? serverAppLockRequired
      : serverLockState === "locked" || Boolean(serverMethods?.pin),
  );
  const tmaConfirmedNotRequiredRef = useRef(serverAppLockRequired === false);
  // Bumped whenever Settings toggles App Lock on/off or changes the timeout so the idle-lock
  // and TMA close-lock effects tear down or re-arm immediately without a page reload.
  const [armingEpoch, setArmingEpoch] = useState(0);
  useEffect(() => {
    isTmaRef.current = isTma || isTelegramWebViewEnvironment();
    webAppRef.current = webApp;
  }, [isTma, webApp]);

  // Pre-paint cold-launch guard for Telegram Mini App: when the server saw a surviving unlock
  // cookie and passed serverLockState="unlocked", switch to "checking" synchronously before the
  // first client paint so protected Home content never flashes before /status resolves.
  // Frame-0-only demotion: the marker condition was dropped because sessionStorage survives
  // Telegram's warm-WebView reloads and can no longer vouch for continuous use. Only the initial
  // server-optimistic unlocked state is demoted - the ref disarms after the first resolution, so
  // an in-session PIN/passkey unlock never bounces back to checking. The server verdict is now
  // authoritative in one round trip thanks to launch-invalidation, making the optimistic paint
  // unnecessary in Telegram.
  const initialOptimisticUnlockedRef = useRef(state.kind === "unlocked");
  useLayoutEffect(() => {
    if (
      initialOptimisticUnlockedRef.current &&
      (isTmaRef.current || isTelegramWebViewEnvironment()) &&
      state.kind === "unlocked" &&
      !tmaConfirmedNotRequiredRef.current
    ) {
      isTmaRef.current = true;
      initialOptimisticUnlockedRef.current = false;
      setState({ kind: "checking" });
    }
  }, [state.kind]);
  const isMobileViewport = useSyncExternalStore(subscribeMobileViewport, readMobileViewport, () => false);
  const isCapacitor = typeof window !== "undefined" && Boolean((window as { Capacitor?: unknown }).Capacitor);
  const isCompactLockSurface = isCompactLockSurfaceEnv({ extensionSurface, isTma, isCapacitor, isMobileViewport });

  const lastActiveRef = useRef(0);
  const lastExtendRef = useRef(0);
  const methodsRef = useRef<AppLockMethods>({ passkey: false, pin: true, totp: false });
  const lastSharedWriteRef = useRef(0);
  const stateKindRef = useRef<LockState["kind"]>(state.kind);
  const userIdRef = useRef(userId);
  // Inactivity window in ms, driven by the user's Settings (`30 | 60 | 120 | 300` minutes) as
  // reported by `/api/security/app-lock/status` and `/extend` - never a hardcoded client constant.
  const windowMsRef = useRef(APP_LOCK_WINDOW_MS);

  useEffect(() => {
    userIdRef.current = userId;
  }, [userId]);

  const stampUser = useCallback(
    (payload: { locked: boolean; lastActiveAt: number; updatedAt: number }) => ({
      ...payload,
      ...(userIdRef.current ? { userId: userIdRef.current } : {}),
    }),
    [],
  );

  useEffect(() => {
    stateKindRef.current = state.kind;
    if (state.kind !== "checking") methodsRef.current = state.methods;
  }, [state]);

  const applyLocalLock = useCallback((methods: AppLockMethods) => {
    methodsRef.current = methods;
    setPasskeyAttempted(false);
    setPin("");
    setTotp("");
    setError(null);
    const hasWebAuthn = typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined";
    setView(lockViewFor(methods, hasWebAuthn));
    setState({ kind: "locked", methods });
  }, []);

  const lockNow = useCallback(async (methods: AppLockMethods) => {
    clearTmaAppLockAlive();
    writeSharedAppLockState(stampUser({ locked: true, lastActiveAt: lastActiveRef.current, updatedAt: Date.now() }));
    applyLocalLock(methods);
    await issueServerLock();
  }, [applyLocalLock, stampUser]);

  // The server says this account's App Lock is not armed: the shared partition must never keep a
  // stale `{ locked: true }` or idle-expired stigma that the idle monitor would read as a lock
  // trigger the moment it mounts (the 1s home <-> lock oscillation). Healing writes only when the
  // stored state is actually poisonous, so ordinary rechecks never spam the broadcast fan-out.
  const healUnarmedSharedState = useCallback((nowMs: number) => {
    lastActiveRef.current = nowMs;
    lastExtendRef.current = nowMs;
    const existing = readSharedAppLockState(userIdRef.current);
    if (!existing || existing.locked || isAppLockIdleExpired(existing.lastActiveAt, nowMs, windowMsRef.current)) {
      writeSharedAppLockState(stampUser({ locked: false, lastActiveAt: nowMs, updatedAt: nowMs }));
    }
  }, [stampUser]);

  // Initial server status check - gates children until verified. When the unlock hint was
  // present at mount the state already optimistically opened above; this fetch still confirms
  // the signed cookie and locks immediately when the server reports locked or expired.
  // The fetch is hard-aborted so a stalled request can never pin the gate in "checking", and a
  // locked answer that contradicts a fresh cross-tab unlock is re-verified once instead of
  // clobbering the shared state (and every other tab's lease) on a stale response.
  useEffect(() => {
    let cancelled = false;
    let staleTimer: ReturnType<typeof setTimeout> | null = null;
    const hasWebAuthn = typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined";

    const check = async (staleRetriesLeft: number) => {
      isTmaRef.current = isTmaRef.current || isTelegramWebViewEnvironment();
      try {
        const res = await extensionFetch("/api/security/app-lock/status", {
          credentials: "include",
          cache: "no-store",
          headers: tmaLaunchProofHeaders(),
          signal: appLockStatusSignal(),
        });
        if (!res.ok) {
          // Fail closed on unexpected errors: stay locked with PIN fallback rather than exposing data.
          if (!cancelled) {
            const fallback: AppLockMethods = { passkey: false, pin: true, totp: false };
            setView("pin");
            setState({ kind: "locked", methods: fallback });
          }
          return;
        }
        const data = (await res.json().catch(() => null)) as {
          required?: unknown;
          enabled?: boolean;
          timeoutMinutes?: number;
          unlocked?: unknown;
          locked?: boolean;
          hasPaymentPin?: boolean;
          expiresAt?: string | null;
          methods?: AppLockMethods;
        } | null;
        if (cancelled) return;
        // Fail closed on malformed/incomplete status payloads: never unlock or flash "Create your PIN".
        if (
          !data ||
          typeof data.required !== "boolean" ||
          typeof data.unlocked !== "boolean" ||
          !data.methods ||
          typeof data.methods.pin !== "boolean"
        ) {
          const fallback: AppLockMethods = { passkey: false, pin: true, totp: false };
          setView("pin");
          setState({ kind: "locked", methods: fallback });
          return;
        }
        const statusData = data as {
          required: boolean;
          enabled?: boolean;
          timeoutMinutes?: number;
          unlocked: boolean;
          locked?: boolean;
          hasPaymentPin?: boolean;
          expiresAt?: string | null;
          methods: AppLockMethods;
        };
        isTmaRef.current = isTmaRef.current || isTelegramWebViewEnvironment();
        methodsRef.current = statusData.methods;
        if (typeof statusData.timeoutMinutes === "number" && [30, 60, 120, 300].includes(statusData.timeoutMinutes)) {
          windowMsRef.current = statusData.timeoutMinutes * 60_000;
        }
        const now = Date.now();
        const shared = readSharedAppLockState(userId);
        // The server's `required` already encodes arming (any credential + switch on); a client-side
        // "no PIN" shortcut here is what let passkey-only and legacy-password accounts fall into Home.
        if (!statusData.required) {
          appLockRequiredRef.current = false;
          tmaConfirmedNotRequiredRef.current = true;
          healUnarmedSharedState(now);
          setState({ kind: "unlocked", methods: statusData.methods });
        } else {
          appLockRequiredRef.current = true;
          tmaConfirmedNotRequiredRef.current = false;
          const dateHdr = res.headers.get("date");
          const parsedDate = dateHdr ? Date.parse(dateHdr) : Number.NaN;
          const serverNowMs = Number.isFinite(parsedDate) ? parsedDate : undefined;
          const reconciled = reconcileAppLockWithServerStatus(statusData, shared, now, windowMsRef.current, serverNowMs);
          if (!reconciled.unlocked) {
            if (reconciled.staleLockResponse && staleRetriesLeft > 0) {
              // This answer was likely generated before another tab's unlock minted the lease:
              // re-verify against the server instead of locking on a stale response.
              staleTimer = setTimeout(() => {
                if (!cancelled) void check(staleRetriesLeft - 1);
              }, APP_LOCK_STALE_RECHECK_DELAY_MS);
              return;
            }
            if (!reconciled.staleLockResponse) {
              // Only a confident locked answer propagates; a still-suspect one locks this tab
              // locally without overwriting the shared state or wiping the server lease.
              if (!shared?.locked) writeSharedAppLockState(stampUser(reconciled.nextShared));
              if (reconciled.shouldLockServer) void issueServerLock();
            }
            setView(lockViewFor(statusData.methods, hasWebAuthn));
            setState({ kind: "locked", methods: statusData.methods });
          } else if (isTmaRef.current && !hasTmaAppLockAliveMarker()) {
            // Telegram Mini App cold-launch invariant: the WebView was closed and reopened (or
            // restarted after a kill), because a live unlocked session always carries the
            // sessionStorage marker. The cookie jar surviving in the Telegram client must never
            // reopen the app by itself - force the lock server-side and locally, exactly as if
            // the close beacon had fired.
            clearTmaAppLockAlive();
            writeSharedAppLockState(stampUser({ locked: true, lastActiveAt: 0, updatedAt: now }));
            void issueServerLock();
            setView(lockViewFor(statusData.methods, hasWebAuthn));
            setState({ kind: "locked", methods: statusData.methods });
          } else {
            lastActiveRef.current = reconciled.nextShared.lastActiveAt;
            lastExtendRef.current = now;
            if (!shared || shared.locked || shared.lastActiveAt < reconciled.nextShared.lastActiveAt || shared.userId !== userId) {
              writeSharedAppLockState(stampUser(reconciled.nextShared));
            }
            if (isTmaRef.current) markTmaAppLockAlive();
            setState({ kind: "unlocked", methods: statusData.methods });
          }
        }
      } catch {
        if (!cancelled) {
          const fallback: AppLockMethods = { passkey: false, pin: true, totp: false };
          setView("pin");
          setState({ kind: "locked", methods: fallback });
        }
      }
    };
    void check(1);

    return () => {
      cancelled = true;
      if (staleTimer) clearTimeout(staleTimer);
    };
  }, [userId, stampUser, statusCheckNonce, healUnarmedSharedState]);

  // Leaving the checking state always clears the watchdog escalation (render-phase reset,
  // so a resolved check can never flash the recovery card).
  const [prevStateKind, setPrevStateKind] = useState(state.kind);
  if (prevStateKind !== state.kind) {
    setPrevStateKind(state.kind);
    if (state.kind !== "checking" && checkingStalled) setCheckingStalled(false);
  }

  // Watchdog: the initial status check must resolve - one way or another - within a hard bound.
  // Past it, the gate escalates from the boot screen to an interactive recovery card.
  useEffect(() => {
    if (state.kind !== "checking") return;
    const timer = setTimeout(() => setCheckingStalled(true), APP_LOCK_CHECKING_WATCHDOG_MS);
    return () => clearTimeout(timer);
  }, [state.kind, statusCheckNonce]);

  // Cross-tab lock events are authoritative in every tab. Unlock broadcasts only trigger
  // a fresh server status check - they never unlock sensitive content by themselves.
  useEffect(() => {
    let channel: BroadcastChannel | null = null;
    const recheckServerUnlock = () => {
      isTmaRef.current = isTmaRef.current || isTelegramWebViewEnvironment();
      void extensionFetch("/api/security/app-lock/status", {
        credentials: "include",
        cache: "no-store",
        headers: tmaLaunchProofHeaders(),
        signal: appLockStatusSignal(),
      })
        .then(async (res) => {
          if (!res.ok) return;
          const raw = (await res.json().catch(() => null)) as {
            required?: unknown;
            enabled?: boolean;
            timeoutMinutes?: number;
            unlocked?: unknown;
            locked?: boolean;
            hasPaymentPin?: boolean;
            expiresAt?: string | null;
            methods?: AppLockMethods;
          } | null;
          if (
            !raw ||
            typeof raw.required !== "boolean" ||
            typeof raw.unlocked !== "boolean" ||
            !raw.methods ||
            typeof raw.methods.pin !== "boolean"
          ) {
            return;
          }
          const data = raw as {
            required: boolean;
            enabled?: boolean;
            timeoutMinutes?: number;
            unlocked: boolean;
            locked?: boolean;
            hasPaymentPin?: boolean;
            expiresAt?: string | null;
            methods: AppLockMethods;
          };
          isTmaRef.current = isTmaRef.current || isTelegramWebViewEnvironment();
          methodsRef.current = data.methods;
          if (typeof data.timeoutMinutes === "number" && [30, 60, 120, 300].includes(data.timeoutMinutes)) {
            windowMsRef.current = data.timeoutMinutes * 60_000;
          }
          if (!data.required) {
            appLockRequiredRef.current = false;
            tmaConfirmedNotRequiredRef.current = true;
            healUnarmedSharedState(Date.now());
            setState({ kind: "unlocked", methods: data.methods });
            return;
          }
          appLockRequiredRef.current = true;
          tmaConfirmedNotRequiredRef.current = false;
          const now = Date.now();
          const currentShared = readSharedAppLockState(userIdRef.current);
          const dateHdr = res.headers.get("date");
          const parsedDate = dateHdr ? Date.parse(dateHdr) : Number.NaN;
          const serverNowMs = Number.isFinite(parsedDate) ? parsedDate : undefined;
          const reconciled = reconcileAppLockWithServerStatus(data, currentShared, now, windowMsRef.current, serverNowMs);
          if (reconciled.unlocked) {
            if (isTmaRef.current && !hasTmaAppLockAliveMarker()) {
              // Cold TMA WebView without an explicit in-session unlock marker must never be
              // unlocked by focus/visibility/BroadcastChannel rechecks while POST /lock is in
              // flight - only explicit verification in this WebView (markUnlocked) may unlock.
              clearTmaAppLockAlive();
              writeSharedAppLockState(stampUser({ locked: true, lastActiveAt: 0, updatedAt: now }));
              void issueServerLock();
              return;
            }
            lastActiveRef.current = reconciled.nextShared.lastActiveAt;
            lastExtendRef.current = now;
            if (!currentShared || currentShared.locked || currentShared.lastActiveAt < reconciled.nextShared.lastActiveAt) {
              writeSharedAppLockState(stampUser(reconciled.nextShared), { broadcastExtension: false });
            }
            if (stateKindRef.current === "locked") {
              setState({ kind: "unlocked", methods: data.methods });
            }
          } else if (reconciled.staleLockResponse) {
            // A locked answer contradicting a fresh cross-tab unlock is inconclusive: never
            // lock this tab (or propagate the lock) on a stale response - the next sync event
            // or focus revalidation settles it against the server.
            return;
          } else if (stateKindRef.current === "unlocked") {
            applyLocalLock(data.methods);
          }
        })
        .catch(() => null);
    };
    const handleSharedUpdate = (next: ReturnType<typeof readSharedAppLockState>) => {
      if (!next) return;
      if (userIdRef.current && next.userId && next.userId !== userIdRef.current) return;
      const now = Date.now();
      if (isSharedAppLockBlocked(next, now, windowMsRef.current)) {
        const currentMethods = methodsRef.current;
        if (!appLockRequiredRef.current || (!currentMethods.pin && !currentMethods.passkey && !currentMethods.totp && currentMethods.legacyPassword !== true)) {
          return;
        }
        applyLocalLock(currentMethods);
      } else {
        lastActiveRef.current = Math.max(lastActiveRef.current, next.lastActiveAt);
        if (stateKindRef.current === "locked") recheckServerUnlock();
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === APP_LOCK_STORAGE_KEY) handleSharedUpdate(parseSharedAppLockState(event.newValue));
    };
    const onExternal = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      const parsed =
        typeof detail === "string"
          ? parseSharedAppLockState(detail)
          : typeof detail === "object" && detail !== null
            ? parseSharedAppLockState(JSON.stringify(detail))
            : null;
      handleSharedUpdate(parsed ?? readSharedAppLockState());
    };
    const onFocusOrVisible = () => {
      if (document.visibilityState !== "hidden" && stateKindRef.current === "locked") {
        recheckServerUnlock();
      }
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(APP_LOCK_EXTERNAL_EVENT, onExternal);
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    // Unified session-sync fan-out: the same App Lock state change arrives over
    // BroadcastChannel("fazer:session-sync") or its storage-event fallback ping, so tabs
    // without working BroadcastChannel still converge. Unlock notices only revalidate
    // against the server - they never unlock sensitive content by themselves.
    const unsubscribeSync = subscribeSessionSync((message) => {
      if (message.type !== "app-lock") return;
      handleSharedUpdate({
        locked: message.locked,
        lastActiveAt: message.lastActiveAt,
        updatedAt: message.updatedAt,
        ...(message.userId ? { userId: message.userId } : {}),
      });
    });
    try {
      channel = new BroadcastChannel(APP_LOCK_CHANNEL);
      channel.onmessage = (event) => {
        if (typeof event.data === "object" && event.data !== null) handleSharedUpdate(parseSharedAppLockState(JSON.stringify(event.data)));
      };
    } catch {
      channel = null;
    }
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(APP_LOCK_EXTERNAL_EVENT, onExternal);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      unsubscribeSync();
      channel?.close();
    };
  }, [applyLocalLock, stampUser, healUnarmedSharedState]);

  // Inactivity auto-lock monitor while unlocked: activity events + 30-min wall-clock check on focus/visibility.
  useEffect(() => {
    if (state.kind !== "unlocked") return;
    // Never arm lock machinery for an account the server says is unarmed (App Lock switched off):
    // these timers and heartbeats were the source of the 30-minute re-lock users saw with the
    // feature off. The server re-engages enforcement the moment the switch flips back on.
    if (!appLockRequiredRef.current) return;
    const methods = state.methods;
    if (!methods.pin && !methods.passkey && !methods.totp && methods.legacyPassword !== true) return;

    const initialShared = readSharedAppLockState(userIdRef.current);
    if (isSharedAppLockBlocked(initialShared, Date.now(), windowMsRef.current)) {
      queueMicrotask(() => void lockNow(methods));
      return;
    }
    lastActiveRef.current = Math.max(lastActiveRef.current, initialShared?.lastActiveAt ?? 0) || Date.now();

    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      const remaining = Math.max(0, windowMsRef.current - (Date.now() - lastActiveRef.current));
      timer = setTimeout(() => {
        void lockNow(methods);
      }, remaining);
    };

    const recordActivity = () => {
      const now = Date.now();
      const shared = readSharedAppLockState(userIdRef.current);
      if (isSharedAppLockBlocked(shared, now, windowMsRef.current) || isAppLockIdleExpired(lastActiveRef.current, now, windowMsRef.current)) {
        void lockNow(methods);
        return;
      }
      lastActiveRef.current = now;
      schedule();
      if (now - lastSharedWriteRef.current >= APP_LOCK_SYNC_THROTTLE_MS) {
        lastSharedWriteRef.current = now;
        writeSharedAppLockState({ locked: false, lastActiveAt: now, updatedAt: now, ...(userIdRef.current ? { userId: userIdRef.current } : {}) });
      }
      if (now - lastExtendRef.current >= APP_LOCK_EXTEND_THROTTLE_MS) {
        lastExtendRef.current = now;
        void extensionFetch("/api/security/app-lock/extend", { method: "POST", credentials: "include", cache: "no-store" })
          .then(async (res) => {
            if (res.status === 401) {
              // A missing/expired lease only means "locked" while the feature is armed. The server
              // now answers unarmed accounts with 200, but a mid-session disarm can still race this
              // heartbeat - never lock on a 401 the arming rule disowns.
              if (appLockRequiredRef.current) void lockNow(methods);
              return;
            }
            if (res.ok) {
              const body = (await res.json().catch(() => null)) as { timeoutMinutes?: number } | null;
              if (body && typeof body.timeoutMinutes === "number" && [30, 60, 120, 300].includes(body.timeoutMinutes)) {
                windowMsRef.current = body.timeoutMinutes * 60_000;
              }
            }
          })
          .catch(() => null);
      }
    };

    const checkWallClock = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      const shared = readSharedAppLockState(userIdRef.current);
      const effective = shared && !shared.locked ? Math.max(lastActiveRef.current, shared.lastActiveAt) : lastActiveRef.current;
      if (isSharedAppLockBlocked(shared, now, windowMsRef.current) || isAppLockIdleExpired(effective, now, windowMsRef.current)) {
        void lockNow(methods);
      } else {
        lastActiveRef.current = effective;
        schedule();
      }
    };

    schedule();
    const events: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "touchstart", "scroll"];
    for (const ev of events) window.addEventListener(ev, recordActivity, { passive: true });
    document.addEventListener("visibilitychange", checkWallClock);
    window.addEventListener("focus", checkWallClock);

    return () => {
      if (timer) clearTimeout(timer);
      for (const ev of events) window.removeEventListener(ev, recordActivity);
      document.removeEventListener("visibilitychange", checkWallClock);
      window.removeEventListener("focus", checkWallClock);
    };
  }, [state, lockNow, armingEpoch]);

  // Listen for live Settings updates (App Lock toggle / timeout change) so disarming App Lock
  // tears down TMA close-lock and idle-lock listeners immediately instead of flashing on return.
  useEffect(() => {
    const onSettingsUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ appLockEnabled?: boolean; appLockTimeoutMinutes?: number } | undefined>)
        .detail;
      if (
        typeof detail?.appLockTimeoutMinutes === "number" &&
        [30, 60, 120, 300].includes(detail.appLockTimeoutMinutes)
      ) {
        windowMsRef.current = detail.appLockTimeoutMinutes * 60_000;
      }
      if (detail?.appLockEnabled === false) {
        appLockRequiredRef.current = false;
        tmaConfirmedNotRequiredRef.current = true;
        healUnarmedSharedState(Date.now());
        setArmingEpoch((n) => n + 1);
        if (stateKindRef.current === "locked") {
          setState({ kind: "unlocked", methods: methodsRef.current });
        }
      } else if (detail?.appLockEnabled === true) {
        const hasMethod = Boolean(
          methodsRef.current.pin ||
            methodsRef.current.passkey ||
            methodsRef.current.totp ||
            methodsRef.current.legacyPassword === true,
        );
        appLockRequiredRef.current = hasMethod;
        tmaConfirmedNotRequiredRef.current = !hasMethod;
        setArmingEpoch((n) => n + 1);
      }
    };
    window.addEventListener("fazer:settings-updated", onSettingsUpdated);
    return () => window.removeEventListener("fazer:settings-updated", onSettingsUpdated);
  }, [healUnarmedSharedState]);

  // Late Telegram SDK injection safety net: if isTma only flips true after /status already
  // unlocked without a cold-launch alive marker, force-lock immediately.
  useEffect(() => {
    if (!isTma || state.kind !== "unlocked" || !appLockRequiredRef.current || hasTmaAppLockAliveMarker()) return;
    clearTmaAppLockAlive();
    writeSharedAppLockState(stampUser({ locked: true, lastActiveAt: 0, updatedAt: Date.now() }));
    void issueServerLock();
    applyLocalLock(methodsRef.current);
  }, [isTma, state.kind, applyLocalLock, stampUser]);

  // Telegram Mini App close-and-reopen invariant: while unlocked inside Telegram, any close or
  // backgrounding of the WebView (visibilitychange to hidden, pagehide, or the SDK's deactivated
  // event) force-locks immediately - a sendBeacon plus a keepalive fetch so the server-side
  // lockedAt lands even while the page is dying, and the local gate drops at once. Reopening then
  // always faces the full-screen TMA lock, because the server state, the cleared cookie, and the
  // wiped sessionStorage marker all agree.
  useEffect(() => {
    const tmaActive = isTma || isTelegramWebViewEnvironment();
    if (!tmaActive || state.kind !== "unlocked") return;
    const methods = state.methods;
    if (!appLockRequiredRef.current || (!methods.pin && !methods.passkey && !methods.totp && methods.legacyPassword !== true)) return;
    let fired = false;
    const lockForClose = () => {
      if (fired || !appLockRequiredRef.current) return;
      fired = true;
      clearTmaAppLockAlive();
      try {
        navigator.sendBeacon?.("/api/security/app-lock/lock", new Blob(["{}"], { type: "application/json" }));
      } catch {
        // sendBeacon unsupported or blocked - the keepalive fetch below still fires.
      }
      void extensionFetch("/api/security/app-lock/lock", { method: "POST", credentials: "include", cache: "no-store", keepalive: true }).catch(() => null);
      writeSharedAppLockState(stampUser({ locked: true, lastActiveAt: lastActiveRef.current, updatedAt: Date.now() }));
      applyLocalLock(methods);
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") lockForClose();
    };
    const onPageHide = () => lockForClose();
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);
    const eventsApi = webAppRef.current as
      | { onEvent?: (event: string, cb: () => void) => void; offEvent?: (event: string, cb: () => void) => void }
      | null;
    try {
      eventsApi?.onEvent?.("deactivated", lockForClose);
    } catch {
      // Older Telegram SDKs lack onEvent - visibilitychange and pagehide still cover the close.
    }
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onPageHide);
      try {
        eventsApi?.offEvent?.("deactivated", lockForClose);
      } catch {
        // best-effort cleanup
      }
    };
  }, [isTma, state, applyLocalLock, stampUser, armingEpoch]);

  const markUnlocked = useCallback((methods: AppLockMethods) => {
    const now = Date.now();
    lastServerLockIssuedAt = 0;
    methodsRef.current = methods;
    lastActiveRef.current = now;
    lastExtendRef.current = now;
    lastSharedWriteRef.current = now;
    if (isTmaRef.current || isTelegramWebViewEnvironment()) markTmaAppLockAlive();
    writeSharedAppLockState(stampUser({ locked: false, lastActiveAt: now, updatedAt: now }));
    markWalletNeedsPostUnlockRefresh();
    setPin("");
    setDraftPin("");
    setCreatePinStep("enter");
    setTotp("");
    setError(null);
    setState({ kind: "unlocked", methods });
    onUnlocked?.();
  }, [stampUser, onUnlocked]);

  const verifyPasskey = useCallback(async () => {
    if (state.kind !== "locked" || busy || isPasskeyCeremonyInFlight()) return;
    setBusy(true);
    setError(null);
    try {
      let assertion;
      let sessionExpired = false;
      try {
        assertion = await runPasskeyAuthentication(async () => {
          const optRes = await extensionFetch("/api/auth/2fa/verify/passkey/options", {
            method: "POST",
            credentials: "include",
            cache: "no-store",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ mode: "login" }),
          });
          const optBody = (await optRes.json().catch(() => null)) as {
            options?: PublicKeyCredentialRequestOptionsJSON;
            error?: { code?: string; message?: string };
          } | null;
          if (!optRes.ok || !optBody?.options) {
            if (optRes.status === 401 && optBody?.error?.code !== "PASSKEY_INVALID") sessionExpired = true;
            throw new PasskeyError("failed", optBody?.error?.message ?? "Could not start passkey verification.");
          }
          return optBody.options;
        }, "Preparing passkey...");
      } catch (err) {
        if (sessionExpired) {
          setError("Your session expired. Sign in again to continue.");
          requestSessionRefresh();
        } else if (state.methods.pin) {
          setPin("");
          setView("pin");
          setError("Use your 6-digit Payment PIN below.");
        } else if (err instanceof PasskeyError) {
          setError(err.reason === "cancelled" ? "Passkey verification timed out or was cancelled. Tap to try again." : err.message);
        } else {
          setError("Connection error. Please try again.");
        }
        return;
      }

      const verRes = await extensionFetch("/api/security/app-lock/verify", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "passkey", assertion }),
      });
      if (!verRes.ok) {
        const body = (await verRes.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        if (verRes.status === 401 && body?.error?.code !== "PASSKEY_INVALID") {
          setError("Your session expired. Sign in again to continue.");
          requestSessionRefresh();
          return;
        }
        setError(body?.error?.message ?? "Passkey verification failed. Try again.");
        return;
      }
      markUnlocked(state.methods);
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setBusy(false);
      setPasskeyAttempted(true);
    }
  }, [state, busy, markUnlocked]);

  // WebAuthn must never fire on mount, on the 30-minute auto-lock, or on a
  // visibilitychange lock transition: the sheet stays in an idle ready state and
  // only an explicit tap on "Verify with Passkey" (or picking the passkey row in
  // the method chooser) starts the ceremony, which also preserves user activation.

  async function verifyPin(code: string) {
    if (state.kind !== "locked" || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await extensionFetch("/api/security/app-lock/verify", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "pin", pin: code }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        if (res.status === 401 && body?.error?.code !== "PASSKEY_INVALID") {
          setError("Your session expired. Sign in again to continue.");
          requestSessionRefresh();
          setPin("");
          return;
        }
        const msg = body?.error?.message ?? "Incorrect PIN. Try again.";
        if (res.status === 409 || body?.error?.code === "PIN_NOT_SET" || /no payment pin is set/i.test(msg)) {
          setDraftPin("");
          setCreatePinStep("enter");
          setPin("");
          setError(null);
          setView(state.methods.legacyPassword === true ? "migrate-pin" : "create-pin");
          return;
        }
        setError(msg);
        setPin("");
        setShakeKey((k) => k + 1);
        return;
      }
      markUnlocked(state.methods);
    } catch {
      setError("Could not verify your PIN. Check your connection and try again.");
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  function submitMigratePassword() {
    if (state.kind !== "locked" || busy) return;
    if (migratePassword.length === 0) {
      setError("Enter your Security Password.");
      setShakeKey((k) => k + 1);
      return;
    }
    setError(null);
    setPin("");
    setDraftPin("");
    setCreatePinStep("enter");
    setMigratePasswordDone(true);
  }

  async function handleCreatePin(entered: string) {
    if (state.kind !== "locked" || busy) return;
    if (createPinStep === "enter") {
      const problem = pinProblem(entered);
      if (problem) {
        setError(problem);
        setPin("");
        setShakeKey((k) => k + 1);
        return;
      }
      setDraftPin(entered);
      setPin("");
      setError(null);
      setCreatePinStep("confirm");
      return;
    }

    if (entered !== draftPin) {
      setError("PINs did not match. Try again.");
      setDraftPin("");
      setPin("");
      setCreatePinStep("enter");
      setShakeKey((k) => k + 1);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      if (state.methods.legacyPassword === true && !state.methods.pin) {
        // Legacy Security Password accounts never take the bare create-PIN path: the upgrade
        // proves the existing password server-side and only then mints the unlock cookie.
        const migrateRes = await extensionFetch("/api/security/app-lock/verify", {
          method: "POST",
          credentials: "include",
          cache: "no-store",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method: "migrate_pin", currentPassword: migratePassword, newPin: entered }),
        });
        if (!migrateRes.ok) {
          const body = (await migrateRes.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
          setDraftPin("");
          setPin("");
          setCreatePinStep("enter");
          if (migrateRes.status === 403 || body?.error?.code === "PASSWORD_INVALID") {
            setMigratePassword("");
            setMigratePasswordDone(false);
          }
          setError(body?.error?.message ?? "Could not upgrade to a PIN. Try again.");
          setShakeKey((k) => k + 1);
          return;
        }
        setMigratePassword("");
        setMigratePasswordDone(false);
        markUnlocked({ ...state.methods, pin: true, legacyPassword: false });
        return;
      }
      const res = await fetch("/api/pin", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pin: entered }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        if (res.status === 423 || body?.error?.code === "APP_LOCK_REQUIRED") {
          setPin("");
          setDraftPin("");
          setCreatePinStep("enter");
          setView(lockViewFor(state.methods, webAuthnOk));
          setError("Unlock Fazer to continue.");
          return;
        }
        if (body?.error?.code === "PIN_ALREADY_SET") {
          setPin("");
          setDraftPin("");
          setCreatePinStep("enter");
          setView("pin");
          setError("A Payment PIN is already set. Enter it to unlock.");
          return;
        }
        if (res.status === 403 || body?.error?.code === "FRESH_SIGN_IN_REQUIRED") {
          window.location.assign("/setup");
          return;
        }
        setError(body?.error?.message ?? "Could not set your Payment PIN. Try again.");
        setDraftPin("");
        setPin("");
        setCreatePinStep("enter");
        setShakeKey((k) => k + 1);
        return;
      }
      markUnlocked({ ...state.methods, pin: true });
    } catch {
      setError("Could not save your PIN. Check your connection and try again.");
      setDraftPin("");
      setPin("");
      setCreatePinStep("enter");
    } finally {
      setBusy(false);
    }
  }

  async function verifyTotp(e?: React.FormEvent, codeOverride?: string) {
    e?.preventDefault();
    if (state.kind !== "locked" || busy) return;
    const clean = (codeOverride ?? totp).replace(/\D/g, "");
    if (clean.length !== 6) {
      setError("Enter the 6-digit code from your authenticator app.");
      setShakeKey((k) => k + 1);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await extensionFetch("/api/security/app-lock/verify", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "totp", code: clean }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        if (res.status === 401 && body?.error?.code !== "PASSKEY_INVALID") {
          setError("Your session expired. Sign in again to continue.");
          requestSessionRefresh();
          setTotp("");
          return;
        }
        setError(body?.error?.message ?? "That code did not work. Try again.");
        setTotp("");
        setShakeKey((k) => k + 1);
        return;
      }
      markUnlocked(state.methods);
    } catch {
      setError("Could not verify your code. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function chooseMethod(method: GateView) {
    setError(null);
    setPin("");
    setTotp("");
    setView(method);
    if (method === "passkey") {
      void verifyPasskey();
    }
  }

  async function startForgotPin(resend = false) {
    if (busy) return;
    if (!resend) {
      setView("forgot-pin");
      setResetStep("otp");
      setResetOtp("");
      setResetDraftPin("");
      setPin("");
      setResetNeedsFreshSignIn(false);
      setResetOtpSent(false);
    }
    setBusy(true);
    setError(null);
    try {
      const res = await extensionFetch("/api/pin/reset", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "send-otp" }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        if (body?.error?.code === "FRESH_SIGN_IN_REQUIRED") {
          setResetNeedsFreshSignIn(true);
          setError(body.error.message ?? "Sign in again to reset your Payment PIN.");
          return;
        }
        setError(body?.error?.message ?? "Could not send verification code.");
        return;
      }
      setResetOtpSent(true);
    } catch {
      setError("Could not send verification code. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  async function handleForgotPinEntry(entered: string) {
    if (state.kind !== "locked" || busy) return;
    if (resetStep === "enter") {
      const problem = pinProblem(entered);
      if (problem) {
        setError(problem);
        setPin("");
        setShakeKey((k) => k + 1);
        return;
      }
      setResetDraftPin(entered);
      setResetStep("confirm");
      setPin("");
      setError(null);
      return;
    }
    if (entered !== resetDraftPin) {
      setError("PINs do not match.");
      setPin("");
      setShakeKey((k) => k + 1);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await extensionFetch("/api/pin/reset", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "complete", otp: resetOtp.trim(), newPin: entered }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        if (body?.error?.code === "FRESH_SIGN_IN_REQUIRED") {
          setResetNeedsFreshSignIn(true);
          setError(body.error.message ?? "Sign in again to reset your Payment PIN.");
          return;
        }
        setError(body?.error?.message ?? "Could not reset Payment PIN.");
        setPin("");
        setResetStep("otp");
        setShakeKey((k) => k + 1);
        return;
      }
      markUnlocked(state.methods);
    } catch {
      setError("Could not reset Payment PIN. Check your connection.");
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  const loadPasskeyRecoveryStatus = useCallback(async () => {
    try {
      const res = await extensionFetch("/api/passkey/recovery", {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return null;
      const body = (await res.json().catch(() => null)) as {
        active?: boolean;
        ready?: boolean;
        readyAt?: string | null;
      } | null;
      if (!body || typeof body.active !== "boolean") return null;
      const next = { active: body.active, ready: body.active && body.ready === true, readyAt: body.readyAt ?? null };
      if (!next.active) {
        setPkRecoveryDraftPin("");
        setPin("");
      }
      setPkRecovery(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  const lockedWithPasskey = state.kind === "locked" && state.methods.passkey;
  useEffect(() => {
    if (!lockedWithPasskey) return;
    let active = true;
    void extensionFetch("/api/passkey/recovery", {
      method: "GET",
      credentials: "include",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok || !active) return;
        const body = (await res.json().catch(() => null)) as {
          active?: boolean;
          ready?: boolean;
          readyAt?: string | null;
        } | null;
        if (!body || typeof body.active !== "boolean" || !active) return;
        setPkRecovery({ active: body.active, ready: Boolean(body.ready), readyAt: body.readyAt ?? null });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [lockedWithPasskey]);

  async function sendPasskeyRecoveryOtp() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setPkRecoveryNeedsFreshSignIn(false);
    try {
      const res = await extensionFetch("/api/passkey/recovery", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "send-otp" }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        if (body?.error?.code === "FRESH_SIGN_IN_REQUIRED") {
          setPkRecoveryNeedsFreshSignIn(true);
          setError(body.error.message ?? "Sign in again to start passkey recovery.");
          return;
        }
        setError(body?.error?.message ?? "Could not send verification code.");
        return;
      }
      setPkRecoveryOtpSent(true);
    } catch {
      setError("Could not send verification code. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  const [recoveryMinutes, setRecoveryMinutes] = useState<number | null>(null);
  useEffect(() => {
    if (view !== "passkey-recovery" || !pkRecovery?.active) return;
    const readyAt = Date.parse(pkRecovery.readyAt ?? "");
    const refresh = () => {
      if (document.visibilityState === "visible") void loadPasskeyRecoveryStatus();
    };
    const tick = () => {
      if (document.hidden || !Number.isFinite(readyAt)) return;
      const remaining = Math.max(0, Math.ceil((readyAt - Date.now()) / 60000));
      setRecoveryMinutes(remaining);
      if (!remaining && !pkRecovery.ready) { window.clearInterval(timer); refresh(); }
    };
    const timer = pkRecovery.ready ? undefined : window.setInterval(tick, 60000);
    const start = window.setTimeout(tick, 0);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(start);
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [view, pkRecovery?.active, pkRecovery?.ready, pkRecovery?.readyAt, loadPasskeyRecoveryStatus]);

  async function openPasskeyRecovery() {
    setPkRecoveryStep("status");
    setRecoveryMinutes(null);
    setView("passkey-recovery");
    setError(null);
    setPin("");
    setPkRecoveryOtp("");
    setPkRecoveryDraftPin("");
    setPkRecoveryNeedsFreshSignIn(false);
    setPkRecoveryOtpSent(false);
    const latest = await loadPasskeyRecoveryStatus();
    if (!latest) {
      setError("Could not check recovery. Try again.");
      return;
    }
    if (latest.active) {
      setPkRecoveryStep("status");
      return;
    }
    setPkRecoveryStep("otp");
    await sendPasskeyRecoveryOtp();
  }

  async function startPasskeyRecoveryWithOtp() {
    if (busy || pkRecoveryOtp.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      const res = await extensionFetch("/api/passkey/recovery", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "start", otp: pkRecoveryOtp.trim() }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        if (body?.error?.code === "FRESH_SIGN_IN_REQUIRED") {
          setPkRecoveryNeedsFreshSignIn(true);
          setError(body.error.message ?? "Sign in again to start passkey recovery.");
          return;
        }
        setError(body?.error?.message ?? "Invalid or expired verification code.");
        return;
      }
      const status = (await res.json().catch(() => null)) as { active?: boolean; ready?: boolean; readyAt?: string | null } | null;
      setPkRecovery({ active: true, ready: Boolean(status?.ready), readyAt: status?.readyAt ?? null });
      setPkRecoveryStep("status");
      setPkRecoveryOtp("");
    } catch {
      setError("Could not start passkey recovery. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  async function cancelActivePasskeyRecovery() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await extensionFetch("/api/passkey/recovery", {
        method: "DELETE",
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) {
        setError("Could not cancel passkey recovery. Try again.");
        return;
      }
      const result = await res.json();
      setPkRecovery({ active: false, ready: false, readyAt: null });
      if (!result.cancelled) {
        setError("Recovery is no longer active.");
        return;
      }
      setView("passkey");
    } catch {
      setError("Could not cancel passkey recovery. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  async function handlePasskeyRecoveryPinEntry(entered: string) {
    if (state.kind !== "locked" || busy) return;
    if (pkRecoveryStep === "enter") {
      const problem = pinProblem(entered);
      if (problem) {
        setError(problem);
        setPin("");
        setShakeKey((k) => k + 1);
        return;
      }
      setPkRecoveryDraftPin(entered);
      setPkRecoveryStep("confirm");
      setPin("");
      setError(null);
      return;
    }
    if (entered !== pkRecoveryDraftPin) {
      setError("PINs do not match.");
      setPin("");
      setShakeKey((k) => k + 1);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await extensionFetch("/api/passkey/recovery", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "complete", newPin: entered }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        if (body?.error?.code === "FRESH_SIGN_IN_REQUIRED") {
          setPkRecoveryNeedsFreshSignIn(true);
          setError(body.error.message ?? "Sign in again to complete passkey recovery.");
          return;
        }
        setError(body?.error?.message ?? "Could not complete passkey recovery.");
        setPin("");
        setPkRecoveryStep("status");
        setShakeKey((k) => k + 1);
        return;
      }
      setPkRecovery({ active: false, ready: false, readyAt: null });
      const result = await res.json();
      if (result.recovered !== true || result.unlocked !== true) throw new Error("Recovery incomplete");
      setPkRecoveryDraftPin("");
      setPkRecoveryOtp("");
      requestSessionRefresh();
      markUnlocked({ ...state.methods, passkey: false, pin: true });
    } catch {
      setError("Could not complete passkey recovery. Check your connection.");
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    clearTmaAppLockAlive();
    writeSharedAppLockState({ locked: true, lastActiveAt: 0, updatedAt: Date.now() });
    try {
      await issueServerLock();
      await fetch("/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => null);
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  }

  if (state.kind === "unlocked") {
    return <>{children}</>;
  }

  // While the initial unlock status check is in flight (no unlock hint), render ONLY the
  // branded Fazer boot screen - the FAZER_WIZARD sheet must never flash before the server
  // definitively reports locked, and no Sign out control floats over a checking gate.
  // Hard invariant: past the watchdog this can never be a dead end - a throttled background
  // tab whose `/status` fetch stalls gets an interactive recovery card instead.
  if (state.kind === "checking") {
    if (!checkingStalled) return <FazerBootScreen />;
    return (
      <SessionRecoveryCard
        testId="app-lock-recovery"
        title="Still checking your lock status"
        signingOut={signingOut}
        onRetry={() => {
          setCheckingStalled(false);
          setStatusCheckNonce((nonce) => nonce + 1);
        }}
        onSignOut={() => void handleSignOut()}
      />
    );
  }

  const methods: AppLockMethods =
    state.kind === "locked" ? state.methods : { passkey: false, pin: true, totp: false };

  // Never flash PIN during SSR/hydration while passkey is enrolled (WebAuthn support is only known
  // client-side) or while serverMethods were omitted and /status has not answered yet.
  if (view === "checking" && ((!hydrated && methods.passkey) || (!serverMethods && state.methods === DEFAULT_APP_LOCK_METHODS))) {
    return <FazerBootScreen />;
  }

  const available: { id: AppLockView | "migrate-pin"; label: string; icon: typeof Fingerprint }[] = [];
  if (methods.passkey && webAuthnOk) available.push({ id: "passkey", label: "Verify with Passkey", icon: Fingerprint });
  if (methods.legacyPassword === true && !methods.pin) available.push({ id: "migrate-pin", label: "Verify with Security Password", icon: KeyRound });
  if (methods.pin) available.push({ id: "pin", label: "Verify with 6-Digit PIN", icon: KeyRound });
  if (methods.totp) available.push({ id: "totp", label: "Verify with Authenticator App", icon: ShieldCheck });

  const effectiveView: GateView =
    view === "checking" || (view === "pin" && !methods.pin) ? lockViewFor(methods, webAuthnOk) : view;

  const hasAlternatives = available.length > 1;
  const backTarget: GateView | null =
    effectiveView === "forgot-pin"
      ? "pin"
      : effectiveView === "passkey-recovery"
        ? "passkey"
        : effectiveView !== "choose" && effectiveView !== "create-pin" && hasAlternatives
          ? "choose"
          : null;

  // The per-state prompt is the sheet's primary heading - there is no separate title line.
  const heading =
    effectiveView === "passkey-recovery"
      ? pkRecoveryNeedsFreshSignIn
        ? "Sign in again for recovery"
        : pkRecoveryStep !== "otp" && !pkRecovery?.active
          ? "Passkey recovery"
          : pkRecoveryStep === "status"
          ? pkRecovery?.ready
            ? "Passkey recovery ready"
            : "Passkey recovery in progress"
          : pkRecoveryStep === "otp"
            ? "Verify email to recover account"
            : pkRecoveryStep === "confirm"
              ? "Confirm your new Payment PIN"
              : "Create your new Payment PIN"
      : effectiveView === "forgot-pin"
      ? resetNeedsFreshSignIn
        ? "Sign in again to reset PIN"
        : resetStep === "otp"
          ? "Enter your email reset code"
          : resetStep === "confirm"
            ? "Confirm your new Payment PIN"
            : "Create your new Payment PIN"
      : effectiveView === "passkey"
      ? "Use your passkey to confirm it's you"
      : effectiveView === "migrate-pin" && !migratePasswordDone
        ? "Enter your Security Password"
        : effectiveView === "create-pin" || effectiveView === "migrate-pin"
        ? createPinStep === "confirm"
          ? "Confirm your 6-digit Payment PIN"
          : "Create your 6-digit Payment PIN"
        : effectiveView === "pin"
          ? "Enter your 6-digit Payment PIN"
          : effectiveView === "totp"
            ? "Enter your 6-digit authenticator code"
            : null;

  if (isCompactLockSurface && effectiveView !== "forgot-pin" && effectiveView !== "passkey-recovery") {
    return (
      <div data-testid="app-lock-gate">
        <MobileExtensionFullScreenLock
          methods={methods}
          effectiveView={effectiveView as "choose" | "create-pin" | "migrate-pin" | AppLockView}
          migratePassword={migratePassword}
          setMigratePassword={setMigratePassword}
          migratePasswordDone={migratePasswordDone}
          submitMigratePassword={submitMigratePassword}
          createPinStep={createPinStep}
          pin={pin}
          totp={totp}
          busy={busy}
          signingOut={signingOut}
          error={error}
          shakeKey={shakeKey}
          passkeyAttempted={passkeyAttempted}
          webAuthnOk={webAuthnOk}
          palette={palette}
          extensionSurface={extensionSurface}
          setView={setView}
          setPin={setPin}
          setTotp={setTotp}
          setError={setError}
          verifyPasskey={() => void verifyPasskey()}
          verifyPin={(code) => void verifyPin(code)}
          verifyTotp={(codeOverride) => void verifyTotp(undefined, codeOverride)}
          handleCreatePin={(code) => void handleCreatePin(code)}
          resetCreatePin={() => {
            setCreatePinStep("enter");
            setDraftPin("");
            setPin("");
            setError(null);
          }}
          onForgotPin={!methods.passkey ? () => void startForgotPin(false) : undefined}
          onPasskeyRecovery={methods.passkey ? () => void openPasskeyRecovery() : undefined}
          passkeyRecoveryActive={Boolean(pkRecovery?.active)}
          onSignOut={() => void handleSignOut()}
        />
      </div>
    );
  }

  const primaryLabel =
    effectiveView === "passkey"
      ? passkeyAttempted
        ? "Try Passkey again"
        : "Verify with Passkey"
      : "Verify Code";

  return (
    <div data-testid="app-lock-gate" className="fixed inset-0 z-[200] flex flex-col justify-end items-center">
      <BlurredHomeSkeleton />

      {/* Top-right Log out pill */}
      <div className="fixed top-4 right-4 sm:top-6 sm:right-6 z-20">
        <button
          type="button"
          onClick={() => void handleSignOut()}
          disabled={signingOut}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] text-[13px] font-semibold transition-all active:scale-95 cursor-pointer disabled:opacity-50"
        >
          <LogOut className="size-3.5" />
          <span>{signingOut ? "Signing out..." : "Sign out"}</span>
        </button>
      </div>

      {/* Canonical FAZER_WIZARD bottom-connected slide-up sheet */}
      <div className="relative z-10 mx-auto flex w-full max-w-[1380px] justify-center px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12">
        <div className="hidden w-[76px] xl:w-[252px] shrink-0 md:block" aria-hidden="true" />
        <div className="min-w-0 flex-1 flex justify-center">
          {/* CSS-keyframe entrance (`.fazer-sheet-enter`): wall-clock timeline driven, so the
              sheet reaches its visible resting state even when rAF is throttled or paused in a
              backgrounded tab - a JS-driven animation must never strand the unlock prompt. */}
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Verify your identity"
            className="fazer-sheet-enter relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
          >
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            <div className="relative flex flex-col items-center px-6 pt-4 pb-2 text-center">
              {backTarget ? (
                <button
                  type="button"
                  onClick={() => {
                    setView(backTarget);
                    setError(null);
                  }}
                  disabled={busy}
                  aria-label="Choose another method"
                  className="absolute left-5 top-4 size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <ArrowLeft className="size-4 stroke-[2.2]" />
                </button>
              ) : null}

              {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
              <img
                src="/brand/fazer-icon-3d.svg"
                alt="Fazer"
                className="size-12 rounded-[15px] mb-2.5 ring-1 ring-black/[0.04] dark:ring-white/10"
              />
              {heading ? (
                <h1 className="text-[18px] font-semibold tracking-tight text-foreground">{heading}</h1>
              ) : null}
              {handle ? (
                <div className="mt-2 flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground dark:border-white/[0.1] dark:bg-white/[0.05] dark:text-white/70">
                  {avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={avatarUrl} alt="" className="size-3.5 rounded-full object-cover" />
                  ) : null}
                  <span className="max-w-[120px] truncate">{handle.startsWith("@") ? handle : `@${handle}`}</span>
                </div>
              ) : null}
            </div>

            {effectiveView === "choose" ? (
              <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-3 overflow-y-auto">
                <div className="space-y-2.5">
                  {available.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      disabled={busy}
                      onClick={() => chooseMethod(m.id)}
                      className="w-full h-13 px-4 rounded-2xl bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] flex items-center justify-between transition-all active:scale-[0.99] cursor-pointer"
                    >
                      <span className="flex items-center gap-3 font-semibold text-[14.5px]">
                        <m.icon className="size-4.5 text-foreground/80 shrink-0" />
                        <span>{m.label}</span>
                      </span>
                      <ChevronRight className="size-4 text-muted-foreground shrink-0" />
                    </button>
                  ))}
                </div>
                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    disabled={signingOut}
                    className="text-[12.5px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {signingOut ? "Signing out..." : "Sign out"}
                  </button>
                </div>
              </div>
            ) : effectiveView === "migrate-pin" && !migratePasswordDone ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submitMigratePassword();
                }}
                className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-3"
              >
                <div key={shakeKey}>
                  <input
                    type="password"
                    autoComplete="current-password"
                    aria-label="Security Password"
                    placeholder="Security Password"
                    value={migratePassword}
                    disabled={busy}
                    autoFocus
                    onChange={(e) => {
                      setMigratePassword(e.target.value);
                      if (e.target.value) setError(null);
                    }}
                    className="h-12 w-full rounded-2xl border border-border bg-card px-4 text-[15px] text-foreground outline-none focus:border-[#315cff] disabled:opacity-60"
                  />
                </div>
                {error ? <p role="alert" className="text-center text-[12.5px] font-medium text-destructive">{error}</p> : null}
                <button
                  type="submit"
                  disabled={busy || migratePassword.length === 0}
                  className="h-12 w-full rounded-full bg-theme-btn text-white text-[14.5px] font-semibold transition-transform active:scale-[0.99] disabled:opacity-45 cursor-pointer"
                >
                  Continue
                </button>
              </form>
            ) : effectiveView === "create-pin" || effectiveView === "migrate-pin" ? (
              <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-3 overflow-y-auto">
                <div key={shakeKey}>
                  <PinPad
                    value={pin}
                    onChange={(val) => {
                      setPin(val);
                      if (val.length > 0) setError(null);
                    }}
                    onComplete={(entered) => void handleCreatePin(entered)}
                    error={error}
                    disabled={busy}
                    compact
                  />
                </div>
                {createPinStep === "confirm" ? (
                  <div className="flex justify-center pt-1 text-[13px] font-medium text-muted-foreground">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setCreatePinStep("enter");
                        setDraftPin("");
                        setPin("");
                        setError(null);
                      }}
                      className="hover:text-foreground transition-colors cursor-pointer"
                    >
                      Start over
                    </button>
                  </div>
                ) : null}
              </div>
            ) : effectiveView === "passkey-recovery" ? (
              <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-4 overflow-y-auto">
                {pkRecoveryNeedsFreshSignIn ? (
                  <div className="space-y-3">
                    {error ? (
                      <p role="alert" className="text-center text-[13px] font-medium text-destructive">
                        {error}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      disabled={signingOut}
                      onClick={() => void handleSignOut()}
                      className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-45"
                    >
                      {signingOut ? "Signing out..." : "Sign in again"}
                    </button>
                  </div>
                ) : pkRecoveryStep === "status" && pkRecovery?.active ? (
                  <div className="space-y-3 text-center">
                    <p className="text-[13px] text-muted-foreground">
                      {pkRecovery.ready
                        ? "48-hour waiting period complete. Set a new Payment PIN to revoke lost passkeys."
                        : pkRecovery.readyAt
                          ? recoveryMinutes === null
                            ? `Ready after ${new Date(pkRecovery.readyAt).toLocaleString()}.`
                            : `${Math.floor(recoveryMinutes / 60)}h ${recoveryMinutes % 60}m remaining`
                          : "48-hour waiting period active."}
                    </p>
                    {error ? (
                      <p role="alert" className="text-[13px] font-medium text-destructive">
                        {error}
                      </p>
                    ) : null}
                    {pkRecovery.ready ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setPin("");
                          setPkRecoveryDraftPin("");
                          setPkRecoveryStep("enter");
                          setError(null);
                        }}
                        className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-45"
                      >
                        Complete recovery
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void loadPasskeyRecoveryStatus()}
                        className="h-11 w-full rounded-full bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] text-[14px] font-semibold transition-all active:scale-[0.98] cursor-pointer disabled:opacity-45"
                      >
                        Refresh status
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void cancelActivePasskeyRecovery()}
                      className="text-[13px] font-medium text-destructive hover:opacity-80 transition-opacity cursor-pointer disabled:opacity-45"
                    >
                      Cancel recovery
                    </button>
                  </div>
                ) : pkRecoveryStep === "status" || (pkRecoveryStep !== "otp" && !pkRecovery?.active) ? (
                  <div className="text-center">
                    <p role="status">{error ?? "No active recovery"}</p>
                    <button type="button" disabled={busy} onClick={() => void openPasskeyRecovery()} className="mt-3 font-semibold">Try again</button>
                  </div>
                ) : pkRecoveryStep === "otp" ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void startPasskeyRecoveryWithOtp();
                    }}
                    className="space-y-3.5"
                  >
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      autoFocus
                      maxLength={6}
                      placeholder="000000"
                      value={pkRecoveryOtp}
                      disabled={busy}
                      onChange={(e) => {
                        setPkRecoveryOtp(e.target.value.replace(/\D/g, "").slice(0, 6));
                        setError(null);
                      }}
                      aria-label="6-digit recovery code"
                      className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center font-mono text-[20px] font-semibold tracking-[0.35em] text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                    {error ? (
                      <p role="alert" className="text-center text-[13px] font-medium text-destructive">
                        {error}
                      </p>
                    ) : null}
                    <button
                      type="submit"
                      disabled={busy || pkRecoveryOtp.length !== 6}
                      className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-45"
                    >
                      {busy ? "Starting..." : "Start 48h recovery"}
                    </button>
                    <div className="flex justify-center pt-0.5 text-[13px] font-medium text-muted-foreground">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void sendPasskeyRecoveryOtp()}
                        className="hover:text-foreground transition-colors cursor-pointer disabled:opacity-45"
                      >
                        {pkRecoveryOtpSent ? "Resend code" : "Send code"}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-3">
                    <div key={shakeKey}>
                      <PinPad
                        value={pin}
                        onChange={(val) => {
                          setPin(val);
                          if (val.length > 0) setError(null);
                        }}
                        onComplete={(entered) => void handlePasskeyRecoveryPinEntry(entered)}
                        error={error}
                        disabled={busy}
                        compact
                      />
                    </div>
                    {pkRecoveryStep === "confirm" ? (
                      <div className="flex justify-center pt-1 text-[13px] font-medium text-muted-foreground">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setPkRecoveryStep("enter");
                            setPkRecoveryDraftPin("");
                            setPin("");
                            setError(null);
                          }}
                          className="hover:text-foreground transition-colors cursor-pointer"
                        >
                          Start over
                        </button>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            ) : effectiveView === "forgot-pin" ? (
              <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-4 overflow-y-auto">
                {resetNeedsFreshSignIn ? (
                  <div className="space-y-3">
                    {error ? (
                      <p role="alert" className="text-center text-[13px] font-medium text-destructive">
                        {error}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      disabled={signingOut}
                      onClick={() => void handleSignOut()}
                      className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-45"
                    >
                      {signingOut ? "Signing out..." : "Sign in again"}
                    </button>
                  </div>
                ) : resetStep === "otp" ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (resetOtp.length === 6) {
                        setError(null);
                        setPin("");
                        setResetStep("enter");
                      }
                    }}
                    className="space-y-3.5"
                  >
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      autoFocus
                      maxLength={6}
                      placeholder="000000"
                      value={resetOtp}
                      disabled={busy}
                      onChange={(e) => {
                        setResetOtp(e.target.value.replace(/\D/g, "").slice(0, 6));
                        setError(null);
                      }}
                      aria-label="6-digit email reset code"
                      className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center font-mono text-[20px] font-semibold tracking-[0.35em] text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                    {error ? (
                      <p role="alert" className="text-center text-[13px] font-medium text-destructive">
                        {error}
                      </p>
                    ) : null}
                    <button
                      type="submit"
                      disabled={busy || resetOtp.length !== 6}
                      className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-45"
                    >
                      {busy ? "Sending..." : "Continue"}
                    </button>
                    <div className="flex justify-center pt-0.5 text-[13px] font-medium text-muted-foreground">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void startForgotPin(true)}
                        className="hover:text-foreground transition-colors cursor-pointer disabled:opacity-45"
                      >
                        {resetOtpSent ? "Resend code" : "Send code"}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-3">
                    <div key={shakeKey}>
                      <PinPad
                        value={pin}
                        onChange={(val) => {
                          setPin(val);
                          if (val.length > 0) setError(null);
                        }}
                        onComplete={(entered) => void handleForgotPinEntry(entered)}
                        error={error}
                        disabled={busy}
                        compact
                      />
                    </div>
                    {resetStep === "confirm" ? (
                      <div className="flex justify-center pt-1 text-[13px] font-medium text-muted-foreground">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setResetStep("enter");
                            setResetDraftPin("");
                            setPin("");
                            setError(null);
                          }}
                          className="hover:text-foreground transition-colors cursor-pointer"
                        >
                          Start over
                        </button>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            ) : effectiveView === "pin" ? (
              <div className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-3 overflow-y-auto">
                <div key={shakeKey}>
                  <PinPad
                    value={pin}
                    onChange={(val) => {
                      setPin(val);
                      if (val.length > 0) setError(null);
                    }}
                    onComplete={(entered) => void verifyPin(entered)}
                    error={error}
                    disabled={busy}
                    compact
                  />
                </div>
                <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 pt-1 text-[13px] font-medium text-muted-foreground">
                  {!methods.passkey ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void startForgotPin(false)}
                      className="hover:text-foreground transition-colors cursor-pointer"
                    >
                      Forgot PIN?
                    </button>
                  ) : (
                    <button type="button" disabled={busy} onClick={() => void openPasskeyRecovery()} className="hover:text-foreground cursor-pointer">
                      {pkRecovery?.active ? "Passkey recovery active" : "Lost passkey?"}
                    </button>
                  )}
                  {hasAlternatives ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setView("choose");
                        setPin("");
                        setError(null);
                      }}
                      className="hover:text-foreground transition-colors cursor-pointer"
                    >
                      Verify another way
                    </button>
                  ) : null}
                </div>
              </div>
            ) : (
              <form
                key={shakeKey}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (effectiveView === "passkey") void verifyPasskey();
                  else void verifyTotp(e);
                }}
                className="p-5 sm:p-6 pb-[max(24px,env(safe-area-inset-bottom))] space-y-4 overflow-y-auto"
              >
                {effectiveView === "totp" ? (
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={6}
                    placeholder="000000"
                    value={totp}
                    onChange={(e) => {
                      setTotp(e.target.value.replace(/\D/g, "").slice(0, 6));
                      setError(null);
                    }}
                    aria-label="6-digit authenticator code"
                    className="h-12 w-full rounded-2xl border border-input bg-muted/40 px-4 text-center font-mono text-[20px] font-semibold tracking-[0.35em] text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                ) : null}

                {error ? (
                  <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                    {error}
                  </p>
                ) : null}

                <button
                  type="submit"
                  disabled={busy || (effectiveView === "totp" && totp.length !== 6)}
                  className="h-11 w-full rounded-full bg-theme-btn text-white text-[14px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {busy ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : effectiveView === "passkey" ? (
                    <Fingerprint className="size-4" />
                  ) : (
                    <ShieldCheck className="size-4" />
                  )}
                  <span>{busy ? "Verifying..." : primaryLabel}</span>
                </button>

                <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[13px] font-medium text-muted-foreground">
                  {effectiveView === "passkey" && methods.passkey ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void openPasskeyRecovery()}
                      className="hover:text-foreground transition-colors cursor-pointer"
                    >
                      {pkRecovery?.active ? "Passkey recovery active" : "Lost passkey?"}
                    </button>
                  ) : null}
                  {hasAlternatives ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setView("choose");
                        setError(null);
                      }}
                      className="hover:text-foreground transition-colors cursor-pointer"
                    >
                      Verify another way
                    </button>
                  ) : null}
                </div>
              </form>
            )}
          </div>
        </div>
        <div className="hidden w-[310px] xl:w-[340px] shrink-0 lg:block" aria-hidden="true" />
      </div>
    </div>
  );
}
