"use client";

import { Check, UserRound, X } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { GradientAvatar } from "@/components/gradient-avatar";
import { ArcNetworkIcon } from "@/components/network";
import { PLATFORM_MARK, PlatformLogo } from "@/components/platform";
import { Skeleton } from "@/components/ui/skeleton";
import { extensionFetch } from "@/lib/extension-bridge";
import { networkModeHeaders } from "@/lib/network-mode-client";
import { atHandle, HANDLE_PATTERNS, notFoundText, PLATFORM_INFO, PLATFORM_NAMES, typedById, typedRecipient, type Platform } from "@/lib/platforms";
import { isMissingHandle, toXProfile, unseenBot, type XProfile } from "@/lib/x-profile";
import type { EvmStatus } from "@/lib/use-evm-validate";
import { cn } from "@/lib/utils";

export type XLookup =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "found"; profile: XProfile }
  /**
   * The platform has no account with this handle, so a payment to it would be refused. On Telegram it
   * means the bot hasn't met them, and `bot` is its username, to tell them where to start it.
   */
  | { status: "missing"; bot: string | null }
  /** The lookup isn't available yet or found nothing; Fazer checks the handle again when you send. */
  | { status: "unknown" };

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(!signal?.aborted);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Fetches `/api/resolve/[platform]` and retries once on transient auth/network/5xx
 * races (such as an extension modal resolving before session/storage hydration settles).
 */
