"use client";

import { ArrowLeft, ArrowUpRight, KeyRound, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { TabBar } from "@/components/app-nav";
import { useSession } from "@/components/session";
import { Button } from "@/components/ui/button";
import { FazerBootScreen } from "@/components/fazer-boot";
import { invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { prefetchApi } from "@/lib/api/use-api";
import { walletResponse } from "@/lib/api/contract";
import { WALLET_FETCH_TIMEOUT_MS, appLockBlocksLiveReads, walletFreshnessOf } from "@/lib/use-live-wallet";
import { useExtensionBootstrapState } from "@/lib/extension-bridge";
import { useExtensionSync } from "@/lib/use-extension-sync";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { resolvePanelBootState } from "@/lib/panel-bootstrap";
import { useCachedSessionUser } from "@/lib/session-cache";
import { focusedPayRecipient } from "@/lib/focused-pay";
import { usePersonalization } from "@/lib/personalization";
import { HANDLE_PATTERNS, PLATFORM_NAMES, linkRecipient, type Platform } from "@/lib/platforms";
import { useStorageAccess } from "@/lib/use-storage-access";
import { SETUP_PATH } from "@/lib/session-state";
import { postExtensionClose, useExtensionReady } from "@/lib/use-extension-ready";
import { EXT_AUTH_COMPLETE_CHANNEL, EXT_AUTH_COMPLETE_MESSAGE_TYPE, EXT_AUTH_COMPLETE_STORAGE_KEY } from "./auth-complete/auth-complete-view";
import { RefundsContent } from "../refunds/refunds-view";
import { SendForm } from "../(app)/send/send-form";
import { PanelCompactHome } from "./panel-compact";
import { rememberExtensionSurface } from "@/lib/extension-surface";
import { WalletShell } from "../(app)/wallet/wallet-shell";
import { PanelSettings } from "./panel-settings";
import { PanelSignIn } from "./panel-sign-in";

type View = "home" | "send" | "settings" | "refunds";

function ModalSkeleton({ platform, handle }: { platform?: Platform | null; handle?: string | null }) {
  const statusSteps = handle
    ? [`Verifying @${handle}...`, "Checking wallet session...", "Almost complete..."]
    : ["Preparing Fazer...", "Checking wallet session...", "Almost complete..."];
  return (
    <FazerBootScreen
      embedded
      statusSteps={statusSteps}
      nextStage={
        platform
          ? {
              iconSrc: `/brand/${platform}.svg`,
              iconAlt: PLATFORM_NAMES[platform],
              label: "Verifying user profile",
              delayMs: 850,
            }
          : undefined
      }
    />
  );
}

export function PanelSkeleton() {
  return <FazerBootScreen embedded />;
}

/** A compact back header for the panel sub-views. */
function BackBar({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="flex items-center gap-1.5 pt-1">
      <Button variant="ghost" size="icon-sm" className="-ml-1.5 rounded-full" onClick={onBack} aria-label="Back to your wallet">
        <ArrowLeft aria-hidden="true" />
      </Button>
      <h1 className="text-[17px] font-semibold tracking-[-0.02em]">{title}</h1>
    </div>
  );
}

/** Signed in, but the password that approves payments isn't set yet: that happens on Fazer, in a tab of its own. */
function PanelSetup({ modal, onClose }: { modal?: boolean; onClose?: () => void }) {
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      {modal ? (
        <div className="relative flex h-12 shrink-0 items-center justify-between px-5 select-none">
          <div className="w-8 shrink-0" aria-hidden="true" />
          <h2 className="absolute left-1/2 -translate-x-1/2 truncate text-center text-[15px] font-semibold tracking-tight text-foreground">Setup</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-muted/60 text-muted-foreground transition-all hover:bg-muted hover:text-foreground active:scale-95"
          >
            <X className="size-4 stroke-[2.2]" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 pb-8 text-center">
        <span aria-hidden="true" className="grid size-14 place-items-center rounded-full bg-muted">
          <KeyRound className="size-6" />
        </span>
        <h2 className="mt-4 text-[19px] font-semibold tracking-[-0.02em]">Finish setting up Fazer</h2>
        <p className="mt-1.5 max-w-[18rem] text-[13.5px] text-pretty text-muted-foreground">
          Choose the password that approves bigger payments.
        </p>
        <div className="mt-6 w-full max-w-[300px]">
          <a
            href={`${SETUP_PATH}?next=/panel/auth-complete`}
            target="_blank"
            rel="noopener"
            className="inline-flex h-12 w-full cursor-pointer items-center justify-center gap-2.5 rounded-full bg-theme-btn text-[15px] font-semibold tracking-[-0.01em] text-white shadow-sm transition-all duration-200 select-none hover:opacity-95 active:scale-[0.98]"
          >
            <span>Set it up on Fazer</span>
            <ArrowUpRight className="size-4 opacity-70" aria-hidden="true" />
          </a>
        </div>
      </div>
    </div>
  );
}

const subscribe = () => () => {};

/**
 * The side panel: the mobile wallet itself, framed. Home renders the app's own WalletShell - the
 * collapsing hero with its Send/Receive/Claim/Scan quick actions and drawers, the promo banner, and
 * the Tokens/DeFi/Activity tabs - over the mobile floating TabBar, so the panel is the same product
 * as the app, single source of truth. The extension's own controls live behind a small floating
 * settings gear. The extension opens the panel on someone to pay (`?to=`, with `&platform=` for a
 * platform other than X: linkRecipient), which lands in the Send wizard, or on the wallet
 * (`?view=wallet`). With `?modal=1`, the same payment wizard is the chromeless page inside the
 * extension's centered in-page modal. Signed out, the panel offers a way to sign in that works from
 * inside a frame.
 */
export function PanelApp({ passkeyAbove }: { passkeyAbove: string }) {
  const { session, refresh } = useSession();
  // The server renders this while the session loads, and this part can hydrate after the session has
  // answered (the panel's theme updates the providers as the page hydrates). Show what the server did
  // until then, so hydration always matches.
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  const status = hydrated ? session.status : "loading";
  const params = useSearchParams();
  const modal = params.get("modal") === "1";
  const focusedPay = focusedPayRecipient("/panel", params);
  const signedInHint = params.get("hint") === "signed-in";
  const surface = params.get("surface");
  const compact = surface === "popup" || surface === "float";
  if (surface === "popup" || surface === "float" || surface === "sidepanel") {
    // Arm the tab-scoped guard so in-frame sub-pages keep their surface even off bare links.
    rememberExtensionSurface(surface);
  }
  const linked = linkRecipient(params.get("platform"), params.get("to") ?? params.get("handle"));
  const validRecipient = HANDLE_PATTERNS[linked.platform].test(linked.handle) ? { platform: linked.platform, handle: linked.handle } : null;
  const handle = validRecipient?.handle ?? null;
  const [view, setView] = useState<View>(() => {
    if ((params.get("to") ?? params.get("handle")) !== null || params.get("view") === "pay") return "send";
    return "home";
  });

  const onAnotherSite = useOnAnotherSite();
  const [postUnlockRefreshing, setPostUnlockRefreshing] = useState(false);
  const onStorageAccessGranted = useCallback(() => {
    // A session that already resolved signed-in (or an auth gate) is proof cookies reach the frame:
    // the grant changes nothing for it, and restarting its fetch only burns a roundtrip. The probe
    // measures the Storage Access API, not actual cookie reachability, so in extension iframes this
    // cascade otherwise fires on perfectly healthy boots - the post-passkey reopen stall.
    if (status === "signed-in" || status === "mfa-required" || status === "2sv-required") return;
    setPostUnlockRefreshing(true);
    invalidateSharedFetch("/api/me", { dropInflight: true });
    void refresh().finally(() => setPostUnlockRefreshing(false));
  }, [refresh, status]);
  const storage = useStorageAccess({ onGranted: onStorageAccessGranted });
  const { resolvedTheme } = useTheme();
  const { palette } = usePersonalization();
  const bootstrap = useExtensionBootstrapState();
  const bootstrapRefreshRevisionRef = useRef(-1);
  const [bridgeRefreshing, setBridgeRefreshing] = useState(false);

  useEffect(() => {
    if (!bootstrap?.auth.authenticated || bootstrap.appLock.locked) return;
    if (status === "signed-in" || bootstrapRefreshRevisionRef.current === bootstrap.revision) return;
    const firstEmission = bootstrapRefreshRevisionRef.current === -1;
    bootstrapRefreshRevisionRef.current = bootstrap.revision;
    // On a cold open the session provider own /api/me is already in flight and resolves with the
    // server truth at response time; dropping it here and refetching only added a full roundtrip
    // to every single open of the panel. A resolved-but-wrong answer (signed-out while the worker
    // knows better) and later revision bumps still force the refresh.
    if (firstEmission && status === "loading") return;
    let active = true;
    invalidateSharedFetch("/api/me", { dropInflight: true });
    queueMicrotask(() => {
      if (active) setBridgeRefreshing(true);
    });
    void refresh().finally(() => {
      if (active) setBridgeRefreshing(false);
    });
    return () => {
      active = false;
    };
  }, [bootstrap, refresh, status]);

  // Warm the wallet read in parallel with the session resolution: the wallet shell mounts only
  // after boot completes, and without this its first fetch queued behind the whole boot waterfall -
  // session, then wallet, then the multichain fanout, each waiting for the last. The shared inflight
  // key means the mounted hook joins this very request instead of starting a second one.
  const walletWarmedRef = useRef(false);
  useEffect(() => {
    // While the App Lock engages the read is refused anyway (423) and the wallet shell is
    // hidden behind the gate - skip the warm so its refusal cannot poison the shared
    // inflight state the mounted hook joins after unlock.
    if (!hydrated || walletWarmedRef.current || status === "signed-out" || appLockBlocksLiveReads()) return;
    walletWarmedRef.current = true;
    prefetchApi("/api/wallet", walletResponse, { timeoutMs: WALLET_FETCH_TIMEOUT_MS, freshnessOf: walletFreshnessOf });
  }, [hydrated, status]);

  const syncedSignedIn =
    status === "signed-in" || status === "mfa-required" || status === "2sv-required" ? true : status === "signed-out" && !onAnotherSite ? false : undefined;
  useExtensionSync({
    signedIn: syncedSignedIn,
    theme: resolvedTheme === "dark" ? "dark" : "light",
    palette,
    enabled: hydrated && status !== "loading" && (!onAnotherSite || syncedSignedIn === true),
  });

  // Hard fail-open ceiling: 3.5s of bootstrapping is long enough for any healthy cold
  // boot; past it the in-flight gates open and the panel resolves to an actionable surface
  // instead of hanging on the logo.
  const [bootDeadlinePassed, setBootDeadlinePassed] = useState(false);
  useEffect(() => {
    if (bootDeadlinePassed) return;
    const timer = window.setTimeout(() => setBootDeadlinePassed(true), 3500);
    return () => window.clearTimeout(timer);
  }, [bootDeadlinePassed]);

  const needsPassword = session.status === "signed-in" && !session.security.password;
  const cachedSessionUser = useCachedSessionUser();
  const optimisticSignedIn =
    cachedSessionUser !== null || (signedInHint && !modal && !appLockBlocksLiveReads());
  const bootState = resolvePanelBootState({
    hydrated,
    onAnotherSite,
    storageChecking: storage.checking,
    storageBlocked: storage.blocked,
    postUnlockRefreshing: postUnlockRefreshing || bridgeRefreshing,
    sessionStatus: status,
    needsPassword,
    optimisticSignedIn,
    bootDeadlinePassed,
  });
  const optimisticFocusedReady = Boolean(
    modal && focusedPay && signedInHint && hydrated && bootState === "bootstrapping",
  );
  useExtensionReady(bootState !== "bootstrapping" && !(modal && bootState === "ready"));

  // Google won't load inside a panel, so signing in happens in a tab of its own, and so does setting the
  // password that comes first (#122). Watch for either here.
  const waiting = session.status === "signed-out" || session.status === "unavailable" || needsPassword;
  useEffect(() => {
    if (!waiting) return;
    const check = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const completed = () => {
      invalidateSharedFetch("/api/me", { dropInflight: true });
      void refresh();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === EXT_AUTH_COMPLETE_STORAGE_KEY) completed();
    };
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(EXT_AUTH_COMPLETE_CHANNEL);
      channel.onmessage = (event) => {
        if ((event.data as { type?: string } | null)?.type === EXT_AUTH_COMPLETE_MESSAGE_TYPE) completed();
      };
    } catch {
      channel = null;
    }
    let lastEventRefresh = 0;
    const eventCheck = () => {
      const now = Date.now();
      if (now - lastEventRefresh < 2000) return;
      lastEventRefresh = now;
      check();
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin === window.location.origin && (event.data as { type?: string } | null)?.type === EXT_AUTH_COMPLETE_MESSAGE_TYPE) completed();
    };
    window.addEventListener("focus", eventCheck);
    window.addEventListener("storage", onStorage);
    window.addEventListener("message", onMessage);
    document.addEventListener("visibilitychange", eventCheck);
    return () => {
      window.removeEventListener("focus", eventCheck);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", eventCheck);
      channel?.close();
    };
  }, [waiting, refresh]);

  if (modal) {
    return (
      <div className="panel-no-scrollbars rounded-t-[36px] flex h-dvh w-full flex-col overflow-hidden bg-card">
        <div aria-hidden="true" className="mx-auto mt-3 mb-1 h-1.5 w-12 shrink-0 rounded-full bg-slate-300 dark:bg-slate-700" />
        {bootState === "ready" || optimisticFocusedReady ? (
          <SendForm passkeyAbove={passkeyAbove} inDrawer initialRecipient={validRecipient} focusedPay={Boolean(focusedPay)} reportReady onDone={postExtensionClose} className="flex-1 min-h-0" />
        ) : bootState === "bootstrapping" || bootState === "locked" ? (
          <ModalSkeleton platform={validRecipient?.platform} handle={handle} />
        ) : bootState === "setup_required" ? (
          <main className="flex min-h-0 flex-1 flex-col">
            <PanelSetup modal onClose={postExtensionClose} />
          </main>
        ) : (
          <main className="flex min-h-0 flex-1 flex-col">
            <PanelSignIn
              platform={linked.platform}
              handle={handle}
              view="pay"
              unavailable={status === "unavailable"}
              modal
              signedInHint={signedInHint}
              storage={storage}
              onClose={postExtensionClose}
            />
          </main>
        )}
      </div>
    );
  }

  const signIn = (
    <div className="flex min-h-0 flex-1 flex-col px-4 pt-2">
      <PanelSignIn platform={linked.platform} handle={handle} view="wallet" unavailable={status === "unavailable"} signedInHint={signedInHint} storage={storage} />
    </div>
  );

  const sendView = (
    <main className="flex min-h-0 flex-1 flex-col">
      {bootState === "setup_required" ? (
        <div className="flex min-h-0 flex-1 flex-col px-4 pt-2">
          <PanelSetup />
        </div>
      ) : bootState === "ready" ? (
        <SendForm
          passkeyAbove={passkeyAbove}
          inDrawer
          initialRecipient={validRecipient}
          onDone={() => setView("home")}
          className="flex-1 min-h-0"
        />
      ) : bootState === "bootstrapping" || bootState === "locked" ? (
        <div className="flex min-h-0 flex-1 flex-col px-4 pt-2">
          <ModalSkeleton />
        </div>
      ) : (
        signIn
      )}
    </main>
  );

  const settingsView = (
    <main className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 pt-2 pb-6">
      <PanelSettings onBack={() => setView("home")} />
    </main>
  );

  // The compact surfaces (toolbar popup, floating window on X): minimal hero home, refunds and
  // settings behind it - no bottom navigation, no promo carousel, no DeFi tab, no floating gear.
  if (compact) {
    return (
      <div className="panel-no-scrollbars relative flex h-dvh w-full flex-col overflow-hidden">
        {view === "send" ? (
          sendView
        ) : view === "settings" ? (
          settingsView
        ) : view === "refunds" ? (
          <main className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-3 pt-2 pb-6">
            <div className="px-1">
              <BackBar title="Refunds" onBack={() => setView("home")} />
            </div>
            <div className="pt-3">
              <RefundsContent variant="wizard" />
            </div>
          </main>
        ) : bootState === "setup_required" ? (
          <main className="flex min-h-0 flex-1 flex-col px-4 pt-2">
            <PanelSetup />
          </main>
        ) : bootState === "ready" ? (
          <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PanelCompactHome
              onSend={() => setView("send")}
              onRefund={() => setView("refunds")}
              onOpenSettings={() => setView("settings")}
            />
          </main>
        ) : bootState === "bootstrapping" || bootState === "locked" ? (
          <main className="flex min-h-0 flex-1 flex-col">
            <PanelSkeleton />
          </main>
        ) : (
          signIn
        )}
      </div>
    );
  }

  // Chrome's side panel keeps the full mobile app exactly as it is: the collapsing WalletShell
  // hero, promo banner, Tokens/DeFi/Activity tabs and the floating mobile TabBar, whose More
  // drawer already carries Settings - no extra floating button of our own.
  return (
    <div className="panel-no-scrollbars relative flex h-dvh w-full flex-col overflow-hidden">
      {view === "send" ? (
        sendView
      ) : view === "settings" ? (
        settingsView
      ) : bootState === "setup_required" ? (
        <main className="flex min-h-0 flex-1 flex-col px-4 pt-2">
          <PanelSetup />
        </main>
      ) : bootState === "ready" ? (
        <>
          <main className="flex min-h-0 flex-1 flex-col">
            <WalletShell />
          </main>
          <div
            id="mobile-bottom-fade"
            className="pointer-events-none fixed bottom-0 inset-x-0 h-32 z-30 bg-gradient-to-t from-background via-background/70 to-transparent md:hidden"
            aria-hidden="true"
          />
          <TabBar />
        </>
      ) : bootState === "bootstrapping" || bootState === "locked" ? (
        <main className="flex min-h-0 flex-1 flex-col">
          <PanelSkeleton />
        </main>
      ) : (
        signIn
      )}
    </div>
  );
}
