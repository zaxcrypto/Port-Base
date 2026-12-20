"use client";

import { CloudOff, Eye, EyeOff, LogIn, RotateCw } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { GoogleLogo } from "@/components/google-logo";
import { useSession } from "@/components/session";
import { Button } from "@/components/ui/button";
import { useCachedSessionUser } from "@/lib/session-cache";
import { accountChrome, type SessionUser } from "@/lib/session-state";
import { useShellBootstrap } from "@/lib/shell-bootstrap-context";
import { cn } from "@/lib/utils";

function Avatar({ user, className }: { user: SessionUser; className?: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const avatarSrc = user.avatarUrl && user.avatarUrl !== failedUrl ? user.avatarUrl : "/ai-avatars/grok-bot.svg";
  return (
    <Image
      src={avatarSrc}
      alt=""
      width={36}
      height={36}
      unoptimized
      referrerPolicy="no-referrer"
      onError={() => {
        if (user.avatarUrl) setFailedUrl(user.avatarUrl);
      }}
      className={cn("size-9 shrink-0 rounded-full object-cover ring-1 ring-border/50", className)}
    />
  );
}

const EMAIL_HIDDEN_KEY = "fazer:hide-email";

function readEmailHidden(): boolean {
  try {
    return typeof window !== "undefined" && localStorage.getItem(EMAIL_HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

/** Avatar + name/email row + email privacy eye toggle, shared by the confirmed and cached hydrated states. */
function ProfileBar({
  user,
  compact,
}: {
  user: SessionUser;
  compact: boolean;
}) {
  // Device-level privacy preference: hidden stays hidden across refreshes and sign-outs.
  const [emailHidden, setEmailHidden] = useState(readEmailHidden);
  if (compact) {
    return (
      <Link
        href="/profile"
        prefetch={false}
        title={`Signed in as ${user.name}. View Profile`}
        className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <Avatar user={user} />
        <span className="sr-only">View Profile of {user.name}</span>
      </Link>
    );
  }
  return (
    <div className="flex items-center gap-2.5 rounded-2xl surface border border-border/70 p-2 sm:px-3 sm:py-2.5 shadow-xs transition-all hover:border-border">
      <Link href="/profile" prefetch={false} className="flex items-center gap-2.5 min-w-0 flex-1 hover:opacity-85 transition-opacity">
        <Avatar user={user} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-semibold text-foreground tracking-tight">{user.name}</p>
          <p className="truncate text-[11.5px] text-muted-foreground" suppressHydrationWarning>
            {emailHidden ? "••••••••••••••••" : user.email}
          </p>
        </div>
      </Link>
      <button
        type="button"
        onClick={() =>
          setEmailHidden((h) => {
            const next = !h;
            try {
              localStorage.setItem(EMAIL_HIDDEN_KEY, next ? "1" : "0");
            } catch {
              // Storage unavailable (private mode) - the toggle still works for this session.
            }
            return next;
          })
        }
        aria-label={emailHidden ? "Show email address" : "Hide email address"}
        title={emailHidden ? "Show email" : "Hide email"}
        className="size-8 rounded-full grid place-items-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer shrink-0"
      >
        {emailHidden ? (
          <EyeOff className="size-4" strokeWidth={2} aria-hidden="true" />
        ) : (
          <Eye className="size-4" strokeWidth={2} aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

/** Actionable fallback when the session check failed and no cached user exists: retry or sign in. */
function RetryBar({
  compact,
  retrying,
  onRetry,
}: {
  compact: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  if (compact) {
    return (
      <button
        type="button"
        onClick={onRetry}
        aria-label="Retry session check"
        title="Couldn't verify session. Tap to retry."
        className="block size-9 rounded-full bg-muted grid place-items-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <RotateCw className={cn("size-4", retrying && "animate-spin")} aria-hidden="true" />
      </button>
    );
  }
  return (
    <div
      role="alert"
      className="flex items-center gap-2.5 rounded-2xl surface border border-border/70 p-2 sm:px-3 sm:py-2.5 shadow-xs"
    >
      <span className="size-9 shrink-0 rounded-full bg-muted grid place-items-center text-muted-foreground ring-1 ring-border/50">
        <CloudOff className="size-4" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-semibold text-foreground tracking-tight">
          Couldn&apos;t verify session
        </p>
        <p className="truncate text-[11.5px] text-muted-foreground">Check your connection</p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        aria-label="Retry session check"
        title="Retry"
        className="size-8 rounded-full grid place-items-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer shrink-0"
      >
        <RotateCw className={cn("size-4", retrying && "animate-spin")} aria-hidden="true" />
      </button>
      <Link
        href="/sign-in"
        prefetch={false}
        aria-label="Sign in"
        title="Sign in"
        className="size-8 rounded-full grid place-items-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <LogIn className="size-4" aria-hidden="true" />
      </Link>
    </div>
  );
}

/**
 * Who is signed in, with a sign-out button; or a sign-in link for everyone else.
 * `compact` shows only the avatar, for the icon rail and the phone header.
 *
 * While the session check runs, the last confirmed user renders instantly from the
 * non-sensitive hydration cache so the bar never pops in late, and a failed check with no
 * cached user falls back to a retry + sign-in action - never an unresponsive skeleton.
 * This is display-only chrome: wallet sync failures and pending session states can never
 * blank it out or trap it.
 */
export function Account({ compact = false }: { compact?: boolean }) {
  const { session, refresh } = useSession();
  const cachedUser = useCachedSessionUser();
  const { initialUser } = useShellBootstrap();
  const displayCachedUser = initialUser ?? cachedUser;
  const [retrying, setRetrying] = useState(false);
  const chrome = accountChrome(session, displayCachedUser);

  const retry = () => {
    if (retrying) return;
    setRetrying(true);
    void refresh().finally(() => setRetrying(false));
  };

  if (chrome === "profile" || chrome === "cached-profile") {
    const user = session.status === "signed-in" ? session.user : displayCachedUser!;
    return <ProfileBar user={user} compact={compact} />;
  }

  if (chrome === "sign-in") {
    if (compact) {
      return (
        <Button asChild variant="secondary" size="icon" className="size-10 rounded-full shadow-sm">
          <Link href="/sign-in" prefetch={false} title="Sign in" aria-label="Sign in">
            <GoogleLogo className="size-4 shrink-0" />
            <span className="sr-only">Sign in</span>
          </Link>
        </Button>
      );
    }
    return (
      <Button asChild variant="secondary" size="default" className="w-full gap-2.5 shadow-sm">
        <Link href="/sign-in" prefetch={false} className="flex items-center justify-center gap-2">
          <GoogleLogo className="size-4 shrink-0" />
          <span>Sign in</span>
        </Link>
      </Button>
    );
  }

  if (chrome === "retry") {
    return <RetryBar compact={compact} retrying={retrying} onRetry={retry} />;
  }

  // Still resolving the first bounded fetch (or the MFA lock gate is covering the app).
  return compact ? (
    <span aria-hidden="true" className="block size-9 animate-pulse rounded-full bg-muted" />
  ) : (
    <span aria-hidden="true" className="block h-[54px] w-full animate-pulse rounded-2xl bg-muted" />
  );
}