export async function fetchSocialLookup(
  platform: Platform,
  handle: string,
  options?: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    retryDelayMs?: number;
  },
): Promise<XLookup> {
  const fetchImpl = options?.fetchImpl ?? extensionFetch;
  const signal = options?.signal;
  const retryDelayMs = options?.retryDelayMs ?? 350;
  const url = `/api/resolve/${platform}?handle=${encodeURIComponent(handle)}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) return { status: "unknown" };
    try {
      const res = await fetchImpl(url, { signal, cache: "no-store", headers: networkModeHeaders() });
      const body: unknown = await res.json().catch(() => null);
      const profile = toXProfile(res.status, body);
      if (profile) return { status: "found", profile };
      if (isMissingHandle(res.status, body)) return { status: "missing", bot: unseenBot(body) };
      const transient = res.status === 401 || res.status === 429 || res.status >= 500;
      if (!transient || attempt === 1) return { status: "unknown" };
    } catch {
      if (attempt === 1 || signal?.aborted) return { status: "unknown" };
    }
    const ok = await waitWithAbort(retryDelayMs, signal);
    if (!ok) return { status: "unknown" };
  }

  return { status: "unknown" };
}

/**
 * Looks a handle up through Fazer (`GET /api/resolve/[platform]`) once typing pauses. Idle until the
 * handle is valid on its platform.
 */
export function useXProfile(
  handle: string,
  platform: Platform = "x",
  options?: { deferUntilPaint?: boolean; enabled?: boolean; retryNonce?: number },
): XLookup {
  const valid = HANDLE_PATTERNS[platform].test(handle);
  const enabled = options?.enabled !== false;
  const deferUntilPaint = options?.deferUntilPaint ?? false;
  const retryNonce = options?.retryNonce ?? 0;
  const [authEpoch, setAuthEpoch] = useState(0);
  const key = `${platform}:${handle}:${retryNonce}:${authEpoch}`;
  const [result, setResult] = useState<{ key: string; lookup: XLookup } | null>(null);
  const currentLookup = result?.key === key ? result.lookup : null;
  const lookupStatusRef = useRef<XLookup["status"]>(!valid ? "idle" : !enabled ? "loading" : (currentLookup?.status ?? "loading"));

  useEffect(() => {
    lookupStatusRef.current = !valid ? "idle" : !enabled ? "loading" : (currentLookup?.status ?? "loading");
  }, [valid, enabled, currentLookup]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onSignedIn = () => {
      if (lookupStatusRef.current === "unknown") {
        setAuthEpoch((n) => n + 1);
      }
    };
    window.addEventListener("fazer:session-signed-in", onSignedIn);
    return () => window.removeEventListener("fazer:session-signed-in", onSignedIn);
  }, []);

  useEffect(() => {
    if (!valid || !enabled) return;
    const controller = new AbortController();
    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;

    const run = async () => {
      const lookup = await fetchSocialLookup(platform, handle, { signal: controller.signal });
      if (!cancelled && !controller.signal.aborted) {
        setResult({ key, lookup });
      }
    };

    if (deferUntilPaint && typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          if (!cancelled) void run();
        });
      });
    } else {
      void run();
    }

    return () => {
      cancelled = true;
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      controller.abort();
    };
  }, [handle, platform, key, valid, enabled, deferUntilPaint]);

  if (!valid) return { status: "idle" };
  if (!enabled) return { status: "loading" };
  return currentLookup ?? { status: "loading" };
}

/** What the card says about a handle that isn't valid yet, on each platform. */

const card = "flex min-h-[52px] sm:min-h-[58px] items-center gap-2 rounded-2xl bg-muted/70 pl-3 pr-0 py-2 sm:pl-3.5 sm:pr-0 sm:py-2.5";

/**
 * Who a payment goes to: their photo and name on the platform once Fazer knows them, and whether they
 * are on Fazer yet. Until the lookup answers it shows a generated avatar, so nothing pretends to be the
 * real person.
 */
export function RecipientCard({
  handle,
  lookup,
  platform = "x",
  amount = null,
  evmStatus,
  className,
}: {
  handle: string;
  lookup: XLookup;
  platform?: Platform | "arc";
  /** The amount being sent, as the API's decimal string, for help that names it (`/pay 50`). */
  amount?: string | null;
  evmStatus?: EvmStatus;
  className?: string;
}) {
  // 1. ARC EVM Address Preview
  if (platform === "arc") {
    if (!handle) {
      return (
        <div className={cn(card, className)}>
          <span className="grid size-9 sm:size-10 shrink-0 place-items-center rounded-full border border-dashed border-input text-muted-foreground">
            <UserRound className="size-4" aria-hidden="true" />
          </span>
          <p className="min-w-0 flex-1 text-xs sm:text-[13px] font-medium text-muted-foreground truncate">
            Enter EVM address
          </p>
        </div>
      );
    }

    if (evmStatus?.status === "loading") {
      return (
        <div aria-busy="true" className={cn(card, className)}>
          <Skeleton className="size-9 sm:size-10 shrink-0 rounded-full bg-border" />
          <div className="space-y-1.5 flex-1 min-w-0">
            <Skeleton className="h-3.5 w-32 rounded-full bg-border" />
            <Skeleton className="h-3 w-20 rounded-full bg-border" />
          </div>
        </div>
      );
    }

    if (evmStatus?.status === "invalid") {
      return (
        <div className={cn(card, className)}>
          <span className="grid size-9 sm:size-10 shrink-0 place-items-center rounded-full bg-destructive text-white shadow-[0_2px_8px_rgba(200,16,46,0.35),inset_0_1px_1px_rgba(255,255,255,0.35)]">
            <UserRound className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs sm:text-[13px] font-semibold text-destructive">
              {evmStatus.error || "Invalid Arc address"}
            </p>
            <p className="text-[11px] sm:text-xs text-muted-foreground truncate">
              Arc network not supported or invalid format
            </p>
          </div>
          <div className="w-16 flex items-center justify-center shrink-0">
            <span className="grid size-[30px] shrink-0 place-items-center rounded-full bg-destructive text-white shadow-2xs">
              <X className="size-4 stroke-[2.75]" aria-hidden="true" />
            </span>
          </div>
        </div>
      );
    }

    if (evmStatus?.status === "valid") {
      const hasEns = Boolean(evmStatus.ensName);
      const ensName = evmStatus.ensName;
      const ensAvatar = evmStatus.ensAvatar;

      return (
        <div className={cn(card, className)}>
          {ensAvatar ? (
            <Image
              src={ensAvatar}
              alt=""
              width={36}
              height={36}
              unoptimized
              className="size-9 sm:size-10 shrink-0 rounded-full object-cover"
            />
          ) : (
            <span className="grid size-9 sm:size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-primary dark:bg-primary/25 dark:text-primary-foreground">
              <ArcNetworkIcon size={18} />
            </span>
          )}
          <div className="min-w-0 flex-1">
            {hasEns ? (
              <>
                <p className="truncate text-xs sm:text-[13px] font-semibold text-foreground tracking-[-0.01em]">
                  {ensName}
                </p>
                <p className="text-[11px] sm:text-xs text-muted-foreground truncate tracking-wide font-medium">
                  {handle.slice(0, 6)}...{handle.slice(-4)} • Arc EVM
                </p>
              </>
            ) : (
              <>
                <p className="truncate text-xs sm:text-[13.5px] font-semibold text-foreground tracking-wider">
                  {handle.slice(0, 6)}...{handle.slice(-4)}
                </p>
                <p className="text-[11px] sm:text-xs text-muted-foreground truncate font-medium">
                  Arc EVM Address
                </p>
              </>
            )}
          </div>
          <div className="w-16 flex items-center justify-center shrink-0">
            <span className="grid size-[30px] shrink-0 place-items-center rounded-full bg-success text-white shadow-2xs">
              <Check className="size-4 stroke-[2.75]" aria-hidden="true" />
            </span>
          </div>
        </div>
      );
    }
  }

  const targetPlatform = (platform === "arc" ? "x" : platform) as Platform;
  const name = PLATFORM_NAMES[targetPlatform];
  const what = PLATFORM_INFO[targetPlatform].handleWord;
  if (lookup.status === "idle") {
    return (
      <div className={cn(card, className)}>
        <span className="grid size-9 shrink-0 place-items-center rounded-full border border-dashed border-input text-muted-foreground">
          <UserRound className="size-4" aria-hidden="true" />
        </span>
        <p className="min-w-0 flex-1 text-xs sm:text-[13px] font-medium text-muted-foreground truncate">
          {handle ? PLATFORM_INFO[targetPlatform].usernameRule : `Type their ${name} ${what} to see who you're paying.`}
        </p>
      </div>
    );
  }

  if (lookup.status === "loading") {
    return (
      <div aria-busy="true" className={cn(card, className)}>
        <Skeleton className="size-11 shrink-0 rounded-full bg-border" />
        <div className="space-y-2">
          <Skeleton className="h-3.5 w-28 rounded-full bg-border" />
          <Skeleton className="h-3 w-20 rounded-full bg-border" />
        </div>
      </div>
    );
  }

  if (lookup.status === "missing") {
    return (
      <div className={cn(card, "animate-in duration-300 fade-in-0 motion-reduce:animate-none", className)}>
        <span className="grid size-11 shrink-0 place-items-center rounded-full border border-dashed border-destructive/50 text-destructive">
          <UserRound className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold tracking-[-0.01em]">{typedRecipient(targetPlatform, handle)}</p>
          <p className="text-[13px] text-pretty text-muted-foreground">
            {notFoundText(targetPlatform, { bot: lookup.bot, amount })}
            {PLATFORM_INFO[targetPlatform].unseen ? null : typedById(targetPlatform) ? " Check the digits." : " Check the spelling."}
          </p>
        </div>
      </div>
    );
  }

  const profile = lookup.status === "found" ? lookup.profile : null;
  return (
    <div className={cn(card, "animate-in duration-300 fade-in-0 motion-reduce:animate-none", className)}>
      <span className="relative size-11 shrink-0">
        {profile?.avatarUrl ? (
          // Without a referrer: X's image server refuses pictures to pages on other sites.
          <Image
            src={profile.avatarUrl}
            alt=""
            width={44}
            height={44}
            unoptimized
            referrerPolicy="no-referrer"
            className="size-11 rounded-full object-cover"
          />
        ) : (
          <GradientAvatar seed={handle} size={44} />
        )}
        <span
          className={cn(
            "absolute -right-0.5 -bottom-0.5 grid size-[18px] place-items-center rounded-full ring-2 ring-card",
            PLATFORM_MARK[targetPlatform],
          )}
        >
          <PlatformLogo platform={targetPlatform} className="size-2.5" />
        </span>
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-semibold tracking-[-0.01em]">{profile?.name ?? typedRecipient(targetPlatform, handle)}</p>
        <p className="truncate text-[13px] text-muted-foreground">
          {profile?.usernameBound
            ? `@${profile.handle} · not on Fazer yet`
            : profile?.unverified
              ? `ID ${profile.handle} · not yet verified by Telegram`
            : profile
              ? atHandle(targetPlatform, profile.handle)
              : `Fazer checks this ${what} on ${name} when you send.`}
        </p>
      </div>
      {profile ? (
        <span
          className={cn(
            "shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap",
            profile.onDots ? "bg-success/12 text-success-ink" : "bg-card text-muted-foreground",
          )}
        >
          {profile.onDots ? "On Fazer" : "New to Fazer"}
        </span>
      ) : null}
    </div>
  );
}
