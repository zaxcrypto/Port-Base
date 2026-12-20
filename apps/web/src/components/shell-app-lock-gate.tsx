"use client";

import { useSyncExternalStore } from "react";
import { AppLockGate } from "@/components/app-lock-gate";
import { useSession } from "@/components/session";
import { useShellBootstrap } from "@/lib/shell-bootstrap-context";
import { useTelegramWebApp } from "@/lib/telegram-context";
import { isTelegramWebViewEnvironment } from "@/lib/telegram-web-app";

const subscribeNever = () => () => undefined;
const readTelegramWebView = () => isTelegramWebViewEnvironment();
const readNoTelegramWebView = () => false;

/**
 * App Lock gate for the protected shell. The protected server layout has already verified the
 * session's lock state for this exact render, so a verified unlock renders children on frame 1
 * while the gate continues background server revalidation for expiry and cross-device locks.
 */
export function ShellAppLockGate({ children }: { children: React.ReactNode }) {
  const { session, signOut } = useSession();
  const bootstrap = useShellBootstrap();
  const { isTma } = useTelegramWebApp();
  // Telegram's warm WebView reloads cannot vouch for continuous use, so a server-verified unlock is
  // never trusted optimistically there: the gate starts in "checking" (splash) and the status check
  // is authoritative. Deciding it here, from the first client render, replaces the gate's own
  // demote-after-mount, so protected children never mount and then unmount before the verdict.
  const inTelegram = useSyncExternalStore(subscribeNever, readTelegramWebView, readNoTelegramWebView) || isTma;

  const user = session.status === "signed-in" ? session.user : bootstrap.initialUser;
  const bootstrapMatchesUser = Boolean(user && bootstrap.initialUser?.id === user.id);
  const bootstrapHasCredential = Boolean(
    bootstrapMatchesUser &&
      (bootstrap.appLockLocked ||
        bootstrap.appLockMethods?.pin ||
        bootstrap.appLockMethods?.passkey ||
        bootstrap.appLockMethods?.totp ||
        bootstrap.appLockMethods?.legacyPassword),
  );
  const bootstrapping =
    (session.status === "loading" || session.status === "unavailable") && bootstrap.initialUser !== null;
  const sessionNeedsLock =
    session.status === "signed-in" &&
    Boolean(session.security.pin || session.security.password || bootstrapHasCredential);
  if (!bootstrapping && !sessionNeedsLock) return <>{children}</>;

  if (!user) return <>{children}</>;

  const serverLockState = !bootstrapMatchesUser
    ? "checking"
    : bootstrap.appLockVerifiedUnlocked
      ? inTelegram && bootstrap.appLockRequired !== false
        ? "checking"
        : "unlocked"
      : bootstrap.appLockLocked
        ? "locked"
        : "checking";

  return (
    <AppLockGate
      key={`${user.id}:${bootstrapMatchesUser && bootstrap.appLockRequired === false ? "unarmed" : inTelegram ? "tma" : "web"}`}
      serverLockState={serverLockState}
      serverMethods={bootstrapMatchesUser ? bootstrap.appLockMethods : undefined}
      serverAppLockRequired={bootstrapMatchesUser ? bootstrap.appLockRequired : undefined}
      userId={user.id}
      onSignOut={signOut}
    >
      {children}
    </AppLockGate>
  );
}
