"use client";

import { AlertCircle, ArrowLeft, ArrowUpRight, BadgeCheck, Check, ChevronDown, ChevronRight, ChevronUp, EyeOff, Lock, LockOpen, RotateCw, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { AnimatedSuccessBadge } from "@/components/animated-success-badge";
import { FazerReceiptCard } from "@/components/fazer-receipt";
import { WizardFooter } from "@/components/wizard-footer";
import { PlatformAvatar } from "@/components/platform-avatar";
import { SocialAvatar } from "@/components/social-avatar";
import { PlatformLogo } from "@/components/platform";
import { useSession } from "@/components/session";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { shortAddress } from "@/lib/address";
import { showUsdc, sumUsdc } from "@/lib/amount";
import {
  claimableResponse,
  claimCheckResponse,
  claimLinkResponse,
  claimResponse,
  linkedClaimableResponse,
  type ClaimCheckResponse,
  type ClaimResponse,
  type LinkedClaimableResponse,
} from "@/lib/api/contract";
import { apiRequest } from "@/lib/api/client";
import { useApi } from "@/lib/api/use-api";
import { claimFeeDisplay } from "@/lib/fee-display";
import { FAZER_MAINNET_CLAIM_FEE_BPS } from "@/lib/fees";
import { txUrl } from "@/lib/explorer";
import { primaryChainIdForMode } from "@/lib/chain";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";
import type { NetworkMode } from "@/lib/network-mode";
import { formatDay } from "@/lib/payment-labels";
import {
  atHandle,
  cleanUsername,
  HANDLE_PATTERNS,
  handleLabel,
  isPlatformTemporarilyDisabled,
  PLATFORM_INFO,
  PLATFORM_NAMES,
  PLATFORMS,
  typedById,
  type Platform,
} from "@/lib/platforms";
import { claimSignInErrorMessage } from "@/lib/oauth-messages";
import { claimStartPath } from "@/lib/oauth-paths";
import { useExtensionSurface, withSurface } from "@/lib/extension-surface";
import { startVisibilityGatedInterval } from "@/lib/visibility-poll";
import { registryEntryBySymbol } from "@/lib/tokenized-stock-registry";
import { STACKED_CARD_CLASS, STACKED_CARD_OVERLAP } from "@/lib/stacked-card";
import { cn } from "@/lib/utils";

/** Canonical display casing for a token: registry symbols keep their `Xyzc` form, the rest uppercase. */
function displayTokenSymbol(token?: string | null): string {
  const raw = (token ?? "USDC").trim();
  const entry = registryEntryBySymbol(raw);
  if (entry && entry.symbol.toLowerCase() === raw.toLowerCase()) return entry.symbol;
  return raw.toUpperCase();
}
import { DrawerPortal } from "@/components/drawer-shell";
import { ClaimSummaryBanner } from "@/components/claim-drawer";
import { UserProfileDrawer, type FazerUserProfileData } from "@/components/user-profile-drawer";
import { openFazerProfile, SenderProfilePill } from "@/components/sender-profile-pill";
import { useTelegramWebApp } from "@/lib/telegram-context";
import { CLAIM_CHAIN_OPTIONS, ClaimDestination } from "./claim-destination";
import { TelegramClaim } from "./telegram-claim";
import { AssetTokenIcon } from "@/components/asset-token-icon";
import { AssetLogoStack, formatClaimExpiry, formatClaimRelativeTime, groupClaimsByToken, LINKED_CLAIMS_CHANGED_EVENT } from "@/components/claim-assets";
import { notifyAssetActivityChanged } from "@/lib/asset-activity-refresh";
import { TOKENIZED_STOCKS_CHANGED_EVENT } from "@/lib/tokenized-stocks";
import { ConnectedAccountsDrawerContent } from "./connected-accounts-drawer";
import { LoadFailed } from "./load-failed";

/** The platforms whose sign-in is a trip to the platform's own site and back (OAuth), like X. */
const OAUTH_PLATFORMS = PLATFORMS.filter((p) => PLATFORM_INFO[p].signIn === "oauth");

/**
 * Re-runs `reload` when the tab comes back to the foreground, at most once per `cooldownMs`.
 * `focus` and `visibilitychange` both fire for a single tab switch, and a user bouncing
 * rapidly between the sign-in and claim tabs must not turn each hop into a fresh request
 * against the public (auth-latch-exempt) claim endpoints. The clock is armed when the effect
 * attaches, because attaching means the data was just fetched or is in flight.
 */
function useFocusRefetch(active: boolean, reload: () => void, cooldownMs = 5_000) {
  const lastFiredAtRef = useRef(0);
  useEffect(() => {
    if (!active) return;
    lastFiredAtRef.current = Date.now();
    const check = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastFiredAtRef.current < cooldownMs) return;
      lastFiredAtRef.current = now;
      reload();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [active, reload, cooldownMs]);
}

/**
 * How signing in went, when an OAuth platform's callback brings people back with `?<platform>=verified`
 * or `?<platform>_error=`. The query is then dropped, so a reload is quiet.
 */
export function useOAuthReturn() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [result] = useState<{ returned: boolean; platform: Platform | null; error: string | null }>(() => {
    for (const platform of OAUTH_PLATFORMS) {
      const code = params.get(`${platform}_error`);
      if (params.get(platform) === "verified" || code !== null) {
        return {
          returned: true,
          platform,
          error: code === null ? null : claimSignInErrorMessage(platform, code),
        };
      }
    }
    return { returned: false, platform: null, error: null };
  });
  const [error, setError] = useState(result.error);

  useEffect(() => {
    if (result.returned) router.replace(pathname, { scroll: false });
  }, [result, pathname, router]);

  return { returned: result.returned, platform: result.platform, error, dismiss: () => setError(null) };
}

/** Links that leave the page open in a new tab from the extension's side panel, since platforms and Google won't load inside it. */
const outside = (newTab: boolean) => (newTab ? { target: "_blank", rel: "noopener" } : {});

/** Recipients may never see the Google sign-in screen, so the terms are named beside signing in too. */
export function Terms({ newTab = false }: { newTab?: boolean }) {
  return (
    <p className="text-center text-[11px] text-pretty text-muted-foreground/50">
      By claiming you agree to the{" "}
      <Link
        prefetch={false}
        href="/terms"
        {...outside(newTab)}
        className="underline underline-offset-4 hover:text-muted-foreground/80 transition-colors"
      >
        terms of use
      </Link>{" "}
      and{" "}
      <Link
        prefetch={false}
        href="/privacy"
        {...outside(newTab)}
        className="underline underline-offset-4 hover:text-muted-foreground/80 transition-colors"
      >
        privacy policy
      </Link>
      .
    </p>
  );
}

/** "Sign in with X" to claim, on any OAuth platform: its consent screen, then back here with a claim session. */
export function SignInWithOAuth({
  platform,
  returnPath,
  handle,
  label = `Sign in with ${PLATFORM_NAMES[platform]}`,
  newTab = false,
  terms = true,
  compact = false,
  chevron = false,
}: {
  platform: Platform;
  returnPath: string;
  handle?: string;
  label?: string;
  newTab?: boolean;
  terms?: boolean;
  compact?: boolean;
  chevron?: boolean;
}) {
  return (
    <div className="space-y-3 flex flex-col items-center">
      <Button
        asChild
        size={compact ? "lg" : "xl"}
        className={cn(
          "rounded-full bg-theme-btn text-white hover:opacity-95 shadow-sm font-semibold transition-all active:scale-[0.98]",
          compact ? "h-10 px-6 text-[13.5px] w-auto min-w-[190px]" : "w-full",
        )}
      >
        <a href={claimStartPath(platform, returnPath, handle)} {...outside(newTab)}>
          <PlatformLogo platform={platform} className={compact ? "size-3.5" : undefined} />
          {label}
          {chevron ? <ChevronRight className="size-4 -mr-1" aria-hidden="true" /> : null}
          {newTab ? <ArrowUpRight className="size-3.5 opacity-70" aria-hidden="true" /> : null}
        </a>
      </Button>
      {terms ? <Terms newTab={newTab} /> : null}
    </div>
  );
}

async function signOutClaimSession() {
  if (typeof window !== "undefined") {
    sessionStorage.removeItem("fazer_claim_handle");
    sessionStorage.removeItem("fazer_claim_payment_id");
    sessionStorage.removeItem("fazer_claim_oauth_step");
  }
  try {
    await fetch("/api/claim", { method: "DELETE", keepalive: true });
  } catch {
    // Cookie will also expire after TTL
  }
}

/**
 * The display fields a queued claim needs after `/api/claim` refetches and the claimed payment drops
 * out of `activePayments`: pinned at queue time so the stepper, hero and receipt never regress.
 */
type ClaimedPaymentSnapshot = {
  id: string;
  receive: string;
  amount?: string;
  fee?: string;
  claimFeeBps?: number;
  token?: string;
  requiresPassword: boolean;
  isPrivate?: boolean;
  networkMode?: NetworkMode;
  sender?: { handle?: string; avatarUrl?: string | null };
};

/** Minimal single-line payment summary card: sender + optional details chevron on the left, optional lock + USDC amount on the right. */
export function PaymentSummaryHero({
  senderHandle,
  avatarUrl,
  amount,
  token,
  requiresPassword,
  isPrivate,
  onClickSender,
  onOpenDetails,
  detailsOpen = false,
}: {
  senderHandle: string;
  avatarUrl?: string | null;
  amount: string;
  /** Claimed asset symbol; defaults to USDC for Arc/USDC claims. */
  token?: string;
  requiresPassword?: boolean;
  isPrivate?: boolean;
  onClickSender?: () => void;
  onOpenDetails?: () => void;
  detailsOpen?: boolean;
}) {
  const inner = (
    <>
      <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
        {avatarUrl ? (
          <img
            src={avatarUrl}
            alt={senderHandle}
            className="size-8.5 sm:size-10 rounded-full object-cover ring-1 ring-border/80 shadow-xs shrink-0 select-none"
          />
        ) : (
          <div className="size-8.5 sm:size-10 rounded-full bg-primary/10 text-primary dark:bg-primary/20 grid place-items-center font-bold text-sm ring-1 ring-border/80 shadow-xs shrink-0">
            {senderHandle.slice(0, 1).toUpperCase()}
          </div>
        )}

        <div className="flex items-center gap-1 min-w-0">
          <span className="text-[13px] sm:text-[14px] font-medium text-muted-foreground whitespace-nowrap shrink-0">
            <span className="sm:hidden">From</span>
            <span className="hidden sm:inline">Payment from</span>
          </span>
          {onClickSender && !onOpenDetails ? (
            <button
              type="button"
              onClick={onClickSender}
              className="text-[14px] sm:text-[15px] font-bold text-foreground hover:underline truncate cursor-pointer"
            >
              @{senderHandle}
            </button>
          ) : (
            <span className="text-[14px] sm:text-[15px] font-bold text-foreground truncate">
              @{senderHandle}
            </span>
          )}
          {onOpenDetails && (
            <ChevronDown
              className={cn(
                "size-4 text-muted-foreground shrink-0 transition-transform duration-200",
                detailsOpen && "rotate-180 text-foreground",
              )}
              aria-hidden="true"
            />
          )}
        </div>
      </div>

      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
        {isPrivate && (
          <EyeOff
            className="size-3.5 text-muted-foreground shrink-0"
            aria-label="Private payment"
          />
        )}
        {requiresPassword && (
          <Lock
            className="size-3.5 text-muted-foreground shrink-0"
            aria-label="Password protected"
          />
        )}
        <AssetTokenIcon symbol={token} size={20} className="size-4.5 sm:size-5 select-none" />
        <span className="text-[15.5px] sm:text-[19px] font-bold text-foreground fazer-num tracking-tight">
          {showUsdc(amount)}
        </span>
        <span className="text-[11.5px] sm:text-xs font-semibold text-muted-foreground">{displayTokenSymbol(token)}</span>
      </div>
    </>
  );

  if (onOpenDetails) {
    return (
      <button
        type="button"
        onClick={onOpenDetails}
        aria-expanded={detailsOpen}
        aria-label={`View payment details from @${senderHandle}`}
        className="w-full surface rounded-[22px] border border-border/80 px-3.5 sm:px-4 py-3 sm:py-3.5 flex items-center justify-between gap-2 sm:gap-3 shadow-xs hover:bg-muted/30 active:scale-[0.99] transition-all cursor-pointer select-none text-left"
      >
        {inner}
      </button>
    );
  }

  return (
    <div className="surface rounded-[22px] border border-border/80 px-3.5 sm:px-4 py-3 sm:py-3.5 flex items-center justify-between gap-2 sm:gap-3 shadow-xs">
      {inner}
    </div>
  );
}

/** Clean 2-step or 3-step horizontal progress bar for social escrow claim verification. */
export function ClaimStepper({
  isAuthenticated,
  isAuthStepConfirmed = true,
  requiresPassword,
  isPasswordVerified,
  isClaimCompleted = false,
}: {
  isAuthenticated: boolean;
  isAuthStepConfirmed?: boolean;
  requiresPassword: boolean;
  isPasswordVerified: boolean;
  isClaimCompleted?: boolean;
}) {
  const authDone = isAuthenticated && isAuthStepConfirmed;
  const readyToClaim = authDone && (!requiresPassword || isPasswordVerified);

  if (!requiresPassword) {
    return (
      <div className="flex items-center gap-3 px-1">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "size-6 rounded-full text-[12px] font-semibold grid place-items-center shrink-0 transition-colors",
              isAuthenticated
                ? "bg-success text-white"
                : "bg-theme-btn text-white shadow-xs",
            )}
          >
            {isAuthenticated ? <Check className="size-3.5 stroke-[2.5]" /> : "1"}
          </span>
          <span
            className={cn(
              "text-[13px] font-semibold tracking-tight",
              !authDone ? "text-foreground" : "text-muted-foreground",
            )}
          >
            Sign-in auth
          </span>
        </div>

        <div className="h-px flex-1 bg-border" />

        <div className="flex items-center gap-2">
          <span
            className={cn(
              "size-6 rounded-full text-[12px] font-semibold grid place-items-center shrink-0 transition-colors",
              isClaimCompleted
                ? "bg-success text-white"
                : readyToClaim
                  ? "bg-theme-btn text-white shadow-xs"
                  : "bg-muted text-muted-foreground border border-border",
            )}
          >
            {isClaimCompleted ? <Check className="size-3.5 stroke-[2.5]" /> : "2"}
          </span>
          <span
            className={cn(
              "text-[13px] font-semibold tracking-tight",
              readyToClaim && !isClaimCompleted ? "text-foreground" : "text-muted-foreground",
            )}
          >
            Claim to address
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 sm:gap-3 px-1">
      <div className="flex items-center gap-1.5 sm:gap-2">
        <span
          className={cn(
            "size-6 rounded-full text-[12px] font-semibold grid place-items-center shrink-0 transition-colors",
            isAuthenticated
              ? "bg-success text-white"
              : "bg-theme-btn text-white shadow-xs",
          )}
        >
          {isAuthenticated ? <Check className="size-3.5 stroke-[2.5]" /> : "1"}
        </span>
        <span
          className={cn(
            "text-[12.5px] sm:text-[13px] font-semibold tracking-tight truncate",
            !authDone ? "text-foreground" : "text-muted-foreground",
          )}
        >
          Sign-in auth
        </span>
      </div>

      <div className="h-px flex-1 bg-border" />

      <div className="flex items-center gap-1.5 sm:gap-2">
        <span
          className={cn(
            "size-6 rounded-full text-[12px] font-semibold grid place-items-center shrink-0 transition-colors",
            isPasswordVerified
              ? "bg-success text-white"
              : authDone
                ? "bg-theme-btn text-white shadow-xs"
                : "bg-muted text-muted-foreground border border-border",
          )}
        >
          {isPasswordVerified ? <Check className="size-3.5 stroke-[2.5]" /> : "2"}
        </span>
        <span
          className={cn(
            "text-[12.5px] sm:text-[13px] font-semibold tracking-tight truncate",
            authDone && !isPasswordVerified ? "text-foreground" : "text-muted-foreground",
          )}
        >
          Password
        </span>
      </div>

      <div className="h-px flex-1 bg-border" />

      <div className="flex items-center gap-1.5 sm:gap-2">
        <span
          className={cn(
            "size-6 rounded-full text-[12px] font-semibold grid place-items-center shrink-0 transition-colors",
            isClaimCompleted
              ? "bg-success text-white"
              : isPasswordVerified
                ? "bg-theme-btn text-white shadow-xs"
                : "bg-muted text-muted-foreground border border-border",
          )}
        >
          {isClaimCompleted ? <Check className="size-3.5 stroke-[2.5]" /> : "3"}
        </span>
        <span
          className={cn(
            "text-[12.5px] sm:text-[13px] font-semibold tracking-tight truncate",
            isPasswordVerified && !isClaimCompleted ? "text-foreground" : "text-muted-foreground",
          )}
        >
          Claim address
        </span>
      </div>
    </div>
  );
}

function ErrorNote({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-2.5 text-left text-sm text-destructive">
      <p className="flex-1 text-pretty">{message}</p>
      <Button variant="ghost" size="sm" className="-my-1.5 -mr-2" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}

export function ClaimSkeleton() {
  return (
    <div aria-busy="true" className="surface flex flex-col items-center rounded-[28px] px-6 py-10">
      <Skeleton className="size-28 rounded-full bg-muted" />
      <Skeleton className="mt-6 h-6 w-48 rounded-full bg-muted" />
      <Skeleton className="mt-3 h-4 w-64 max-w-full rounded-full bg-muted" />
      <Skeleton className="mt-7 h-12 w-full rounded-full bg-muted" />
    </div>
  );
}

// Claimed status banner for individual payments with live on-chain receipt details
function ClaimedSuccessCard({
  claim,
  amount,
  settled: settledProp,
  embedded = false,
  onDone,
  keepSessionOnDone = false,
  paymentNetworkMode,
  paymentFee,
  paymentClaimFeeBps,
  paymentToken,
}: {
  claim: ClaimResponse;
  amount: string;
  settled: boolean;
  embedded?: boolean;
  onDone?: () => void;
  keepSessionOnDone?: boolean;
  paymentNetworkMode?: NetworkMode;
  paymentFee?: string;
  paymentClaimFeeBps?: number;
  paymentToken?: string;
}) {
  const surface = useExtensionSurface();
  const router = useRouter();
  const [viewerNetworkMode] = useNetworkMode();
  const [liveStatus, setLiveStatus] = useState<{
    settled: boolean;
    explorerUrl: string | null;
    txHash: string | null;
    chain?: string;
    destination?: string | null;
    networkMode?: NetworkMode;
    networkFee?: string;
    fazerFee?: string;
    netAmount?: string;
    tokenSymbol?: string;
    claimFeeBps?: number;
  }>(() => {
    const bootChain = primaryChainIdForMode(paymentNetworkMode ?? viewerNetworkMode);
    const bootMode = paymentNetworkMode ?? viewerNetworkMode;
    return {
      settled: settledProp,
      explorerUrl: claim.txHash && (!claim.chain || claim.chain === bootChain) ? txUrl(claim.txHash, bootChain, bootMode) : null,
      txHash: claim.txHash ?? null,
      chain: claim.chain,
      destination: claim.externalAddress ?? claim.to,
    };
  });
  const effectiveMode: NetworkMode = liveStatus.networkMode ?? paymentNetworkMode ?? viewerNetworkMode;
  const primaryChain = primaryChainIdForMode(effectiveMode);
  const [pollExhausted, setPollExhausted] = useState(false);
  const [claimFailure, setClaimFailure] = useState<string | null>(null);
  const [pollNonce, setPollNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = (ms: number) => {
      if (cancelled || timer !== null) return;
      timer = setTimeout(() => void poll(), ms);
    };

    const poll = async () => {
      timer = null;
      if (cancelled) return;
      // Hidden tabs skip the network round trip entirely but keep the chain alive;
      // returning to visible triggers one immediate poll below.
      if (document.visibilityState !== "visible") {
        schedule(2_500);
        return;
      }
      if (attempts >= 40) {
        setPollExhausted(true);
        return;
      }
      attempts += 1;
      try {
        const res = await fetch(`/api/claim/status/${encodeURIComponent(claim.paymentId)}`, { cache: "no-store" });
        const body = (await res.json().catch(() => null)) as {
          settled?: boolean;
          status?: string;
          failureReason?: string | null;
          explorerUrl?: string | null;
          txHash?: string | null;
          chain?: string;
          destination?: string | null;
          networkMode?: NetworkMode;
          networkFee?: string;
          fazerFee?: string;
          netAmount?: string;
          tokenSymbol?: string;
          claimFeeBps?: number;
        } | null;
        if (cancelled) return;
        // A recorded settlement failure ends the poll: the claim is not coming, so surface the
        // reason instead of spinning until the attempt budget runs out.
        if (res.ok && body && !body.settled && body.status === "held" && body.failureReason) {
          setClaimFailure(body.failureReason);
          return;
        }
        if (res.ok && body) {
          const nextTxHash = body.txHash ?? null;
          const nextChain = body.chain ?? claim.chain;
          const nextMode = body.networkMode ?? effectiveMode;
          const nextHomeChain = primaryChainIdForMode(nextMode);
          const nextExplorerUrl =
            body.explorerUrl ?? (nextTxHash && (!nextChain || nextChain === nextHomeChain) ? txUrl(nextTxHash, nextHomeChain, nextMode) : null);
          setLiveStatus({
            settled: Boolean(body.settled),
            explorerUrl: nextExplorerUrl,
            txHash: nextTxHash,
            chain: nextChain,
            destination: body.destination ?? claim.externalAddress ?? claim.to,
            networkMode: body.networkMode,
            networkFee: body.networkFee,
            fazerFee: body.fazerFee,
            netAmount: body.netAmount,
            tokenSymbol: body.tokenSymbol,
            claimFeeBps: body.claimFeeBps,
          });
          if (body.settled && (nextTxHash || nextExplorerUrl)) return;
        }
      } catch {
        // Keep polling quietly
      }
      if (!cancelled && attempts < 40) {
        schedule(Math.min(8_000, 1_800 * 2 ** Math.min(attempts - 1, 2)));
      } else if (!cancelled) {
        setPollExhausted(true);
      }
    };

    const onVisible = () => {
      if (cancelled || document.visibilityState !== "visible") return;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      void poll();
    };
    document.addEventListener("visibilitychange", onVisible);
    schedule(400);
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [claim.paymentId, claim.chain, claim.externalAddress, claim.to, primaryChain, effectiveMode, pollNonce]);

  const settled = (settledProp || liveStatus.settled) && Boolean(liveStatus.txHash || liveStatus.explorerUrl || pollExhausted);
  // On mainnet the home chain is Base: a stored "arc" claim chain can only be legacy data,
  // never the real settlement rail, so normalize it before labelling or linking anywhere.
  const rawChain = liveStatus.chain ?? claim.chain;
  const activeChainId = effectiveMode === "mainnet" && (!rawChain || rawChain === "arc") ? "base" : (rawChain ?? primaryChain);
  const chainLabel =
    CLAIM_CHAIN_OPTIONS.find((c) => c.id === activeChainId)?.name ?? (effectiveMode === "mainnet" ? "Base" : "Arc Network");
  const displayDest = liveStatus.destination ?? claim.externalAddress ?? claim.to;
  const shortDest =
    displayDest.startsWith("0x") && displayDest.length === 42
      ? shortAddress(displayDest)
      : `${displayDest.slice(0, 6)}…${displayDest.slice(-4)}`;
  const explorerUrl = liveStatus.explorerUrl ?? null;
  const chainIcon = CLAIM_CHAIN_OPTIONS.find((c) => c.id === activeChainId)?.icon ?? (effectiveMode === "mainnet" ? "/brand/base.svg" : "/brand/arc.svg");
  const handleDone = () => {
    if (!keepSessionOnDone) void signOutClaimSession();
    if (onDone) onDone();
    else router.push(surface ? withSurface("/panel", surface) : "/wallet");
  };

  if (claimFailure) {
    return (
      <div className={cn(!embedded && "surface rounded-[28px] border border-border/80 p-6 sm:p-7 shadow-xs")}>
        <div className="text-center space-y-3 py-1">
          <h3 className="text-[18px] font-bold text-foreground tracking-tight">Claim didn&apos;t complete</h3>
          <p className="mx-auto max-w-[46ch] text-[13.5px] text-muted-foreground break-words whitespace-pre-wrap">
            {claimFailure}
          </p>
          <div className="flex gap-2.5 pt-1">
            <Button
              variant="secondary"
              size="lg"
              className="flex-1 rounded-full"
              onClick={() => {
                setClaimFailure(null);
                setPollExhausted(false);
                setPollNonce((n) => n + 1);
              }}
            >
              <RotateCw aria-hidden="true" />
              Check status
            </Button>
            {onDone && (
              <Button variant="secondary" size="lg" className="flex-1 rounded-full" onClick={handleDone}>
                Done
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <ClaimedReceipt
      settled={settled}
      amount={liveStatus.netAmount ?? amount}
      shortDest={shortDest}
      displayDest={displayDest}
      chainLabel={chainLabel}
      chainIcon={chainIcon}
      txHash={liveStatus.txHash}
      explorerUrl={explorerUrl}
      paymentId={claim.paymentId}
      embedded={embedded}
      onDone={handleDone}
      networkMode={effectiveMode}
      networkFee={liveStatus.networkFee}
      fazerFee={liveStatus.fazerFee ?? (effectiveMode === "mainnet" ? claimFeeDisplay({ feeUsdc: paymentFee ?? "0.00", feeBps: liveStatus.claimFeeBps ?? paymentClaimFeeBps ?? Number(FAZER_MAINNET_CLAIM_FEE_BPS), networkMode: "mainnet" }, liveStatus.tokenSymbol ?? paymentToken ?? "USDC").text : undefined)}
      tokenSymbol={liveStatus.tokenSymbol ?? paymentToken}
    />
  );
}

/** The claim receipt: settling, then Claimed, for a payment delivered to `displayDest`. */
export function ClaimedReceipt({
  settled,
  amount,
  shortDest,
  displayDest,
  chainLabel,
  chainIcon,
  txHash,
  explorerUrl,
  paymentId,
  embedded = false,
  onDone,
  networkMode,
  networkFee,
  fazerFee,
  tokenSymbol,
}: {
  settled: boolean;
  amount: string;
  shortDest: string;
  displayDest: string;
  chainLabel: string;
  chainIcon: string;
  txHash: string | null;
  explorerUrl: string | null;
  paymentId: string;
  embedded?: boolean;
  onDone?: () => void;
  networkMode?: NetworkMode;
  networkFee?: string;
  fazerFee?: string;
  tokenSymbol?: string;
}) {
  const feeMode: NetworkMode = networkMode ?? (/base/i.test(chainLabel) ? "mainnet" : "testnet");
  const assetSymbol = displayTokenSymbol(tokenSymbol);
  return (
    <div
      className={cn(
        !embedded && "surface rounded-[28px] border border-border/80 p-6 sm:p-7 shadow-xs",
      )}
    >
      <FazerReceiptCard
        title={settled ? "Claimed" : "Claiming Payment"}
        subtitle={settled
          ? `${showUsdc(amount)} ${assetSymbol} delivered to ${shortDest} on ${chainLabel}.`
          : `${showUsdc(amount)} ${assetSymbol} is settling to ${shortDest} on ${chainLabel}.`}
        status={settled ? "confirmed" : "pending"}
        showHeader={!embedded}
        network={{ name: chainLabel, icon: chainIcon }}
        networkFee={networkFee ?? (feeMode === "testnet" ? "Free · Sponsored" : "Base network gas")}
        fazerFee={fazerFee ?? (feeMode === "testnet" ? "Free · Sponsored" : claimFeeDisplay({ feeUsdc: "0.00", feeBps: Number(FAZER_MAINNET_CLAIM_FEE_BPS), networkMode: "mainnet" }, tokenSymbol ?? "USDC").text)}
        txHash={{ hash: txHash, explorerUrl, pendingLabel: `Confirming on ${chainLabel}...` }}
        expandedRows={[
          { label: "Amount Received", value: <>{showUsdc(amount)} {assetSymbol}</> },
          { label: "Destination", value: displayDest, copyValue: displayDest, mono: true },
          { label: "Timestamp", value: new Date().toLocaleString() },
          { label: "Reference ID", value: paymentId, copyValue: paymentId, mono: true },
        ]}
        onDone={onDone}
      />
    </div>
  );
}

/** The claim card's identity step: platform avatar, a title, and what to do next. */
export function ClaimAuthStep({
  platform,
  title,
  subtitle,
  children,
}: {
  platform: Platform;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="py-1.5 space-y-5 text-center">
      <div className="flex flex-col items-center">
        <PlatformAvatar platform={platform} size={42} />
        <p className="mt-3.5 text-[15px] font-semibold text-foreground">{title}</p>
        {subtitle ? <p className="mt-1 text-[12.5px] text-muted-foreground">{subtitle}</p> : null}
      </div>
      {children}
    </div>
  );
}

export function ClaimNextButton({ onClick }: { onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center justify-center gap-1 h-10 px-8 min-w-[170px] rounded-full bg-theme-btn text-white text-[13.5px] font-semibold hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer select-none shadow-none"
    >
      <span>Next</span>
      <ChevronRight className="size-4 -mr-1" aria-hidden="true" />
    </button>
  );
}

/** After POST /api/claim: the claim is signed and the relayer is sending it. */
function Queued({
  claim,
  amount,
  settled,
  embedded = false,
  onDone,
  keepSessionOnDone = false,
  paymentNetworkMode,
  paymentFee,
  paymentClaimFeeBps,
  paymentToken,
}: {
  claim: ClaimResponse;
  amount: string;
  settled: boolean;
  embedded?: boolean;
  onDone?: () => void;
  keepSessionOnDone?: boolean;
  paymentNetworkMode?: NetworkMode;
  paymentFee?: string;
  paymentClaimFeeBps?: number;
  paymentToken?: string;
}) {
  return (
    <ClaimedSuccessCard
      claim={claim}
      amount={amount}
      settled={settled}
      embedded={embedded}
      onDone={onDone}
      keepSessionOnDone={keepSessionOnDone}
      paymentNetworkMode={paymentNetworkMode}
      paymentFee={paymentFee}
      paymentClaimFeeBps={paymentClaimFeeBps}
      paymentToken={paymentToken}
    />
  );
}

/** "Sign in with X as @jack": the platform the payment went to. */
function SignInFor({
  platform,
  returnPath,
  handle,
  label,
}: {
  platform: Platform;
  returnPath: string;
  handle?: string;
  label: string;
}) {
  return <SignInWithOAuth platform={platform} returnPath={returnPath} handle={handle} label={label} compact chevron />;
}

/**
 * A shared claim link, `/claim/<token>`: what the payment is (`GET /api/claim/link/[token]`),
 * clickable Fazer sender profile, OAuth verification, optional claim password check, and destination
 * selection into either a Fazer Wallet or any external EVM/Solana wallet via Circle CCTP V2.
 */
export function ClaimLink({ token }: { token: string }) {
  const returnPath = `/claim/${token}`;
  const { isTma } = useTelegramWebApp();
  const link = useApi(`/api/claim/link/${token}`, claimLinkResponse);
  const session = useApi("/api/claim", claimableResponse);
  const oauthReturn = useOAuthReturn();
  const [queued, setQueued] = useState<ClaimResponse | null>(null);

  // Sender Fazer profile drawer, payment details wizard, & claim password state
  const [profileUser, setProfileUser] = useState<FazerUserProfileData | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [verifyingPassword, setVerifyingPassword] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [passwordExpireSeconds, setPasswordExpireSeconds] = useState(0);
  const [queuedSnapshot, setQueuedSnapshot] = useState<ClaimedPaymentSnapshot | null>(null);

  const payment = link.remote.status === "ready" ? link.remote.data.payment : null;
  const settled = payment?.status === "claimed";
  const reloadLink = link.reload;

  // Follow a queued claim until the escrow says it's claimed.
  useEffect(() => {
    if (!queued || settled) return;
    return startVisibilityGatedInterval(reloadLink, 3_000);
  }, [queued, settled, reloadLink]);

  // 120-second password unlock security countdown timer.
  useEffect(() => {
    if (!unlocked || queued || passwordExpireSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setPasswordExpireSeconds((prev) => {
        if (prev <= 1) {
          setUnlocked(false);
          setPassword("");
          setPasswordError("Password session expired for security. Please re-enter.");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [unlocked, queued, passwordExpireSeconds]);

  // Silently re-check the claim session when returning to this tab so expiry returns cleanly to Step 1.
  const hasSessionAccount = session.remote.status === "ready" && session.remote.data.account !== null;
  const reloadClaimSession = session.reload;
  useFocusRefetch(hasSessionAccount, reloadClaimSession);

  const handleSessionExpired = () => {
    session.set({ account: null, payments: [] });
    session.reload();
    setUnlocked(false);
    setPassword("");
    setPasswordError("");
    setPasswordExpireSeconds(0);
    toast.error("Your sign-in session expired. Please sign in again.");
  };

  if (link.remote.status === "loading") return <ClaimSkeleton />;
  if (link.remote.status === "failed") {
    if (link.remote.error.code === "NOT_FOUND") {
      return (
        <div className="surface rounded-[28px] p-6 sm:p-7 text-center space-y-4">
          <div className="space-y-1.5">
            <p className="text-[20px] font-bold tracking-tight text-foreground">
              This claim link isn&apos;t valid
            </p>
            <p className="mx-auto max-w-[36ch] text-[14px] text-pretty text-muted-foreground">
              Check that you opened the complete link, or go to Claim to inspect payments waiting for your account.
            </p>
          </div>
          <div className="pt-1 flex justify-center">
            <Link
              href="/claim"
              className="inline-flex items-center justify-center h-10 px-6 rounded-full bg-theme-btn text-white text-[13.5px] font-semibold shadow-sm hover:opacity-95 active:scale-[0.98] transition-all"
            >
              Go to Claim
            </Link>
          </div>
        </div>
      );
    }
    return <LoadFailed what="this claim link" error={link.remote.error} onRetry={link.reload} />;
  }
  if (!payment) return <ClaimSkeleton />;

  // Inside Telegram's Mini App, Telegram escrows claim through signed initData instead of OAuth,
  // TelegramClaim proves the recipient and handles password + destination end to end.
  if (isTma && payment.platform === "telegram") {
    return <TelegramClaim token={token} />;
  }

  const account = session.remote.status === "ready" ? session.remote.data.account : null;
  const claimable = session.remote.status === "ready" ? session.remote.data.payments.some((p) => p.id === payment.id) : false;
  const sameAccount =
    account !== null && account.platform === payment.platform && account.username.toLowerCase() === payment.handle.toLowerCase();
  const forSomeoneElse = account !== null && !claimable && !sameAccount;
  const isAuthenticated = Boolean(account && claimable);
  const platformName = PLATFORM_NAMES[payment.platform];
  const senderHandle = payment.sender?.handle ?? "fazer";
  const senderAvatarUrl = payment.sender?.avatarUrl ?? null;
  const isRedacted = Boolean(payment.redacted && !isAuthenticated);
  const recipientDisplay = payment.redacted
    ? `your ${platformName} account`
    : atHandle(payment.platform, payment.handle);

  const handleVerifyPassword = async () => {
    if (!password) {
      setPasswordError("Please enter the claim password");
      return;
    }
    setVerifyingPassword(true);
    try {
      const res = await fetch("/api/claim/verify-password", {
        method: "POST",
        headers: networkModeHeaders({ "content-type": "application/json" }, payment.networkMode),
        body: JSON.stringify({
          paymentId: payment.id,
          password,
          platform: payment.platform,
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        expiresInSeconds?: number;
        error?: { code?: string; message?: string };
      } | null;
      if (res.status === 401 || body?.error?.code === "CLAIM_SESSION_REQUIRED") {
        handleSessionExpired();
        return;
      }
      if (!res.ok || !body?.ok) {
        setPasswordError(body?.error?.message ?? "Incorrect claim password. Please try again.");
        return;
      }
      setUnlocked(true);
      setPasswordExpireSeconds(body.expiresInSeconds ?? 120);
      setPasswordError("");
    } catch {
      setPasswordError("Couldn't verify password right now. Try again.");
    } finally {
      setVerifyingPassword(false);
    }
  };

  const statusLabel =
    payment.status === "claimed"
      ? "Claimed"
      : payment.status === "refunded"
        ? "Refunded"
        : payment.status === "failed"
          ? "Failed"
          : payment.status === "pending"
            ? "Confirming"
            : "Pending";

  const showStepper = payment.status === "held" || payment.status === "pending" || Boolean(queued);

  return (
    <div className="space-y-4">
      {oauthReturn.error ? <ErrorNote message={oauthReturn.error} onDismiss={oauthReturn.dismiss} /> : null}

      {/* Minimal Single-Line Amount Summary Card at the top (click opens Payment Details Fazer_Wizard) */}
      {!isRedacted && (
        <PaymentSummaryHero
          senderHandle={senderHandle}
          avatarUrl={senderAvatarUrl}
          amount={payment.receive}
          token={payment.token}
          requiresPassword={payment.requiresPassword}
          isPrivate={payment.isPrivate}
          onOpenDetails={() => setDetailsOpen(true)}
          detailsOpen={detailsOpen}
        />
      )}

      {/* Unified Card: Stepper + Active Verification / Password / Claim Address Flow */}
      <div className="surface rounded-[26px] border border-border/80 p-5 sm:p-6 space-y-5 shadow-xs">
        {showStepper && (
          <ClaimStepper
            isAuthenticated={queued ? true : isAuthenticated}
            isAuthStepConfirmed={queued ? true : undefined}
            requiresPassword={queued ? Boolean(queuedSnapshot?.requiresPassword ?? payment.requiresPassword) : Boolean(payment.requiresPassword)}
            isPasswordVerified={queued ? Boolean(queuedSnapshot?.requiresPassword ?? payment.requiresPassword) : Boolean(payment.requiresPassword && (unlocked || queued))}
            isClaimCompleted={Boolean(queued)}
          />
        )}

        <div className={cn(showStepper && "border-t fazer-hairline pt-5")}>
          {queued ? (
            <Queued
              claim={queued}
              amount={queuedSnapshot?.receive ?? payment.receive}
              settled={settled}
              embedded
              paymentNetworkMode={queuedSnapshot?.networkMode ?? payment.networkMode}
              paymentFee={queuedSnapshot?.fee ?? payment.fee}
              paymentClaimFeeBps={queuedSnapshot?.claimFeeBps ?? payment.claimFeeBps}
              paymentToken={queuedSnapshot?.token ?? payment.token}
            />
          ) : payment.status === "pending" ? (
            <div className="text-center space-y-3 py-1">
              <p className="text-[14px] font-semibold text-foreground">
                Payment is confirming
              </p>
              <p className="text-[12.5px] text-muted-foreground">
                The payment is confirming on {payment.networkMode === "mainnet" ? "Base" : "Arc"}. Check again in a few seconds.
              </p>
              <Button variant="secondary" size="lg" className="w-full rounded-full" onClick={link.reload}>
                <RotateCw aria-hidden="true" />
                Check again
              </Button>
            </div>
          ) : payment.status === "claimed" ? (
            <div className="text-center space-y-3 py-1">
              <div className="flex justify-center">
                <AnimatedSuccessBadge size="md" />
              </div>
              <h3 className="text-[18px] font-bold text-foreground tracking-tight">
                Already claimed
              </h3>
              <p className="text-[13.5px] text-muted-foreground">
                {payment.redacted
                  ? `This ${payment.isPrivate ? "private " : ""}payment to ${recipientDisplay} has already been claimed.`
                  : `${showUsdc(payment.receive)} ${displayTokenSymbol(payment.token)} sent by @${senderHandle} has already been claimed.`}
              </p>
            </div>
          ) : payment.status !== "held" ? (
            <div className="text-center space-y-2 py-1">
              <h3 className="text-[18px] font-bold text-foreground tracking-tight">
                {payment.status === "refunded" ? "Returned to sender" : "Transfer didn't go through"}
              </h3>
              <p className="text-[13.5px] text-muted-foreground">
                {payment.status === "refunded"
                  ? payment.redacted
                    ? `Nobody claimed it in time, so the funds returned to the sender on ${formatDay(payment.expiresAt)}.`
                    : `Nobody claimed it in time, so funds returned to @${senderHandle} on ${formatDay(payment.expiresAt)}.`
                  : "Nothing is waiting here. The sender can send a new payment."}
              </p>
            </div>
          ) : session.remote.status === "loading" ? (
            <Skeleton className="h-28 w-full rounded-[20px] bg-muted" />
          ) : session.remote.status === "failed" ? (
            <LoadFailed what={`your ${platformName} sign-in`} error={session.remote.error} onRetry={session.reload} />
          ) : !account || forSomeoneElse || !claimable ? (
            /* STEP 1: SIGN IN WITH SOCIAL PLATFORM */
            <div className="py-1.5 space-y-5 text-center">
              <div className="flex flex-col items-center">
                <PlatformAvatar platform={payment.platform} size={42} />
                {isRedacted && (
                  <span className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-muted text-muted-foreground text-[11.5px] font-semibold border border-border/60">
                    <EyeOff className="size-3.5" />
                    <span>Private Payment</span>
                  </span>
                )}
                <p className="mt-3.5 text-[15px] font-semibold text-foreground">
                  {forSomeoneElse
                    ? `Switch to ${recipientDisplay}`
                    : !account
                      ? "Sign in to verify ownership"
                      : "Payment unavailable to claim right now"}
                </p>
                {(forSomeoneElse || account || isRedacted) && (
                  <p
                    className={cn(
                      "mt-2 text-[13px] leading-relaxed max-w-[36ch]",
                      forSomeoneElse
                        ? "text-destructive font-medium"
                        : "text-muted-foreground",
                    )}
                  >
                    {forSomeoneElse
                      ? `You're signed in with ${PLATFORM_NAMES[account.platform]} as ${atHandle(account.platform, account.username)}, but this link is for ${recipientDisplay}.`
                      : isRedacted
                        ? `Sign in with ${platformName} to verify account ownership and reveal payment details.`
                        : "This payment may be within its refund closing window and about to return to the sender."}
                  </p>
                )}
              </div>

              {(!account || forSomeoneElse) && (
                <div className="flex flex-col items-center">
                  <SignInFor
                    platform={payment.platform}
                    returnPath={returnPath}
                    handle={payment.redacted ? undefined : payment.handle}
                    label={payment.redacted ? `Sign in with ${platformName}` : `Continue as ${atHandle(payment.platform, payment.handle)}`}
                  />
                </div>
              )}
            </div>
          ) : payment.requiresPassword && !unlocked ? (
            /* STEP 2: VERIFY CLAIM PASSWORD */
            <div className="space-y-4">
              <div className="flex items-center gap-3 pb-3 border-b border-border/60">
                <PlatformAvatar platform={payment.platform} size={36} />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold text-foreground truncate">
                    Signed in as {atHandle(account.platform, account.username)}
                  </p>
                  <p className="fazer-meta truncate">
                    This payment was protected with a claim password by @{senderHandle}
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex gap-2">
                  <input
                    id={`link-pwd-${payment.id}`}
                    type="password"
                    aria-label="Enter claim password"
                    placeholder="Enter claim password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (passwordError) setPasswordError("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void handleVerifyPassword();
                      }
                    }}
                    autoFocus
                    className={cn(
                      "flex-1 px-4 py-3.5 rounded-xl bg-card border text-[15px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none transition-colors",
                      passwordError
                        ? "border-destructive focus:ring-1 focus:ring-destructive"
                        : "border-border focus:ring-1 focus:ring-primary",
                    )}
                  />
                  <button
                    type="button"
                    disabled={verifyingPassword || !password}
                    onClick={() => void handleVerifyPassword()}
                    className="rounded-xl px-5 text-[13px] font-semibold transition-all shrink-0 cursor-pointer bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] active:scale-[0.98] disabled:opacity-50"
                  >
                    {verifyingPassword ? "Checking..." : "Verify"}
                  </button>
                </div>

                {passwordError && (
                  <p className="text-[12px] font-medium text-destructive pl-0.5">
                    {passwordError}
                  </p>
                )}
              </div>
            </div>
          ) : (
            /* STEP 3 (or Step 2 if no password): CLAIM TO DESTINATION */
            <ClaimDestination
              payment={payment}
              platform={payment.platform}
              returnPath={returnPath}
              password={unlocked ? password : undefined}
              onSessionExpired={handleSessionExpired}
              onQueued={(c) => {
                setQueued(c);
                setQueuedSnapshot({
                  id: payment.id,
                  receive: payment.receive,
                  amount: payment.amount,
                  fee: payment.fee,
                  claimFeeBps: payment.claimFeeBps,
                  token: payment.token,
                  requiresPassword: Boolean(payment.requiresPassword),
                  isPrivate: payment.isPrivate,
                  networkMode: payment.networkMode,
                  sender: payment.sender ? { handle: payment.sender.handle, avatarUrl: payment.sender.avatarUrl } : undefined,
                });
                setPasswordExpireSeconds(0);
                toast.success("Claim sent. It usually lands in under a minute.");
              }}
            />
          )}
        </div>
      </div>



      {/* Canonical Fazer_Wizard Bottom Sheet for Full Payment Details */}
      {!isRedacted && (
        <DrawerPortal isOpen={detailsOpen} onClose={() => setDetailsOpen(false)} zIndex="z-50">
          <motion.div
            layout
            role="dialog"
            aria-modal="true"
            aria-label="Payment Details"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{
              y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
              layout: { duration: 0.3, ease: [0.16, 1, 0.3, 1] },
            }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] sm:max-h-[90dvh] transform-gpu"
          >
            {/* 1. Top Native Drag Handle Pill */}
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

            {/* 2. Canonical Wizard Header */}
            <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
              <button
                type="button"
                onClick={() => setDetailsOpen(false)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Back"
              >
                <ArrowLeft className="size-4 stroke-[2.2]" />
              </button>

              <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
                Payment Details
              </h2>

              <button
                type="button"
                onClick={() => setDetailsOpen(false)}
                className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* 3. Scrollable Wizard Body */}
            <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar p-5 sm:p-6 space-y-4">
              <PaymentSummaryHero
                senderHandle={senderHandle}
                avatarUrl={senderAvatarUrl}
                amount={payment.receive}
                token={payment.token}
                requiresPassword={payment.requiresPassword}
                isPrivate={payment.isPrivate}
                onClickSender={() => void openFazerProfile(senderHandle, payment.sender, setProfileUser)}
              />

              <div className="surface rounded-[22px] border border-border/80 p-4 space-y-3">
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-muted-foreground">Platform</span>
                  <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                    <PlatformAvatar platform={payment.platform} size={18} />
                    <span>{platformName}</span>
                  </span>
                </div>

                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-muted-foreground">Sender</span>
                  <SenderProfilePill
                    senderHandle={senderHandle}
                    avatarUrl={senderAvatarUrl}
                    onClick={() => void openFazerProfile(senderHandle, payment.sender, setProfileUser)}
                  />
                </div>

                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-muted-foreground">Recipient</span>
                  <span className="font-semibold text-foreground">{recipientDisplay}</span>
                </div>

                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-muted-foreground">Network</span>
                  <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                    {payment.networkMode === "mainnet" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src="/brand/base.svg" alt="" width={18} height={18} className="size-[18px] rounded-full object-contain" />
                    ) : (
                      <PlatformAvatar platform="arc" size={18} />
                    )}
                    <span>{payment.networkMode === "mainnet" ? "Base" : "Arc Testnet"}</span>
                  </span>
                </div>

                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-muted-foreground">Tx Hash</span>
                  {payment.txHash ? (
                    <a
                      href={txUrl(payment.txHash, primaryChainIdForMode(payment.networkMode), payment.networkMode)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[#315cff] hover:text-[#274bd9] dark:text-[#527dff] hover:underline transition-colors cursor-pointer"
                    >
                      <span>View on explorer</span>
                      <ArrowUpRight className="size-3.5" />
                    </a>
                  ) : (
                    <span className="font-medium text-muted-foreground">
                      {!isAuthenticated && payment.status === "held" ? "Visible after sign-in" : "Pending on-chain"}
                    </span>
                  )}
                </div>

                {payment.createdAt && (
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="text-muted-foreground">Date / time</span>
                    <span className="font-medium text-foreground">
                      {new Date(payment.createdAt).toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}{" "}
                      ·{" "}
                      {new Date(payment.createdAt).toLocaleTimeString("en-US", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-muted-foreground">Status</span>
                  <span
                    className={cn(
                      "inline-flex items-center px-2.5 py-0.5 rounded-full text-[11.5px] font-semibold border border-border/60",
                      payment.status === "claimed"
                        ? "bg-success/10 text-success"
                        : "bg-muted text-foreground",
                    )}
                  >
                    {statusLabel}
                  </span>
                </div>

                {(payment.status === "held" || payment.status === "pending") && (
                  <div className="rounded-[16px] bg-muted/40 border border-border/50 px-3.5 py-2.5 flex items-center justify-between gap-2 text-[12px]">
                    <span className="text-muted-foreground font-medium shrink-0">Refund policy:</span>
                    <span className="text-foreground font-semibold text-right">
                      {payment.refundHours
                        ? `Funds will refund to @${senderHandle} in ${payment.refundHours} Hrs`
                        : `Expires ${formatDay(payment.expiresAt)}`}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </DrawerPortal>
      )}

      {/* Sender Fazer User Profile Drawer */}
      <UserProfileDrawer
        isOpen={profileUser !== null}
        onClose={() => setProfileUser(null)}
        user={profileUser}
      />
    </div>
  );
}

/**
 * `/claim`. Signed in to Fazer, it starts with the user's linked accounts and what's waiting for each
 * (LinkedClaims). Signed out, or for an account that isn't linked, or to claim to another address, it's
 * signing in with that account, then everything waiting for it (AccountClaims).
 */
export function ClaimInbox({
  inPanel = false,
  onClaimed,
}: {
  inPanel?: boolean;
  onClaimed?: () => void;
  /** When set (e.g. inside ClaimDrawer), the refunds bar opens an in-modal sub-view instead of navigating. */
}) {
  const router = useRouter();
  const { session: fazer } = useSession();
  const [networkMode] = useNetworkMode();
  const oauthReturn = useOAuthReturn();
  // Back from a platform's sign-in, people carry on where they started it.
  const [signingIn, setSigningIn] = useState(oauthReturn.returned);
  const [initialPlatform, setInitialPlatform] = useState<Platform>("x");
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [selectedPlatform, setSelectedPlatform] = useState<Platform | null>(null);

  // Profile Drawer State
  const [profileUser, setProfileUser] = useState<FazerUserProfileData | null>(null);

  // Linked accounts and payments
  const { remote: linkedRemote, reload: reloadLinked } = useApi("/api/claim/linked", linkedClaimableResponse);

  // Expanded payments & password states
  const [activeClaimPayment, setActiveClaimPayment] = useState<LinkedClaimableResponse["accounts"][number]["payments"][number] | null>(null);
  const [passwords, setPasswords] = useState<Record<string, string>>({});
  const [passwordErrors, setPasswordErrors] = useState<Record<string, string>>({});
  const [unlockedPayments, setUnlockedPayments] = useState<Set<string>>(new Set());
  const [passwordExpireSeconds, setPasswordExpireSeconds] = useState<Record<string, number>>({});
  const [verifyingPasswordId, setVerifyingPasswordId] = useState<string | null>(null);
  const [claimingPaymentIds, setClaimingPaymentIds] = useState<Set<string>>(new Set());
  // Ref mirror of the in-flight set: the guard must be synchronous, a state read would
  // let a fast double-tap slip a second POST through before the first render commits.
  const claimingRef = useRef<Set<string>>(new Set());
  const [claimedPayments, setClaimedPayments] = useState<Set<string>>(new Set());

  // 120-second (2 mins) password unlock security countdown timer
  useEffect(() => {
    if (Object.keys(passwordExpireSeconds).length === 0) return;
    const timer = setInterval(() => {
      setPasswordExpireSeconds((prev) => {
        let changed = false;
        const next: Record<string, number> = {};
        for (const [id, sec] of Object.entries(prev)) {
          // If the payment is already claimed or queued, do NOT expire or re-lock it!
          if (claimedPayments.has(id)) {
            continue;
          }
          if (sec > 1) {
            next[id] = sec - 1;
            changed = true;
          } else {
            // Expired after 2 mins: re-lock payment & clear password for security
            changed = true;
            setUnlockedPayments((unlocked) => {
              const updated = new Set(unlocked);
              updated.delete(id);
              return updated;
            });
            setPasswords((pwds) => ({ ...pwds, [id]: "" }));
            setPasswordErrors((errs) => ({
              ...errs,
              [id]: "Password session expired for security. Please re-enter.",
            }));
          }
        }
        return changed ? next : prev;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [claimedPayments, passwordExpireSeconds]);

  // External wallet destination states per payment
  const [useExternalWallet, setUseExternalWallet] = useState<Record<string, boolean>>({});
  const [expandedPaymentDetails, setExpandedPaymentDetails] = useState<Record<string, boolean>>({});
  const [expandedChannels, setExpandedChannels] = useState<Record<string, boolean>>({});
  const [channelDetailId, setChannelDetailId] = useState<string | null>(null);
  useEffect(() => {
    const onChanged = () => reloadLinked();
    window.addEventListener(LINKED_CLAIMS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(LINKED_CLAIMS_CHANGED_EVENT, onChanged);
  }, [reloadLinked]);
  const [showMorePlatforms, setShowMorePlatforms] = useState(false);

  if (fazer.status === "loading") return <ClaimSkeleton />;
  if (fazer.status === "signed-in" && !signingIn) {
    const linkedAccounts = linkedRemote.status === "ready" ? linkedRemote.data.accounts : [];

    // Helper to calculate total USDC waiting on a platform
    const getPlatformPayments = (plat: Platform) => {
      const acc = linkedAccounts.find((a) => a.platform === plat);
      if (!acc) return [];
      return acc.payments.filter((p) => !claimedPayments.has(p.id));
    };

    const getPlatformTotal = (plat: Platform) => {
      const waiting = getPlatformPayments(plat);
      if (waiting.length === 0) return "0.00";
      return showUsdc(sumUsdc(waiting.map((p) => p.receive)));
    };

    const handleVerifyPassword = async (paymentId: string) => {
      const pwd = passwords[paymentId] || "";
      if (!pwd || pwd.length === 0) {
        setPasswordErrors((prev) => ({ ...prev, [paymentId]: "Please enter the claim password" }));
        return;
      }
      setVerifyingPasswordId(paymentId);
      try {
        const res = await fetch("/api/claim/verify-password", {
          method: "POST",
          headers: networkModeHeaders({ "content-type": "application/json" }, networkMode),
          body: JSON.stringify({
            paymentId,
            password: pwd,
            ...(selectedPlatform ? { platform: selectedPlatform } : {}),
          }),
        });
        const body = (await res.json().catch(() => null)) as {
          ok?: boolean;
          expiresInSeconds?: number;
          error?: { message?: string };
        } | null;
        if (!res.ok || !body?.ok) {
          setPasswordErrors((prev) => ({
            ...prev,
            [paymentId]: body?.error?.message ?? "Incorrect claim password. Please try again.",
          }));
          return;
        }
        setUnlockedPayments((prev) => new Set([...prev, paymentId]));
        setPasswordExpireSeconds((prev) => ({ ...prev, [paymentId]: body.expiresInSeconds ?? 120 }));
        setPasswordErrors((prev) => ({ ...prev, [paymentId]: "" }));
      } catch {
        setPasswordErrors((prev) => ({ ...prev, [paymentId]: "Couldn't verify password right now. Try again." }));
      } finally {
        setVerifyingPasswordId(null);
      }
    };

    const handleClaimSingle = async (
      platform: Platform,
      payment: { id: string; receive: string; token?: string | null },
      requiresPassword?: boolean,
      opts?: { toastId?: string },
    ) => {
      const paymentId = payment.id;
      const pwd = passwords[paymentId] || "";
      if (requiresPassword && !pwd) {
        toast.error("Please enter and confirm the claim password first");
        return;
      }

      const isExternal = useExternalWallet[paymentId];
      if (isExternal) {
        if (typeof window !== "undefined") {
          sessionStorage.setItem("fazer_claim_payment_id", paymentId);
        }
        setActiveClaimPayment(null);
        router.push(`/instantclaim/${platform}`);
        return;
      }

      if (claimingRef.current.has(paymentId)) return;
      claimingRef.current.add(paymentId);
      setClaimingPaymentIds((prev) => new Set([...prev, paymentId]));
      const symbol = (payment.token ?? "USDC").toUpperCase();
      // One toast per claim action, updated in place: a shared toastId lets a group claim
      // morph the same toast instead of stacking one notification per payment.
      const toastId = opts?.toastId ?? `claim-${paymentId}`;
      toast.loading(`Claiming ${payment.receive} ${symbol}...`, { id: toastId });
      try {
        await apiRequest("/api/claim/linked", claimResponse, {
          method: "POST",
          body: JSON.stringify({
            platform,
            paymentId,
            ...(requiresPassword ? { password: pwd } : {}),
          }),
        });
        toast.success(`${payment.receive} ${symbol} claimed! Settling into your Fazer wallet.`, { id: toastId });
        if (typeof window !== "undefined" && networkMode === "mainnet") {
          window.dispatchEvent(new Event(TOKENIZED_STOCKS_CHANGED_EVENT));
          window.dispatchEvent(new Event(LINKED_CLAIMS_CHANGED_EVENT));
          notifyAssetActivityChanged();
        }
        setClaimedPayments((prev) => new Set([...prev, paymentId]));
        setActiveClaimPayment(null);
        reloadLinked();
        onClaimed?.();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Couldn't claim payment. Try again.";
        toast.error(msg, { id: toastId });
      } finally {
        claimingRef.current.delete(paymentId);
        setClaimingPaymentIds((prev) => {
          const next = new Set(prev);
          next.delete(paymentId);
          return next;
        });
      }
    };

    const handleOpenProfile = (
      senderHandle: string,
      fallback?: { displayName?: string; avatarUrl?: string | null; walletAddress?: string | null },
    ) => openFazerProfile(senderHandle, fallback, setProfileUser);

    const linkedPlatformSet = new Set(linkedAccounts.map((a) => a.platform));
    const ALL_SOCIAL_META: Array<{ id: Platform; name: string; icon: string }> = [
      { id: "google", name: "Google", icon: "/brand/google.svg" },
      { id: "x", name: "X", icon: "/brand/x.svg" },
      { id: "telegram", name: "Telegram", icon: "/brand/telegram.svg" },
      { id: "discord", name: "Discord", icon: "/brand/discord.svg" },
      { id: "github", name: "GitHub", icon: "/brand/github.svg" },
    ];
    const platformsList: Array<{
      id: Platform;
      name: string;
      icon: string;
      connected: boolean;
      totalUsdc?: string;
      paymentsCount?: number;
    }> = ALL_SOCIAL_META.map((m) => ({
      ...m,
      connected: linkedPlatformSet.has(m.id),
      totalUsdc: linkedPlatformSet.has(m.id) ? getPlatformTotal(m.id) : undefined,
      paymentsCount: linkedPlatformSet.has(m.id) ? getPlatformPayments(m.id).length : undefined,
    }));

    const activePayments = selectedPlatform ? getPlatformPayments(selectedPlatform) : [];

    return (
      <>
        <div className="surface rounded-[28px] sm:rounded-[32px] border border-border/80 shadow-xs p-4 sm:p-5 flex flex-col justify-between gap-4 flex-1 md:h-[calc(100dvh-120px)] md:max-h-[820px]">
          {/* Top & Middle Section: banner pinned, platform list scrolls inside the fixed-height card
              so expanded content never pushes the bottom actions outside the rounded boundary */}
          <div className="flex flex-col gap-4 flex-1 min-h-0">
            <ClaimSummaryBanner onClaimed={onClaimed} />

            {/* Platform Selection List or Active Platform Payments View (scrolls inside) */}
            <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar">
            {linkedRemote.status === "loading" ? (
              /* First load of linked claims: mirror the platform rows with skeletons so the
                 page never flashes the "no linked accounts" empty state. */
              <div className="flex flex-col gap-2 mt-1" aria-busy="true">
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="w-full px-3.5 py-2.5 rounded-[18px] border border-border/80 bg-card flex items-center justify-between"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Skeleton className="size-6 sm:size-7 rounded-full bg-muted shrink-0" />
                      <Skeleton className="h-4 w-20 rounded-full bg-muted" />
                    </div>
                    <Skeleton className="h-5 w-14 rounded-full bg-muted shrink-0" />
                  </div>
                ))}
              </div>
            ) : linkedRemote.status === "failed" ? (
              <LoadFailed what="your linked accounts" error={linkedRemote.error} onRetry={reloadLinked} />
            ) : selectedPlatform === null ? (
              <div className="flex flex-col gap-2 mt-1">
                {/* 1. Connected Accounts (Always Visible) */}
                {platformsList.filter((item) => item.connected).length === 0 ? (
                  <div className="p-4 text-center rounded-[18px] bg-muted/20 border border-border/60">
                    <p className="text-[13.5px] font-medium text-muted-foreground">
                      No social accounts linked yet. Connect an account below or tap <strong className="text-foreground font-semibold">Instant Claim</strong> to claim any payment directly.
                    </p>
                  </div>
                ) : null}
                {platformsList
                  .filter((item) => item.connected)
                  .map((item) => {
                    const isDisabled = isPlatformTemporarilyDisabled(item.id);
                    const isClickable = item.connected && !isDisabled;

                    return (
                      <Fragment key={item.id}>
                      <div
                        onClick={() => {
                          if (isClickable) {
                            if (networkMode === "mainnet") setExpandedChannels((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
                            else setSelectedPlatform(item.id);
                          }
                        }}
                        className={cn(
                          "w-full px-3.5 py-2.5 rounded-[18px] border transition-all flex items-center justify-between select-none",
                          isDisabled
                            ? "bg-card border-border/80 opacity-45 cursor-not-allowed"
                            : isClickable
                              ? "bg-card hover:bg-muted/40 border-border/80 cursor-pointer active:scale-[0.99] group shadow-2xs"
                              : "bg-card border-border/80 cursor-default"
                        )}
                      >
                        {/* Left: Platform Logo & Name */}
                        <div className="flex items-center gap-2.5 min-w-0">
                          <img
                            src={item.icon}
                            alt={item.name}
                            className="size-6 sm:size-7 rounded-full object-cover shrink-0 select-none"
                          />
                          <span className="text-[13.5px] font-semibold text-foreground tracking-tight truncate">
                            {item.name}
                          </span>
                        </div>

                        {networkMode === "mainnet" ? (
                        /* Right: overlapping asset logos + Claim > */
                        <div className="flex items-center justify-end gap-2 shrink-0">
                          <AssetLogoStack tokens={getPlatformPayments(item.id).map((p) => displayTokenSymbol(p.token))} size={6} />
                          <div className="flex items-center gap-1 pl-1">
                            <span
                              className={cn(
                                "text-[12.5px] font-semibold",
                                isClickable
                                  ? "text-foreground group-hover:underline"
                                  : "text-muted-foreground/60"
                              )}
                            >
                              Claim
                            </span>
                            <ChevronRight
                              className={cn(
                                "size-4 shrink-0 transition-all",
                                isClickable
                                  ? "text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5"
                                  : "opacity-0"
                              )}
                            />
                          </div>
                        </div>
                        ) : (
                        /* Right: Balance with (USDC Logo) + Amount + Claim > */
                        <div className="flex items-center justify-end shrink-0">
                          <div className="flex items-center gap-1.5">
                            {/* USDC Logo */}
                            <img
                              src="/brand/usdc-token.svg"
                              alt="USDC"
                              width={16}
                              height={16}
                              className="rounded-full shrink-0 select-none shadow-xs"
                              style={{ width: 16, height: 16 }}
                            />

                            {/* Amount: fixed right-aligned container so 100 vs 0 align perfectly */}
                            <span
                              className={cn(
                                "w-7 text-right text-[13px] font-bold fazer-num tracking-tight",
                                isClickable ? "text-foreground" : "text-muted-foreground/80"
                              )}
                            >
                              {item.totalUsdc ? parseFloat(item.totalUsdc).toString() : "0"}
                            </span>

                            {/* Claim label + Chevron */}
                            <div className="flex items-center gap-1 pl-1">
                              <span
                                className={cn(
                                  "text-[12.5px] font-semibold",
                                  isClickable
                                    ? "text-foreground group-hover:underline"
                                    : "text-muted-foreground/60"
                                )}
                              >
                                Claim
                              </span>
                              <ChevronRight
                                className={cn(
                                  "size-4 shrink-0 transition-all",
                                  isClickable
                                    ? "text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5"
                                    : "opacity-0"
                                )}
                              />
                            </div>
                          </div>
                        </div>
                        )}
                      </div>

                      {networkMode === "mainnet" && (
                      /* Level 1 expand: individual asset rows for this channel */
                      <AnimatePresence>
                        {expandedChannels[item.id] && (
                          <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: "auto" }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: 0.18, ease: "easeInOut" }}
                            className="overflow-hidden rounded-[18px] border border-border/60 bg-muted/20 px-3 py-2 flex flex-col gap-1"
                          >
                            {getPlatformPayments(item.id).length === 0 ? (
                              <p className="fazer-meta py-1">No payments waiting.</p>
                            ) : (
                              groupClaimsByToken(getPlatformPayments(item.id)).map((group) => {
                                const first = group.items[0];
                                return (
                                  <div key={group.token} className="flex flex-col">
                                    <div
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setChannelDetailId((prev) => (prev === `${item.id}:${group.token}` ? null : `${item.id}:${group.token}`));
                                      }}
                                      className="flex items-center justify-between gap-3 py-1.5 cursor-pointer select-none rounded-xl px-1 hover:bg-muted/50 transition-colors"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <AssetTokenIcon symbol={group.token} size={24} className="size-6 select-none" />
                                        <span className="text-[13px] font-semibold text-foreground fazer-num whitespace-nowrap truncate">
                                          {group.totalAmount} {group.token}
                                        </span>
                                        {group.items.length > 1 && (
                                          <span className="px-1.5 py-0.5 rounded-full bg-muted/80 border border-border/50 text-[10px] font-semibold text-muted-foreground shrink-0">
                                            {group.items.length} senders
                                          </span>
                                        )}
                                        {group.items.some((p) => p.requiresPassword) && <Lock className="size-3 text-muted-foreground shrink-0" />}
                                      </div>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (group.items.length === 1 && first.requiresPassword) {
                                            setSelectedPlatform(item.id);
                                            setActiveClaimPayment(first);
                                          } else {
                                            (async () => {
                                              const groupToastId = `claim-group-${item.id}-${group.token}`;
                                              for (const p of group.items.filter((x) => !x.requiresPassword)) {
                                                await handleClaimSingle(item.id, p, false, { toastId: groupToastId });
                                              }
                                            })();
                                          }
                                        }}
                                        className="px-3 py-1 rounded-full text-[11.5px] font-semibold bg-theme-btn text-white hover:brightness-110 active:scale-95 transition-all cursor-pointer shrink-0"
                                      >
                                        Claim
                                      </button>
                                    </div>
                                    <AnimatePresence>
                                      {channelDetailId === `${item.id}:${group.token}` && (
                                        <motion.div
                                          initial={{ opacity: 0, height: 0 }}
                                          animate={{ opacity: 1, height: "auto" }}
                                          exit={{ opacity: 0, height: 0 }}
                                          transition={{ duration: 0.16, ease: "easeInOut" }}
                                          className="overflow-hidden"
                                        >
                                          {group.items.length === 1 ? (
                                            <p className="px-1 pb-1 pt-0.5 fazer-meta truncate">
                                              From @{first.sender?.handle ?? "sender"} · Sent {formatClaimRelativeTime(first.createdAt)} · Expires {formatClaimExpiry(first.expiresAt ?? "")}
                                            </p>
                                          ) : (
                                                                                        <div className="mt-1.5 space-y-1.5 pl-1 pb-1">
                                              {group.items.map((p) => (
                                                <div
                                                  key={p.id}
                                                  className="flex items-center justify-between gap-2.5 rounded-xl bg-muted/45 dark:bg-white/[0.04] px-3 py-2"
                                                >
                                                  <div className="min-w-0 flex-1">
                                                    <p className="whitespace-nowrap text-[12.5px] font-semibold fazer-num text-foreground leading-tight">
                                                      {p.receive} {group.token}
                                                    </p>
                                                    <p className="mt-0.5 truncate fazer-meta leading-tight">
                                                      From {p.sender?.handle ? `@${p.sender.handle.replace(/^@/, "")}` : "sender"} · {formatClaimRelativeTime(p.createdAt)} · Exp {formatClaimExpiry(p.expiresAt ?? "").replace(/^in /, "")}
                                                    </p>
                                                  </div>
                                                  <button
                                                    type="button"
                                                    disabled={claimingPaymentIds.has(p.id)}
                                                    aria-busy={claimingPaymentIds.has(p.id) || undefined}
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      if (p.requiresPassword) {
                                                        setSelectedPlatform(item.id);
                                                        setActiveClaimPayment(p);
                                                      } else {
                                                        void handleClaimSingle(item.id, p, false);
                                                      }
                                                    }}
                                                    className="shrink-0 h-7 px-3 rounded-full bg-theme-btn text-white text-[11px] font-semibold hover:brightness-110 active:scale-95 transition-all cursor-pointer disabled:opacity-50 inline-flex items-center gap-1"
                                                  >
                                                    {claimingPaymentIds.has(p.id) ? (
                                                      <>
                                                        <RotateCw className="size-3 animate-spin" aria-hidden="true" />
                                                        <span>Claiming</span>
                                                      </>
                                                    ) : (
                                                      "Claim"
                                                    )}
                                                  </button>
                                                </div>
                                              ))}
                                            </div>
                                          )}
                                        </motion.div>
                                      )}
                                    </AnimatePresence>
                                  </div>
                                );
                              })
                            )}
                          </motion.div>
                        )}
                      </AnimatePresence>
                      )}
                      </Fragment>
                    );
                  })}

                {/* 2. Unconnected Accounts & View More / View Less (only when at least 1 social account is connected and others remain unconnected) */}
                {platformsList.some((item) => item.connected) &&
                  platformsList.some((item) => !item.connected) ? (
                  <>
                    <AnimatePresence>
                      {showMorePlatforms && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.2, ease: "easeInOut" }}
                          className="flex flex-col gap-2 overflow-hidden"
                        >
                          {platformsList
                            .filter((item) => !item.connected)
                            .map((item) => (
                              <div
                                key={item.id}
                                className="w-full px-3.5 py-2.5 rounded-[18px] border border-border/40 bg-muted/20 opacity-70 flex items-center justify-between select-none"
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <img
                                    src={item.icon}
                                    alt={item.name}
                                    className="size-6 sm:size-7 rounded-full object-cover shrink-0 select-none grayscale/30"
                                  />
                                  <span className="text-[13.5px] font-semibold text-foreground tracking-tight truncate">
                                    {item.name}
                                  </span>
                                </div>

                                <span className="text-[11px] font-medium text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-full border border-border/40">
                                  Not Connected
                                </span>
                              </div>
                            ))}
                        </motion.div>
                      )}
                    </AnimatePresence>

                    <div className="flex justify-center pt-1">
                      <button
                        type="button"
                        onClick={() => setShowMorePlatforms((prev) => !prev)}
                        className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[12px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-all cursor-pointer"
                      >
                        <span>{showMorePlatforms ? "View less" : "View more"}</span>
                        {showMorePlatforms ? (
                          <ChevronUp className="size-3.5" />
                        ) : (
                          <ChevronDown className="size-3.5" />
                        )}
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            ) : (
              /* Platform Specific Payments View (e.g. X or Telegram) */
              <div className="flex flex-col gap-3 mt-1 animate-in fade-in duration-200">
                {/* Back button & Platform Header */}
                <div className="flex items-center justify-between px-1">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPlatform(null);
                    }}
                    className="flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="size-4" />
                    <span>Back to all platforms</span>
                  </button>
                  <span className="text-[13px] font-semibold text-foreground">
                    {PLATFORM_NAMES[selectedPlatform]} Payments
                  </span>
                </div>

                {/* List of Payments for this platform */}
                {activePayments.length === 0 ? (
                  <div className="p-6 text-center rounded-[20px] bg-muted/20 border border-border/60">
                    <p className="text-[14px] font-medium text-muted-foreground">
                      No payments waiting on {PLATFORM_NAMES[selectedPlatform]}
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {activePayments.map((p) => {
                      const senderHandle = p.sender?.handle ?? "fazer";

                      return (
                        <div
                          key={p.id}
                          onClick={() => setActiveClaimPayment(p)}
                          className="rounded-[20px] bg-card border border-border/80 shadow-xs overflow-hidden transition-all p-3 sm:p-3.5 flex items-center justify-between gap-3 cursor-pointer select-none hover:bg-muted/40 active:scale-[0.99] group"
                        >
                          {/* Left: Avatar (User Fazer PFP) + Handle */}
                          <div className="flex items-center gap-2 min-w-0">
                            {p.sender?.avatarUrl ? (
                              <img
                                src={p.sender.avatarUrl}
                                alt={senderHandle}
                                className="size-8 rounded-full object-cover ring-1 ring-border/80 shadow-xs shrink-0 select-none"
                              />
                            ) : (
                              <div className="size-8 rounded-full bg-primary/10 text-primary dark:bg-primary/20 grid place-items-center font-bold text-[13px] ring-1 ring-border/80 shadow-xs shrink-0">
                                {senderHandle.slice(0, 1).toUpperCase()}
                              </div>
                            )}
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-[13.5px] font-bold text-foreground truncate">
                                @{senderHandle}
                              </span>
                            </div>
                          </div>

                          {/* Right: Lock (if password protected) + (USDC Logo) Amount + Claim Button */}
                          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
                            <div className="flex items-center gap-1.5">
                              {p.requiresPassword && (
                                <Lock className="size-3.5 text-muted-foreground shrink-0" />
                              )}
                              <AssetTokenIcon symbol={p.token} size={16} className="size-4 select-none shadow-xs" />
                              <span className="text-[13px] sm:text-[14px] font-bold fazer-num text-foreground">
                                {showUsdc(p.receive)} {displayTokenSymbol(p.token)}
                              </span>
                            </div>

                            <div className="px-3 py-1 rounded-full text-[12px] font-semibold bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] group-hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:group-hover:bg-[#1a1e27] transition-all">
                              Claim
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            </div>
          </div>

          {/* Bottom Section: Two Options on the Same Line: (Connected Accounts) (Instant Claim) */}
          <div className="grid grid-cols-2 gap-2.5 shrink-0">
            {/* Left Box: Connected Accounts (NO LOGOS, clean chevron >) */}
            <button
              type="button"
              onClick={() => setAccountsOpen(true)}
              className="w-full px-3 sm:px-3.5 py-2.5 rounded-[18px] bg-card hover:bg-muted/40 border border-border/80 active:scale-[0.99] transition-all flex items-center justify-between group cursor-pointer select-none shadow-xs text-left"
            >
              <span className="text-[12.5px] sm:text-[13.5px] font-semibold text-foreground tracking-[-0.01em] truncate">
                Connected Accounts
              </span>
              <ChevronRight className="size-3.5 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
            </button>

            {/* Right Box: Instant Claim > (redirects to /instantclaim) */}
            <button
              type="button"
              onClick={() => router.push("/instantclaim")}
              className="w-full px-3 sm:px-3.5 py-2.5 rounded-[18px] bg-card hover:bg-muted/40 border border-border/80 active:scale-[0.99] transition-all flex items-center justify-between group cursor-pointer select-none shadow-xs text-left"
            >
              <span className="text-[12.5px] sm:text-[13.5px] font-semibold text-foreground tracking-[-0.01em] truncate">
                Instant Claim
              </span>
              <ChevronRight className="size-3.5 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
            </button>
          </div>

        </div>

        {/* Fazer User Profile Drawer (Bottom Sheet) */}
        <UserProfileDrawer
          isOpen={profileUser !== null}
          onClose={() => setProfileUser(null)}
          user={profileUser}
        />

        {/* Individual Payment Claim Slide-Up Bottom Sheet Drawer with Background Blur */}
        <DrawerPortal
          isOpen={activeClaimPayment !== null}
          onClose={() => {
            setActiveClaimPayment(null);
            if (activeClaimPayment) {
              setPasswordErrors((prev) => ({ ...prev, [activeClaimPayment.id]: "" }));
            }
          }}
          zIndex="z-[105]"
        >
          {activeClaimPayment && selectedPlatform && (() => {
            const p = activeClaimPayment;
            const senderHandle = p.sender?.handle ?? "fazer";
            const isClaiming = claimingPaymentIds.has(p.id);
            const isExternal = Boolean(useExternalWallet[p.id]);
            const isPasswordLocked = p.requiresPassword && !unlockedPayments.has(p.id);
            const isDisabled = isClaiming || (isPasswordLocked && !isExternal);

            return (
              <motion.div
                role="dialog"
                aria-modal="true"
                aria-label={`Claim ${showUsdc(p.receive)} ${displayTokenSymbol(p.token)}`}
                initial={{ y: "100%" }}
                animate={{ y: 0 }}
                exit={{ y: "100%" }}
                transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[32px] overflow-hidden flex flex-col max-h-[88dvh] transform-gpu"
              >
                {/* Drag handle */}
                <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

                {/* Header with Title & Close */}
                <div className="flex items-center justify-between px-5 py-3 border-b border-border/50 shrink-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[16px] font-bold text-foreground tracking-tight">
                      Claim Payment
                    </span>
                    <span className="text-[13px] font-medium text-muted-foreground">
                      ({PLATFORM_NAMES[selectedPlatform]})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveClaimPayment(null)}
                    aria-label="Close"
                    className="size-8 rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors cursor-pointer"
                  >
                    <X className="size-4" />
                  </button>
                </div>

                {/* Drawer Body */}
                <div className="flex-1 overflow-y-auto no-scrollbar p-4 sm:p-5 space-y-4">
                  {/* Minimal Amount Summary Hero */}
                  <PaymentSummaryHero
                    senderHandle={senderHandle}
                    avatarUrl={p.sender?.avatarUrl}
                    amount={p.receive}
                    token={p.token}
                    requiresPassword={p.requiresPassword}
                    isPrivate={p.isPrivate}
                    onClickSender={() => void handleOpenProfile(senderHandle, p.sender)}
                  />

                  {/* Password Input (if password protected) */}
                  {p.requiresPassword && (
                    <div className="surface rounded-[22px] border border-border/80 p-4 space-y-2">
                      <div className="flex gap-2">
                        <div className="relative flex-1 min-w-0">
                          <input
                            id={`drawer-pwd-${p.id}`}
                            type="password"
                            aria-label="Enter claim password"
                            placeholder="Enter password (e.g. 12345678)"
                            value={passwords[p.id] || ""}
                            onChange={(e) => {
                              setPasswords((prev) => ({
                                ...prev,
                                [p.id]: e.target.value,
                              }));
                              if (passwordErrors[p.id]) {
                                setPasswordErrors((prev) => ({ ...prev, [p.id]: "" }));
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                handleVerifyPassword(p.id);
                              }
                            }}
                            className={cn(
                              "w-full px-4 py-3.5 rounded-xl bg-card border text-[15px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none transition-colors",
                              // The countdown sits inside the field's right edge once unlocked;
                              // the padding reserves its room so long passwords never overlap it.
                              unlockedPayments.has(p.id) && passwordExpireSeconds[p.id] ? "pr-[4.75rem]" : "",
                              passwordErrors[p.id]
                                ? "border-destructive focus:ring-1 focus:ring-destructive"
                                : "border-border focus:ring-1 focus:ring-primary"
                            )}
                          />
                          {unlockedPayments.has(p.id) && passwordExpireSeconds[p.id] ? (
                            <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center gap-1 text-[11px] font-semibold text-success fazer-num">
                              <LockOpen className="size-3" />
                              {passwordExpireSeconds[p.id]}s
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          disabled={verifyingPasswordId === p.id || !passwords[p.id]}
                          onClick={() => handleVerifyPassword(p.id)}
                          className={cn(
                            "transition-all shrink-0 cursor-pointer",
                            unlockedPayments.has(p.id)
                              ? "self-stretch aspect-square rounded-full bg-success/10 border border-success/20 text-success grid place-items-center cursor-default"
                              : "rounded-xl px-4 text-[12.5px] font-semibold shadow-xs bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] active:scale-[0.98]"
                          )}
                          aria-label={unlockedPayments.has(p.id) ? "Password confirmed" : "Confirm password"}
                        >
                          {verifyingPasswordId === p.id
                            ? "Checking..."
                            : unlockedPayments.has(p.id)
                              ? <Check className="size-5" strokeWidth={2.5} />
                              : "Confirm"}
                        </button>
                      </div>
                      {/* Inline Red Error Message under field */}
                      {passwordErrors[p.id] && (
                        <p className="text-[12px] font-medium text-destructive pl-0.5 animate-in fade-in duration-150">
                          {passwordErrors[p.id]}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Claim to External Wallet Toggle Section */}
                  <div className="surface rounded-[22px] border border-border/80 p-4 flex flex-col gap-2.5">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="font-semibold text-foreground text-[13.5px]">
                          Claim to external wallet
                        </p>
                        <p className="text-[12px] text-muted-foreground">
                          Send directly to any Arc wallet address
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(useExternalWallet[p.id])}
                        onClick={() => {
                          setUseExternalWallet((prev) => ({
                            ...prev,
                            [p.id]: !prev[p.id],
                          }));
                        }}
                        className={cn(
                          "w-10 h-5.5 rounded-full p-0.5 transition-colors cursor-pointer select-none relative shrink-0",
                          useExternalWallet[p.id] ? "bg-[#0066ff]" : "bg-muted-foreground/30"
                        )}
                      >
                        <div
                          className={cn(
                            "size-4.5 rounded-full bg-white shadow-xs transition-transform duration-200",
                            useExternalWallet[p.id] ? "translate-x-4.5" : "translate-x-0"
                          )}
                        />
                      </button>
                    </div>

                    {useExternalWallet[p.id] && (
                      <p className="text-[12px] text-muted-foreground leading-relaxed animate-in fade-in duration-150">
                        External payouts verify your {PLATFORM_NAMES[selectedPlatform]} session and settle directly on {p.network ?? "Arc"}{p.network === "Base" ? "" : " Network"}.
                      </p>
                    )}
                  </div>

                  {/* Collapsible Payment Details Section (Default Expanded) */}
                  {(() => {
                    const isExpanded = expandedPaymentDetails[p.id] !== false;
                    return (
                      <div className="surface rounded-[22px] border border-border/80 p-4">
                        <button
                          type="button"
                          onClick={() => {
                            setExpandedPaymentDetails((prev) => ({
                              ...prev,
                              [p.id]: !isExpanded,
                            }));
                          }}
                          className="flex w-full items-center justify-between text-[13px] font-semibold text-muted-foreground hover:text-foreground transition-colors cursor-pointer select-none"
                        >
                          <span>Payment Details</span>
                          {isExpanded ? (
                            <ChevronUp className="size-4" />
                          ) : (
                            <ChevronDown className="size-4" />
                          )}
                        </button>

                        <AnimatePresence initial={false}>
                          {isExpanded && (
                            <motion.div
                              initial={{ opacity: 0, height: 0 }}
                              animate={{ opacity: 1, height: "auto" }}
                              exit={{ opacity: 0, height: 0 }}
                              transition={{ duration: 0.16, ease: "easeInOut" }}
                              className="pt-3 flex flex-col gap-2.5 text-[12.5px] border-t fazer-hairline mt-2.5"
                            >
                              <div className="flex items-center justify-between text-muted-foreground">
                                <span>Platform:</span>
                                <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                                  <PlatformAvatar platform={selectedPlatform} size={16} />
                                  <span>{PLATFORM_NAMES[selectedPlatform]}</span>
                                </span>
                              </div>

                              <div className="flex items-center justify-between text-muted-foreground">
                                <span>Sender:</span>
                                <SenderProfilePill
                                  senderHandle={senderHandle}
                                  avatarUrl={p.sender?.avatarUrl}
                                  onClick={() => void handleOpenProfile(senderHandle, p.sender)}
                                />
                              </div>

                              <div className="flex items-center justify-between text-muted-foreground">
                                <span>Network:</span>
                                <span className="font-semibold text-foreground">
                                  {p.network ?? "Arc"}
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-muted-foreground">
                                <span>Token:</span>
                                <span className="font-semibold text-foreground">
                                  {p.token ?? "USDC"}
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-muted-foreground">
                                <span>Refund:</span>
                                <span className="font-medium text-foreground">
                                  Funds will refund to @{senderHandle} in{" "}
                                  <strong className="text-foreground font-bold">
                                    {p.refundHours ?? 24} Hrs
                                  </strong>
                                </span>
                              </div>
                              {p.claimCode ? (
                                <div className="flex items-center justify-between text-muted-foreground">
                                  <span>Code:</span>
                                  <span className="fazer-mono font-semibold text-foreground">#{p.claimCode}</span>
                                </div>
                              ) : null}
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    );
                  })()}
                </div>

                {/* Bottom Main Action Button */}
                <WizardFooter hairline className="bg-card">
                  <button
                    type="button"
                    disabled={isDisabled}
                    aria-busy={isClaiming || undefined}
                    onClick={() => handleClaimSingle(selectedPlatform, p, p.requiresPassword)}
                    className={cn(
                      "px-8 h-10 rounded-full text-[13.5px] font-semibold transition-all active:scale-[0.98] select-none flex items-center justify-center gap-1.5 cursor-pointer shadow-none",
                      isDisabled
                        ? "bg-theme-btn text-white/50 cursor-not-allowed opacity-50"
                        : "bg-theme-btn text-white hover:opacity-95 opacity-100"
                    )}
                  >
                    {isClaiming
                      ? <><RotateCw className="size-3.5 animate-spin" aria-hidden="true" /><span>{`Claiming ${showUsdc(p.receive)} ${displayTokenSymbol(p.token)}...`}</span></>
                      : isExternal
                        ? "Continue to External Claim"
                        : isPasswordLocked
                          ? "Enter password to claim"
                          : `Claim ${showUsdc(p.receive)} ${displayTokenSymbol(p.token)}`}
                  </button>
                </WizardFooter>
              </motion.div>
            );
          })()}
        </DrawerPortal>

        {/* Connected Accounts Slide-Up Bottom Sheet Drawer with Background Blur */}
        <DrawerPortal isOpen={accountsOpen} onClose={() => setAccountsOpen(false)} zIndex="z-[100]">
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Connected Accounts"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[32px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
          >
            <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />
            <div className="flex items-center justify-between px-5 py-3 border-b border-border/50 shrink-0">
              <span className="text-[16px] font-bold text-foreground tracking-tight">
                Connected Accounts
              </span>
              <button
                type="button"
                onClick={() => setAccountsOpen(false)}
                aria-label="Close"
                className="size-8 rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 sm:p-5">
              <ConnectedAccountsDrawerContent onClose={() => setAccountsOpen(false)} />
            </div>
          </motion.div>
        </DrawerPortal>
      </>
    );
  }
  return (
    <AccountClaims
      inPanel={inPanel}
      oauthReturn={oauthReturn}
      initialPlatform={initialPlatform}
      startAtEnterId={fazer.status === "signed-in" && signingIn && !oauthReturn.returned}
      onBack={fazer.status === "signed-in" ? () => setSigningIn(false) : undefined}
    />
  );
}

export const CLAIM_PLATFORMS: {
  id: Platform;
  name: string;
  subtitle: string;
  icon: string;
  placeholder: string;
}[] = [
    { id: "x", name: "X", subtitle: "Social Handle", icon: "/brand/x.svg", placeholder: "e.g. testuser or jack" },
    { id: "google", name: "Google", subtitle: "Email ID", icon: "/brand/google.svg", placeholder: "e.g. alex@gmail.com" },
    { id: "github", name: "GitHub", subtitle: "Username", icon: "/brand/github.svg", placeholder: "e.g. octocat" },
    { id: "discord", name: "Discord", subtitle: "User ID", icon: "/brand/discord.svg", placeholder: "e.g. 80351110224678912" },
    { id: "telegram", name: "Telegram", subtitle: "User ID", icon: "/brand/telegram.svg", placeholder: "e.g. 123456789" },
  ];

type ClaimCheckState =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "found";
      data: ClaimCheckResponse;
      /** Pages appended after the first one, newest first. */
      extra: ClaimCheckResponse["payments"];
      hasMore: boolean;
      nextCursor: string | null;
      loadingMore: boolean;
      loadMore: () => void;
    }
  | { status: "missing" }
  | { status: "error" };

function useClaimCheck(platform: Platform, handle: string): ClaimCheckState {
  const [networkMode] = useNetworkMode();
  const clean = cleanUsername(platform, handle);
  const valid = Boolean(clean) && HANDLE_PATTERNS[platform].test(clean);
  const key = `${networkMode}:${platform}:${clean}`;
  const [result, setResult] = useState<{
    key: string;
    state: { status: "found"; data: ClaimCheckResponse } | { status: "missing" } | { status: "error" };
  } | null>(null);
  const [more, setMore] = useState<{
    key: string;
    cursor: string;
    payments: ClaimCheckResponse["payments"];
    hasMore: boolean;
    nextCursor: string | null;
    loading: boolean;
  } | null>(null);

  const loadMore = useCallback(() => {
    const found = result?.state.status === "found" ? result.state.data : null;
    const cursor = more && more.key === key ? more.nextCursor : (found?.nextCursor ?? null);
    if (!found || !cursor || more?.loading) return;
    setMore({
      key,
      cursor,
      payments: more && more.key === key ? more.payments : [],
      hasMore: more && more.key === key ? more.hasMore : found.hasMore === true,
      nextCursor: cursor,
      loading: true,
    });
    void (async () => {
      try {
        const res = await fetch(
          `/api/claim/check?platform=${encodeURIComponent(platform)}&handle=${encodeURIComponent(clean)}&cursor=${encodeURIComponent(cursor)}`,
          { headers: networkModeHeaders(undefined, networkMode) },
        );
        const body: unknown = await res.json().catch(() => null);
        if (res.ok) {
          const parsed = claimCheckResponse.safeParse(body);
          if (parsed.success) {
            setMore((prev) => {
              if (!prev || prev.key !== key || prev.cursor !== cursor) return prev;
              const seen = new Set(prev.payments.map((p) => p.id));
              const appended = parsed.data.payments.filter((p) => !seen.has(p.id));
              return {
                ...prev,
                payments: [...prev.payments, ...appended],
                hasMore: parsed.data.hasMore === true,
                nextCursor: parsed.data.nextCursor ?? null,
                loading: false,
              };
            });
            return;
          }
        }
        setMore((prev) => (prev && prev.key === key ? { ...prev, loading: false } : prev));
      } catch {
        setMore((prev) => (prev && prev.key === key ? { ...prev, loading: false } : prev));
      }
    })();
  }, [result, more, key, platform, clean, networkMode]);

  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(
          `/api/claim/check?platform=${encodeURIComponent(platform)}&handle=${encodeURIComponent(clean)}`,
          { signal: controller.signal, headers: networkModeHeaders(undefined, networkMode) },
        );
        const body: unknown = await res.json().catch(() => null);
        if (res.ok) {
          const parsed = claimCheckResponse.safeParse(body);
          if (parsed.success) {
            setResult({ key, state: { status: "found", data: parsed.data } });
            return;
          }
        }
        if (res.status === 404) {
          setResult({ key, state: { status: "missing" } });
          return;
        }
        setResult({ key, state: { status: "error" } });
      } catch {
        if (!controller.signal.aborted) {
          setResult({ key, state: { status: "error" } });
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [platform, clean, key, valid, networkMode]);

  if (!clean) return { status: "idle" };
  if (!valid) return { status: "missing" };
  const state = result?.key === key ? result.state : null;
  if (state?.status === "found") {
    const current = more && more.key === key ? more : null;
    const appended = current?.payments ?? [];
    return {
      status: "found",
      data: { ...state.data, payments: [...state.data.payments, ...appended] },
      extra: appended,
      hasMore: current ? current.hasMore : state.data.hasMore === true,
      nextCursor: current ? current.nextCursor : (state.data.nextCursor ?? null),
      loadingMore: current?.loading ?? false,
      loadMore,
    };
  }
  return state ?? { status: "loading" };
}

type ClaimStep = "platform-list" | "enter-id" | "claim-steps";

/**
 * Clean Fazer-style Claim Wizard (`GET /api/claim/check` -> 2-step Sign-in Auth + External Address Claim).
 * 1. Platform Selection List (`(Logo) Platform >`)
 * 2. Enter Social ID / Handle & Check Waiting Escrow Balance OR Direct Auth to Check + `[ Claim ]` Button
 * 3. Two-Step Claim Execution:
 *    - Step 1: Sign-in Auth
 *    - Step 2: Claim Destination (defaults to external wallet address `"address"` when claiming without a Fazer account)
 */
export function AccountClaims({
  inPanel,
  oauthReturn,
  returnPath = "/claim",
  initialPlatform = "x",
  startAtEnterId = false,
  onBack,
  onSelectPlatformRoute,
}: {
  inPanel: boolean;
  oauthReturn: ReturnType<typeof useOAuthReturn>;
  returnPath?: string;
  initialPlatform?: Platform;
  startAtEnterId?: boolean;
  onBack?: () => void;
  onSelectPlatformRoute?: (platform: Platform) => void;
}) {
  const session = useApi("/api/claim", claimableResponse);
  const [networkMode] = useNetworkMode();
  const [queued, setQueued] = useState<Record<string, ClaimResponse>>({});
  const [queuedAmounts, setQueuedAmounts] = useState<Record<string, string>>({});
  const [queuedSnapshots, setQueuedSnapshots] = useState<Record<string, ClaimedPaymentSnapshot>>({});
  const [activeQueuedId, setActiveQueuedId] = useState<string | null>(null);

  // Wizard state
  const [step, setStep] = useState<ClaimStep>(() => {
    if (oauthReturn.returned) {
      if (typeof window !== "undefined" && sessionStorage.getItem("fazer_claim_oauth_step") === "claim-steps") {
        return "claim-steps";
      }
      return "enter-id";
    }
    return startAtEnterId ? "enter-id" : "platform-list";
  });
  const [selectedPlatform, setSelectedPlatform] = useState<Platform>(
    () => oauthReturn.platform ?? initialPlatform,
  );
  const [handleInput, setHandleInput] = useState(() => {
    if (typeof window !== "undefined") {
      return sessionStorage.getItem("fazer_claim_handle") ?? "";
    }
    return "";
  });
  const [submittedHandle, setSubmittedHandle] = useState(() => {
    if (typeof window !== "undefined") {
      return sessionStorage.getItem("fazer_claim_handle") ?? "";
    }
    return "";
  });
  const [selectedPaymentId, setSelectedPaymentId] = useState<string | null>(() => {
    if (typeof window !== "undefined") {
      return sessionStorage.getItem("fazer_claim_payment_id");
    }
    return null;
  });
  const [sessionConfirmed, setSessionConfirmed] = useState<boolean>(oauthReturn.returned);
  const [authStepConfirmed, setAuthStepConfirmed] = useState(false);

  // Selected payment for Slide-Up Details Drawer in AccountClaims
  const [activeAccountPayment, setActiveAccountPayment] = useState<ClaimCheckResponse["payments"][number] | null>(null);
  const [profileUser, setProfileUser] = useState<FazerUserProfileData | null>(null);
  const [passwords, setPasswords] = useState<Record<string, string>>({});
  const [passwordErrors, setPasswordErrors] = useState<Record<string, string>>({});
  const [unlockedPayments, setUnlockedPayments] = useState<Set<string>>(new Set());
  const [verifyingPasswordId, setVerifyingPasswordId] = useState<string | null>(null);
  const [passwordExpireSeconds, setPasswordExpireSeconds] = useState<Record<string, number>>({});
  const [privateInfoOpen, setPrivateInfoOpen] = useState(false);

  // 120-second (2 mins) password unlock security countdown timer
  useEffect(() => {
    if (Object.keys(passwordExpireSeconds).length === 0) return;
    const timer = setInterval(() => {
      setPasswordExpireSeconds((prev) => {
        let changed = false;
        const next: Record<string, number> = {};
        for (const [id, sec] of Object.entries(prev)) {
          // If the payment is already queued/claimed, do NOT expire or re-lock it!
          if (id in queued) {
            continue;
          }
          if (sec > 1) {
            next[id] = sec - 1;
            changed = true;
          } else {
            changed = true;
            setUnlockedPayments((unlocked) => {
              const updated = new Set(unlocked);
              updated.delete(id);
              return updated;
            });
            setPasswords((pwds) => ({ ...pwds, [id]: "" }));
            setPasswordErrors((errs) => ({
              ...errs,
              [id]: "Password session expired for security. Please re-enter.",
            }));
          }
        }
        return changed ? next : prev;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [queued, passwordExpireSeconds]);

  const handleSessionExpired = (paymentId?: string) => {
    session.set({ account: null, payments: [] });
    session.reload();
    setSessionConfirmed(false);
    setAuthStepConfirmed(false);
    if (paymentId) {
      setUnlockedPayments((prev) => {
        const next = new Set(prev);
        next.delete(paymentId);
        return next;
      });
      setPasswords((prev) => ({ ...prev, [paymentId]: "" }));
      setPasswordErrors((prev) => ({ ...prev, [paymentId]: "" }));
    } else {
      setUnlockedPayments(new Set());
      setPasswords({});
      setPasswordErrors({});
    }
    toast.error("Your sign-in session expired. Please sign in again.");
  };

  const handleVerifyPassword = async (paymentId: string) => {
    const pwd = passwords[paymentId] || "";
    if (!pwd || pwd.length === 0) {
      setPasswordErrors((prev) => ({ ...prev, [paymentId]: "Please enter the claim password" }));
      return;
    }
    setVerifyingPasswordId(paymentId);
    try {
      const res = await fetch("/api/claim/verify-password", {
        method: "POST",
        headers: networkModeHeaders({ "content-type": "application/json" }, networkMode),
        body: JSON.stringify({
          paymentId,
          password: pwd,
          platform: selectedPlatform,
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        expiresInSeconds?: number;
        error?: { code?: string; message?: string };
      } | null;
      if (res.status === 401 || body?.error?.code === "CLAIM_SESSION_REQUIRED") {
        handleSessionExpired(paymentId);
        return;
      }
      if (!res.ok || !body?.ok) {
        setPasswordErrors((prev) => ({
          ...prev,
          [paymentId]: body?.error?.message ?? "Incorrect claim password. Please try again.",
        }));
        return;
      }
      setUnlockedPayments((prev) => new Set([...prev, paymentId]));
      setPasswordExpireSeconds((prev) => ({ ...prev, [paymentId]: body.expiresInSeconds ?? 120 }));
      setPasswordErrors((prev) => ({ ...prev, [paymentId]: "" }));
    } catch {
      setPasswordErrors((prev) => ({ ...prev, [paymentId]: "Couldn't verify password right now. Try again." }));
    } finally {
      setVerifyingPasswordId(null);
    }
  };

  const handleOpenProfile = (
    senderHandle: string,
    fallback?: { displayName?: string; avatarUrl?: string | null; walletAddress?: string | null },
  ) => openFazerProfile(senderHandle, fallback, setProfileUser);

  // Only call GET /api/claim/check after the user clicks the Check button (or presses Enter)
  const checkState = useClaimCheck(selectedPlatform, submittedHandle);

  // From the side panel, X sign-in happens in another tab: check again until it's done.
  // The poll backs off (2.5s in the first minute, then 15s) and stops entirely after ten
  // minutes: a sign-in the user abandoned must never keep hammering the public claim endpoint
  // for as long as the panel stays open.
  const waiting = inPanel && session.remote.status === "ready" && session.remote.data.account === null;
  const hasSessionAccount = session.remote.status === "ready" && session.remote.data.account !== null;
  const reloadSession = session.reload;
  useEffect(() => {
    if (!waiting) return;
    const startedAt = Date.now();
    let lastFiredAt = 0;
    let stopped = false;
    let timeout = 0;
    const fire = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastFiredAt < 2_000) return;
      lastFiredAt = now;
      reloadSession();
    };
    const tick = () => {
      if (stopped || Date.now() - startedAt > 10 * 60_000) return;
      fire();
      timeout = window.setTimeout(tick, Date.now() - startedAt < 60_000 ? 2_500 : 15_000);
    };
    timeout = window.setTimeout(tick, 2_500);
    window.addEventListener("focus", fire);
    return () => {
      stopped = true;
      window.clearTimeout(timeout);
      window.removeEventListener("focus", fire);
    };
  }, [waiting, reloadSession]);

  // Silently re-check the claim session when returning to this tab so expiry returns cleanly to Step 1.
  useFocusRefetch(hasSessionAccount, reloadSession);

  if (session.remote.status === "loading") return <ClaimSkeleton />;
  if (session.remote.status === "failed") return <LoadFailed what="your claims" error={session.remote.error} onRetry={session.reload} />;

  const { account: sessionAccount, payments: sessionPayments } = session.remote.data;
  const cleanHandle = cleanUsername(selectedPlatform, handleInput);
  const isBareInput = typedById(selectedPlatform) || selectedPlatform === "google";
  const checkedAccount = checkState.status === "found" ? checkState.data.profile : null;
  const checkedPayments = checkState.status === "found" ? checkState.data.payments : [];

  // Determine if the user has already signed in for the selected platform & handle
  const isAuthenticated =
    sessionAccount !== null &&
    sessionAccount.platform === selectedPlatform &&
    (sessionConfirmed ||
      (cleanHandle.length > 0 &&
        sessionAccount.username.toLowerCase() === cleanHandle.toLowerCase())) &&
    (!checkedAccount ||
      sessionAccount.accountId === checkedAccount.userId ||
      sessionAccount.username.toLowerCase() === checkedAccount.handle.toLowerCase());

  const activePlatformInfo = CLAIM_PLATFORMS.find((p) => p.id === selectedPlatform) ?? CLAIM_PLATFORMS[0];
  const activePayments = isAuthenticated ? sessionPayments : checkedPayments;
  const unclaimedPayments = activePayments.filter((p) => !(p.id in queued));
  const displayHandle =
    checkedAccount?.handle ??
    (isAuthenticated && sessionAccount ? sessionAccount.username : cleanHandle);

  const targetPayment =
    activePayments.find((p) => p.id === selectedPaymentId) ?? unclaimedPayments[0] ?? activePayments[0] ?? null;

  // A queued claim pins its own snapshot: when /api/claim refetches and the claimed payment leaves
  // activePayments, the hero, stepper and live receipt keep showing the completed state.
  const pinnedClaim = activeQueuedId ? (queued[activeQueuedId] ?? null) : null;
  const pinnedSnapshot = activeQueuedId ? (queuedSnapshots[activeQueuedId] ?? null) : null;
  const heroPayment = pinnedSnapshot ?? targetPayment;

  const backToLinked = onBack ? (
    <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
      <ArrowLeft aria-hidden="true" />
      Your linked accounts
    </Button>
  ) : null;

  return (
    <div className="space-y-4">
      {step === "platform-list" ? backToLinked : null}
      {oauthReturn.error ? <ErrorNote message={oauthReturn.error} onDismiss={oauthReturn.dismiss} /> : null}

      <AnimatePresence mode="wait" initial={false}>
        {/* ========================================================================= */}
        {/* VIEW 1: CLEAN PLATFORM SELECTION LIST (No Link/Unlink, Clean Chevron >)   */}
        {/* ========================================================================= */}
        {step === "platform-list" && (
          <motion.section
            key="claim-platform-list"
            aria-label="Select platform to claim"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            className="surface overflow-hidden rounded-[24px]"
          >
            <div className="px-5 py-4 sm:px-6 border-b border-border">
              <span className="text-[14px] font-semibold text-foreground tracking-tight">
                Select account to claim
              </span>
            </div>

            <ul className="fazer-divide">
              {CLAIM_PLATFORMS.map((p) => {
                const disabled = isPlatformTemporarilyDisabled(p.id);
                return (
                <li key={p.id}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      if (disabled) return;
                      if (onSelectPlatformRoute) {
                        onSelectPlatformRoute(p.id);
                        return;
                      }
                      setSelectedPlatform(p.id);
                      setHandleInput("");
                      setSubmittedHandle("");
                      setSessionConfirmed(false);
                      setStep("enter-id");
                    }}
                    className={cn(
                      "w-full px-5 py-3.5 sm:px-6 flex items-center justify-between gap-3.5 transition-all select-none group text-left",
                      disabled
                        ? "opacity-45 cursor-not-allowed"
                        : "hover:bg-muted/40 active:scale-[0.995] cursor-pointer",
                    )}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <PlatformAvatar platform={p.id} size={36} />
                      <span className="text-[15px] font-semibold text-foreground tracking-[-0.01em] truncate">
                        {p.name}
                      </span>
                    </div>
                    <ChevronRight className="size-4 text-muted-foreground/70 group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
                  </button>
                </li>
                );
              })}
            </ul>
          </motion.section>
        )}

        {/* ========================================================================= */}
        {/* VIEW 2: ENTER SOCIAL ID & CHECK OR DIRECT AUTH TO CHECK                   */}
        {/* ========================================================================= */}
        {step === "enter-id" && (
          <motion.section
            key="claim-enter-id"
            aria-label={`Check ${activePlatformInfo.name} claimable balance`}
            initial={{ opacity: 0, x: 14 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -14 }}
            transition={{ duration: 0.18 }}
            className="surface overflow-hidden rounded-[26px] p-5 sm:p-6 space-y-5"
          >
            {/* Header Bar */}
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  if (startAtEnterId && onBack) {
                    onBack();
                  } else {
                    setStep("platform-list");
                  }
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-muted/60 hover:bg-muted active:scale-95 text-foreground text-[13px] font-medium transition-all cursor-pointer group shrink-0"
              >
                <ArrowLeft className="size-3.5 stroke-[2.2] group-hover:-translate-x-0.5 transition-transform" />
                <span>Back</span>
              </button>

              <h2 className="text-[15px] font-semibold text-foreground tracking-tight truncate px-2 text-center">
                Claim on {activePlatformInfo.name}
              </h2>

              <div className="w-[64px] shrink-0" />
            </div>

            {/* Profile Preview Card */}
            <div
              className={cn(
                "rounded-[22px] p-4 transition-all duration-300",
                checkState.status === "found" || isAuthenticated
                  ? "bg-card border border-border/80 shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
                  : checkState.status === "missing" || checkState.status === "error"
                    ? "bg-card border border-destructive/25 shadow-2xs"
                    : "bg-slate-50/70 dark:bg-secondary border border-border/70 shadow-2xs",
              )}
            >
              {checkState.status === "found" || isAuthenticated ? (
                <motion.div
                  key={`claim-verified-${selectedPlatform}-${displayHandle}`}
                  initial={{ opacity: 0, y: 2 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.2, ease: "easeOut" }}
                  className="flex items-center gap-3.5"
                >
                  <div className="relative size-11 shrink-0">
                    <div className="size-11 rounded-full flex items-center justify-center overflow-hidden bg-muted/60">
                      <SocialAvatar
                        src={checkedAccount?.avatarUrl}
                        fallbackText={checkedAccount?.name ?? displayHandle}
                        size={44}
                      />
                    </div>
                    <Image
                      src={activePlatformInfo.icon}
                      alt=""
                      width={18}
                      height={18}
                      className="absolute -bottom-0.5 -right-0.5 size-[18px] rounded-full ring-2 ring-card bg-card object-cover"
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[15px] font-semibold tracking-tight text-foreground truncate">
                        {checkedAccount?.name ?? (isBareInput ? displayHandle : `@${displayHandle}`)}
                      </span>
                      {!checkedAccount?.unverifiedProfile ? (
                        <BadgeCheck className="size-4 fill-[#315cff] text-white shrink-0" aria-label="Verified" />
                      ) : null}
                    </div>
                    <div className="text-[12.5px] font-medium text-muted-foreground truncate">
                      {isBareInput ? displayHandle : `@${displayHandle}`} · {activePlatformInfo.name}
                    </div>
                  </div>
                </motion.div>
              ) : checkState.status === "loading" ? (
                <div className="flex items-center gap-3.5 animate-pulse">
                  <div className="size-11 rounded-full bg-muted shrink-0" />
                  <div className="space-y-2 flex-1">
                    <div className="h-3.5 w-28 rounded-full bg-muted" />
                    <div className="h-2.5 w-40 rounded-full bg-muted/70" />
                  </div>
                </div>
              ) : checkState.status === "missing" || checkState.status === "error" ? (
                <div className="flex items-center gap-3.5">
                  <div className="size-11 rounded-full bg-muted/70 flex items-center justify-center text-destructive shrink-0">
                    <AlertCircle className="size-5 text-destructive" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-sans font-bold text-destructive truncate">
                      {checkState.status === "missing" ? "Account not found" : "Lookup unavailable"}
                    </p>
                    <p className="text-[11.5px] font-sans text-destructive font-medium truncate">
                      Check the {PLATFORM_INFO[selectedPlatform].handleWord} and try again
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-3.5">
                  <div className="size-11 rounded-full bg-muted-foreground/15 animate-pulse shrink-0" />
                  <div className="space-y-1.5 flex-1">
                    <div className="h-3.5 w-36 rounded-full bg-muted-foreground/15 animate-pulse" />
                    <div className="h-2.5 w-52 rounded-full bg-muted-foreground/10" />
                  </div>
                </div>
              )}
            </div>

            {/* Option 1: Search Input Box + Curved Glassmorphic Check Button */}
            <div className="space-y-2">
              <label
                htmlFor="claim-handle-input"
                className="block text-[13px] font-semibold text-foreground/80 pl-1"
              >
                Your {activePlatformInfo.name} {PLATFORM_INFO[selectedPlatform].handleWord}
              </label>

              <div className="relative flex items-center">
                {!isBareInput && (
                  <span className="absolute left-4 text-muted-foreground font-semibold text-[15px] select-none pointer-events-none">
                    @
                  </span>
                )}
                <input
                  id="claim-handle-input"
                  type={selectedPlatform === "google" ? "email" : "text"}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={handleInput}
                  onChange={(e) => {
                    setHandleInput(e.target.value);
                    if (submittedHandle) setSubmittedHandle("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && cleanHandle) {
                      e.preventDefault();
                      setSubmittedHandle(cleanHandle);
                      if (typeof window !== "undefined") {
                        sessionStorage.setItem("fazer_claim_handle", cleanHandle);
                      }
                    }
                  }}
                  placeholder={activePlatformInfo.placeholder}
                  autoFocus
                  className={cn(
                    "w-full h-12 rounded-full bg-white dark:bg-card border border-border shadow-2xs hover:border-foreground/20 focus:border-[#4b23ac] focus:ring-2 focus:ring-[#4b23ac]/15 outline-none text-[15px] font-medium text-foreground placeholder:text-muted-foreground/50 transition-all",
                    !isBareInput ? "pl-9 pr-24" : "pl-4 pr-24",
                  )}
                />

                <div className="absolute right-1.5 flex items-center gap-1">
                  {handleInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setHandleInput("");
                        setSubmittedHandle("");
                        if (typeof window !== "undefined") {
                          sessionStorage.removeItem("fazer_claim_handle");
                        }
                      }}
                      aria-label="Clear handle"
                      className="size-7 rounded-full hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                    >
                      <X className="size-3.5 stroke-[2.2]" />
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={!cleanHandle || checkState.status === "loading"}
                    onClick={() => {
                      if (cleanHandle) {
                        setSubmittedHandle(cleanHandle);
                        if (typeof window !== "undefined") {
                          sessionStorage.setItem("fazer_claim_handle", cleanHandle);
                        }
                      }
                    }}
                    className={cn(
                      "h-9 px-4 rounded-full text-[13px] font-semibold transition-all select-none flex items-center justify-center shrink-0 backdrop-blur-md",
                      cleanHandle
                        ? "bg-white/90 text-slate-950 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.08),inset_0_1px_0_rgba(255,255,255,0.9)] hover:bg-white dark:bg-white/[0.08] dark:text-white dark:border-white/20 dark:shadow-[0_2px_12px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.18)] dark:hover:bg-white/[0.14] cursor-pointer active:scale-95"
                        : "bg-white/50 text-slate-400 border border-black/5 dark:bg-white/[0.03] dark:text-white/30 dark:border-white/10 cursor-not-allowed",
                    )}
                  >
                    {checkState.status === "loading" ? (
                      <RotateCw className="size-3.5 animate-spin" />
                    ) : (
                      "Check"
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Option 2: Direct Auth to Claim Directly > (shown before checking or if not yet found/authenticated) */}
            {checkState.status !== "found" && !isAuthenticated && (
              <div className="space-y-3 pt-0.5">
                <div className="flex items-center gap-3 px-2">
                  <div className="h-px flex-1 bg-border/70" />
                  <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground/60">
                    or
                  </span>
                  <div className="h-px flex-1 bg-border/70" />
                </div>

                <div
                  className="flex flex-col items-center space-y-2"
                  onClickCapture={() => {
                    if (typeof window !== "undefined") {
                      sessionStorage.setItem("fazer_claim_oauth_step", "enter-id");
                      if (displayHandle) {
                        sessionStorage.setItem("fazer_claim_handle", displayHandle);
                      } else {
                        sessionStorage.removeItem("fazer_claim_handle");
                      }
                    }
                  }}
                >
                  <SignInWithOAuth
                    platform={selectedPlatform}
                    returnPath={returnPath}
                    label="Auth to Claim Directly"
                    newTab={inPanel}
                    terms={false}
                    compact
                    chevron
                  />
                </div>
              </div>
            )}

            {/* Minimal Waiting Payments List & Expandable Private Notice */}
            {(checkState.status === "found" || isAuthenticated) && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                className="space-y-3.5 pt-1"
              >
                {unclaimedPayments.length > 0 ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[13px] font-semibold text-foreground tracking-tight">
                        Waiting payments ({unclaimedPayments.length})
                      </span>
                      {unclaimedPayments.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedPaymentId(unclaimedPayments[0]?.id ?? null);
                            setAuthStepConfirmed(false);
                            setStep("claim-steps");
                          }}
                          className="text-[12.5px] font-semibold text-foreground hover:underline cursor-pointer select-none"
                        >
                          Claim all →
                        </button>
                      )}
                    </div>

                    <div className="flex flex-col">
                      {unclaimedPayments.map((p, index) => {
                        const senderHandle = p.sender?.handle ?? "fazer";

                        return (
                          <div
                            key={p.id}
                            onClick={() => setActiveAccountPayment(p)}
                            style={{ zIndex: index + 1 }}
                            className={cn(
                              "overflow-hidden px-3.5 py-3 sm:p-4 flex items-center justify-between gap-2 sm:gap-3 cursor-pointer select-none active:scale-[0.99] group",
                              STACKED_CARD_CLASS,
                              index > 0 && STACKED_CARD_OVERLAP,
                            )}
                          >
                            {/* Left: Avatar + @handle */}
                            <div className="flex items-center gap-2.5 min-w-0 overflow-hidden">
                              {p.sender?.avatarUrl ? (
                                <img
                                  src={p.sender.avatarUrl}
                                  alt={senderHandle}
                                  className="size-8.5 sm:size-9 rounded-full object-cover ring-1 ring-border/80 shadow-xs shrink-0 select-none"
                                />
                              ) : (
                                <div className="size-8.5 sm:size-9 rounded-full bg-primary/10 text-primary dark:bg-primary/20 grid place-items-center font-bold text-sm ring-1 ring-border/80 shadow-xs shrink-0">
                                  {senderHandle.slice(0, 1).toUpperCase()}
                                </div>
                              )}
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[14px] font-semibold tracking-tight text-foreground truncate">
                                  @{senderHandle}
                                </span>
                                {p.isPrivate && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-muted text-muted-foreground text-[10.5px] font-semibold border border-border/60 shrink-0">
                                    <EyeOff className="size-2.5" />
                                    <span>Private</span>
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Right: Lock (if password protected) + (USDC Logo) Amount + Chevron > */}
                            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                              <div className="flex items-center gap-1 sm:gap-1.5">
                                {p.requiresPassword && (
                                  <Lock className="size-3.5 text-muted-foreground shrink-0" />
                                )}
                                <AssetTokenIcon symbol={p.token} size={18} className="size-4.5 select-none shadow-xs" />
                                <span className="text-[14px] sm:text-[14.5px] font-semibold fazer-num tabular-nums tracking-tight text-foreground">
                                  {showUsdc(p.receive)}{" "}
                                  <span className="text-[12px] font-medium text-muted-foreground">{displayTokenSymbol(p.token)}</span>
                                </span>
                              </div>

                              <div className="size-7 rounded-full bg-muted/70 group-hover:bg-muted grid place-items-center text-muted-foreground group-hover:text-foreground transition-all">
                                <ChevronRight className="size-3.5 group-hover:translate-x-0.5 transition-transform" />
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Keyset pagination: one explicit tap per 30-payment page, never infinite scroll. */}
                    {!isAuthenticated &&
                      checkState.status === "found" &&
                      checkState.hasMore &&
                      checkState.nextCursor && (
                        <div className="flex justify-center pt-1">
                          <button
                            type="button"
                            disabled={checkState.loadingMore}
                            onClick={checkState.loadMore}
                            className="h-9 min-w-[132px] px-6 rounded-full border border-border/80 bg-white dark:bg-card text-foreground text-[13px] font-semibold tracking-tight shadow-2xs hover:bg-muted/40 active:scale-95 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center select-none"
                          >
                            {checkState.loadingMore ? "Loading..." : "Load 30 more"}
                          </button>
                        </div>
                      )}
                  </div>
                ) : (
                  <p className="py-2 text-center text-[13px] text-muted-foreground">
                    No public payments waiting for {typedById(selectedPlatform) ? displayHandle : `@${displayHandle}`}
                  </p>
                )}

                {/* Minimal expandable private-payments notice when user searched publicly without OAuth */}
                {!isAuthenticated && (
                  <div className="pt-0.5">
                    <button
                      type="button"
                      onClick={() => setPrivateInfoOpen((prev) => !prev)}
                      aria-expanded={privateInfoOpen}
                      className="mx-auto flex items-center justify-center gap-1.5 py-1.5 px-2 text-[12px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer select-none"
                    >
                      <EyeOff className="size-3.5 shrink-0" />
                      <span>Private payments are hidden</span>
                      <ChevronDown
                        className={cn(
                          "size-3.5 shrink-0 transition-transform duration-200",
                          privateInfoOpen && "rotate-180",
                        )}
                        aria-hidden="true"
                      />
                    </button>

                    <AnimatePresence initial={false}>
                      {privateInfoOpen && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.18, ease: "easeOut" }}
                          className="overflow-hidden"
                        >
                          <div className="pt-1 pb-0.5 text-center text-[11.5px] sm:text-[12px] leading-relaxed">
                            {PLATFORM_INFO[selectedPlatform].signIn === "oauth" ? (
                              <a
                                href={claimStartPath(selectedPlatform, returnPath, displayHandle)}
                                {...outside(inPanel)}
                                onClick={() => {
                                  if (typeof window !== "undefined") {
                                    sessionStorage.setItem("fazer_claim_oauth_step", "enter-id");
                                    if (displayHandle) {
                                      sessionStorage.setItem("fazer_claim_handle", displayHandle);
                                    }
                                  }
                                }}
                                className="inline-block whitespace-nowrap font-semibold text-[#315cff] hover:text-[#274bd9] dark:text-[#527dff] underline underline-offset-4 transition-colors"
                              >
                                Sign in with {activePlatformInfo.name} to reveal private funds →
                              </a>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setAuthStepConfirmed(false);
                                  setStep("claim-steps");
                                }}
                                className="inline-block whitespace-nowrap font-semibold text-[#315cff] hover:text-[#274bd9] dark:text-[#527dff] underline underline-offset-4 transition-colors cursor-pointer"
                              >
                                Sign in with {activePlatformInfo.name} to reveal private funds →
                              </button>
                            )}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}
              </motion.div>
            )}
          </motion.section>
        )}

        {/* ========================================================================= */}
        {/* VIEW 3: CLAIM TO ADDRESS (External Wallet | Fazer Wallet)                 */}
        {/* ========================================================================= */}
        {step === "claim-steps" && (
          <motion.section
            key="claim-two-steps"
            aria-label="Complete your claim"
            initial={{ opacity: 0, x: 14 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -14 }}
            transition={{ duration: 0.18 }}
            className="space-y-4"
          >
            {heroPayment && (
              <PaymentSummaryHero
                senderHandle={heroPayment.sender?.handle ?? "fazer"}
                avatarUrl={heroPayment.sender?.avatarUrl}
                amount={heroPayment.receive}
                token={heroPayment.token}
                requiresPassword={heroPayment.requiresPassword}
                isPrivate={heroPayment.isPrivate}
                onOpenDetails={targetPayment ? () => setActiveAccountPayment(targetPayment) : undefined}
                detailsOpen={Boolean(targetPayment && activeAccountPayment?.id === targetPayment.id)}
              />
            )}

            {/* Unified Card: Back Navigation + Stepper + Active Claim Step */}
            <ClaimStepsCard
              onBack={() => setStep("enter-id")}
              stepper={(() => {
                  const isPinnedCompleted = Boolean(pinnedClaim);
                  const needsPwd = isPinnedCompleted
                    ? Boolean(pinnedSnapshot?.requiresPassword ?? targetPayment?.requiresPassword)
                    : Boolean(targetPayment?.requiresPassword);
                  const isClaimCompleted = isPinnedCompleted || Boolean(targetPayment && queued[targetPayment.id]);
                  const isPwdVerified = needsPwd
                    ? (isPinnedCompleted || Boolean(targetPayment && (unlockedPayments.has(targetPayment.id) || queued[targetPayment.id])))
                    : false;

                  return (
                    <ClaimStepper
                      isAuthenticated={isPinnedCompleted ? true : isAuthenticated}
                      isAuthStepConfirmed={isPinnedCompleted ? true : (!isAuthenticated ? false : authStepConfirmed)}
                      requiresPassword={needsPwd}
                      isPasswordVerified={isPwdVerified}
                      isClaimCompleted={isClaimCompleted}
                    />
                  );
                })()}
            >
                {pinnedClaim ? (
                  /* The completed receipt is pinned: no background /api/claim refetch can unmount it. */
                  <Queued
                    claim={pinnedClaim}
                    amount={queuedAmounts[activeQueuedId!] ?? pinnedSnapshot?.receive ?? targetPayment?.receive ?? "0"}
                    settled={false}
                    embedded
                    keepSessionOnDone={unclaimedPayments.length > 0}
                    paymentNetworkMode={pinnedSnapshot?.networkMode ?? targetPayment?.networkMode}
                    paymentFee={pinnedSnapshot?.fee ?? targetPayment?.fee}
                    paymentClaimFeeBps={pinnedSnapshot?.claimFeeBps ?? targetPayment?.claimFeeBps}
                    paymentToken={pinnedSnapshot?.token ?? targetPayment?.token}
                    onDone={
                      unclaimedPayments.length > 0
                        ? () => {
                          setQueuedSnapshots((prev) => {
                            if (!activeQueuedId || !(activeQueuedId in prev)) return prev;
                            const next = { ...prev };
                            delete next[activeQueuedId];
                            return next;
                          });
                          setActiveQueuedId(null);
                          setAuthStepConfirmed(false);
                          setSelectedPaymentId(null);
                          if (typeof window !== "undefined") {
                            sessionStorage.removeItem("fazer_claim_payment_id");
                          }
                          setStep("enter-id");
                        }
                        : undefined
                    }
                  />
                ) : !isAuthenticated ? (
                  <ClaimAuthStep platform={selectedPlatform} title="Sign in to verify ownership">
                    <div
                      className="flex flex-col items-center space-y-3"
                      onClickCapture={() => {
                        if (typeof window !== "undefined") {
                          sessionStorage.setItem("fazer_claim_oauth_step", "claim-steps");
                          if (displayHandle) {
                            sessionStorage.setItem("fazer_claim_handle", displayHandle);
                          }
                        }
                      }}
                    >
                      <SignInWithOAuth
                        platform={selectedPlatform}
                        returnPath={returnPath}
                        handle={displayHandle}
                        label={
                          displayHandle
                            ? `Continue as ${atHandle(selectedPlatform, displayHandle)}`
                            : `Sign in with ${PLATFORM_NAMES[selectedPlatform]}`
                        }
                        newTab={inPanel}
                        terms={false}
                        compact
                        chevron
                      />
                      <Terms newTab={inPanel} />
                    </div>
                  </ClaimAuthStep>
                ) : !authStepConfirmed && !(targetPayment && queued[targetPayment.id]) ? (
                  <ClaimAuthStep
                    platform={selectedPlatform}
                    title={<>Verified as {atHandle(selectedPlatform, sessionAccount?.username ?? displayHandle)}</>}
                    subtitle={<>Ownership verified on {PLATFORM_NAMES[selectedPlatform]}</>}
                  >
                    <div className="flex flex-col items-center">
                      <ClaimNextButton onClick={() => setAuthStepConfirmed(true)} />
                      <button
                        type="button"
                        onClick={() => {
                          void signOutClaimSession().then(() => {
                            reloadSession();
                          });
                          setSessionConfirmed(false);
                          setAuthStepConfirmed(false);
                          setStep("platform-list");
                        }}
                        className="mt-2.5 text-[12.5px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer select-none"
                      >
                        Switch account
                      </button>
                    </div>
                  </ClaimAuthStep>
                ) : targetPayment && targetPayment.requiresPassword && !unlockedPayments.has(targetPayment.id) && !queued[targetPayment.id] ? (
                  /* STEP 2: VERIFY PASSWORD (When payment is password-protected) */
                  <div className="space-y-4">
                    <div className="flex items-center gap-3 pb-3 border-b border-border/60">
                      <PlatformAvatar platform={selectedPlatform} size={36} />
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-semibold text-foreground truncate">
                          Signed in as {atHandle(selectedPlatform, displayHandle)}
                        </p>
                        <p className="fazer-meta">
                          This payment was protected with a claim password by @{targetPayment.sender?.handle ?? "fazer"}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-3">
                      <div className="flex gap-2">
                        <input
                          id={`step-pwd-${targetPayment.id}`}
                          type="password"
                          aria-label="Enter claim password"
                          placeholder="Enter claim password (e.g. 12345678)"
                          value={passwords[targetPayment.id] || ""}
                          onChange={(e) => {
                            setPasswords((prev) => ({
                              ...prev,
                              [targetPayment.id]: e.target.value,
                            }));
                            if (passwordErrors[targetPayment.id]) {
                              setPasswordErrors((prev) => ({ ...prev, [targetPayment.id]: "" }));
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              handleVerifyPassword(targetPayment.id);
                            }
                          }}
                          autoFocus
                          className={cn(
                            "flex-1 px-4 py-3.5 rounded-xl bg-card border text-[15px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none transition-colors",
                            passwordErrors[targetPayment.id]
                              ? "border-destructive focus:ring-1 focus:ring-destructive"
                              : "border-border focus:ring-1 focus:ring-primary"
                          )}
                        />
                        <button
                          type="button"
                          disabled={verifyingPasswordId === targetPayment.id || !passwords[targetPayment.id]}
                          onClick={() => handleVerifyPassword(targetPayment.id)}
                          className="rounded-xl px-5 text-[13px] font-semibold transition-all shrink-0 cursor-pointer bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] active:scale-[0.98] disabled:opacity-50"
                        >
                          {verifyingPasswordId === targetPayment.id ? "Checking..." : "Verify"}
                        </button>
                      </div>

                      {passwordErrors[targetPayment.id] && (
                        <p className="text-[12px] font-medium text-destructive pl-0.5 animate-in fade-in duration-150">
                          {passwordErrors[targetPayment.id]}
                        </p>
                      )}
                    </div>
                  </div>
                ) : (
                  /* STEP 3 (or Step 2 for non-password): ENTER ADDRESS & CLAIM */
                  activeQueuedId && queued[activeQueuedId] ? (
                    /* Pin the active live receipt even if background /api/claim refetches remove
                       the claimed payment from activePayments so the receipt never disappears. */
                    <Queued
                      claim={queued[activeQueuedId]!}
                      amount={queuedAmounts[activeQueuedId] ?? targetPayment?.receive ?? "0"}
                      settled={false}
                      embedded
                      keepSessionOnDone={unclaimedPayments.length > 0}
                      paymentNetworkMode={queuedSnapshots[activeQueuedId]?.networkMode ?? targetPayment?.networkMode}
                      paymentFee={queuedSnapshots[activeQueuedId]?.fee ?? targetPayment?.fee}
                      paymentClaimFeeBps={queuedSnapshots[activeQueuedId]?.claimFeeBps ?? targetPayment?.claimFeeBps}
                      paymentToken={queuedSnapshots[activeQueuedId]?.token ?? targetPayment?.token}
                      onDone={
                        unclaimedPayments.length > 0
                          ? () => {
                            setActiveQueuedId(null);
                            setAuthStepConfirmed(false);
                            setSelectedPaymentId(null);
                            if (typeof window !== "undefined") {
                              sessionStorage.removeItem("fazer_claim_payment_id");
                            }
                            setStep("enter-id");
                          }
                          : undefined
                      }
                    />
                  ) : activePayments.length === 0 ? (
                    <div className="flex flex-col items-center py-6 px-2 text-center">
                      <span aria-hidden="true" className="relative grid size-16 place-items-center">
                        <span className="absolute inset-0 rounded-full border border-dashed border-input" />
                        <span className="dot-sphere size-4" />
                      </span>
                      <p className="mt-4 font-semibold tracking-[-0.01em]">
                        Nothing waiting for {handleLabel(selectedPlatform, displayHandle)}
                      </p>
                      <p className="mt-1 max-w-[36ch] text-sm text-pretty text-muted-foreground">
                        When someone pays your handle on Fazer, it shows up here.
                      </p>
                    </div>
                  ) : targetPayment ? (
                    queued[targetPayment.id] ? (
                      <Queued
                        claim={queued[targetPayment.id]!}
                        amount={targetPayment.receive}
                        settled={false}
                        embedded
                        keepSessionOnDone={unclaimedPayments.length > 0}
                        paymentNetworkMode={queuedSnapshots[targetPayment.id]?.networkMode ?? targetPayment.networkMode}
                        paymentFee={queuedSnapshots[targetPayment.id]?.fee ?? targetPayment.fee}
                        paymentClaimFeeBps={queuedSnapshots[targetPayment.id]?.claimFeeBps ?? targetPayment.claimFeeBps}
                        paymentToken={queuedSnapshots[targetPayment.id]?.token ?? targetPayment.token}
                        onDone={
                          unclaimedPayments.length > 0
                            ? () => {
                              setActiveQueuedId(null);
                              setAuthStepConfirmed(false);
                              setSelectedPaymentId(null);
                              if (typeof window !== "undefined") {
                                sessionStorage.removeItem("fazer_claim_payment_id");
                              }
                              setStep("enter-id");
                            }
                            : undefined
                        }
                      />
                    ) : (
                      <ClaimDestination
                        payment={targetPayment}
                        platform={selectedPlatform}
                        returnPath={returnPath}
                        newTab={inPanel}
                        defaultMode="address"
                        password={passwords[targetPayment.id]}
                        onSessionExpired={() => handleSessionExpired(targetPayment.id)}
                        onQueued={(c) => {
                          setQueued((all) => ({ ...all, [targetPayment.id]: c }));
                          setQueuedAmounts((all) => ({ ...all, [targetPayment.id]: targetPayment.receive }));
                          setQueuedSnapshots((all) => ({
                            ...all,
                            [targetPayment.id]: {
                              id: targetPayment.id,
                              receive: targetPayment.receive,
                              amount: targetPayment.amount,
                              fee: targetPayment.fee,
                              claimFeeBps: targetPayment.claimFeeBps,
                              token: targetPayment.token,
                              requiresPassword: Boolean(targetPayment.requiresPassword),
                              isPrivate: targetPayment.isPrivate,
                              networkMode: targetPayment.networkMode,
                              sender: targetPayment.sender,
                            },
                          }));
                          setPasswordExpireSeconds((prev) => {
                            if (!(targetPayment.id in prev)) return prev;
                            const next = { ...prev };
                            delete next[targetPayment.id];
                            return next;
                          });
                          setActiveQueuedId(targetPayment.id);
                          toast.success("Claim sent. It usually lands in under a minute.");
                        }}
                      />
                    )
                  ) : null
                )}
            </ClaimStepsCard>


          </motion.section>
        )}
      </AnimatePresence>

      {/* Fazer User Profile Drawer (Bottom Sheet) */}
      <UserProfileDrawer
        isOpen={profileUser !== null}
        onClose={() => setProfileUser(null)}
        user={profileUser}
      />

      {/* Individual Payment Details Slide-Up Bottom Sheet Drawer with Background Blur */}
      <DrawerPortal
        isOpen={activeAccountPayment !== null}
        onClose={() => {
          setActiveAccountPayment(null);
          if (activeAccountPayment) {
            setPasswordErrors((prev) => ({ ...prev, [activeAccountPayment.id]: "" }));
          }
        }}
        zIndex="z-[105]"
      >
        {activeAccountPayment && (() => {
          const p = activeAccountPayment;
          const senderHandle = p.sender?.handle ?? "fazer";
          const isPasswordLocked = p.requiresPassword && !unlockedPayments.has(p.id);

          return (
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label={`Payment from @${senderHandle}`}
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[32px] overflow-hidden flex flex-col max-h-[88dvh] transform-gpu"
            >
              {/* Drag handle */}
              <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

              {/* Header with Title & Close */}
              <div className="flex items-center justify-between px-5 py-3 border-b border-border/50 shrink-0">
                <div className="flex items-center gap-2">
                  <span className="text-[16px] font-bold text-foreground tracking-tight">
                    Payment Details
                  </span>
                  <span className="text-[13px] font-medium text-muted-foreground">
                    ({PLATFORM_NAMES[selectedPlatform]})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveAccountPayment(null)}
                  aria-label="Close"
                  className="size-8 rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors cursor-pointer"
                >
                  <X className="size-4" />
                </button>
              </div>

              {/* Drawer Body */}
              <div className="flex-1 overflow-y-auto no-scrollbar p-4 sm:p-5 space-y-4">
                {/* Minimal Amount Summary Hero */}
                <PaymentSummaryHero
                  senderHandle={senderHandle}
                  avatarUrl={p.sender?.avatarUrl}
                  amount={p.receive}
                  token={p.token}
                  requiresPassword={p.requiresPassword}
                  isPrivate={p.isPrivate}
                  onClickSender={() => void handleOpenProfile(senderHandle, p.sender)}
                />

                {/* Detailed Payment Information Card */}
                <div className="surface rounded-[22px] border border-border/80 p-4 space-y-3">
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="text-muted-foreground">Platform</span>
                    <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                      <PlatformAvatar platform={selectedPlatform} size={18} />
                      <span>{PLATFORM_NAMES[selectedPlatform]}</span>
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="text-muted-foreground">Sender</span>
                    <SenderProfilePill
                      senderHandle={senderHandle}
                      avatarUrl={p.sender?.avatarUrl}
                      onClick={() => void handleOpenProfile(senderHandle, p.sender)}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="text-muted-foreground">Tx Hash</span>
                    {p.txHash ? (
                      <a
                        href={txUrl(p.txHash, primaryChainIdForMode(networkMode), networkMode)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-foreground hover:text-primary transition-colors cursor-pointer"
                      >
                        <span>View on explorer</span>
                        <ArrowUpRight className="size-3.5" />
                      </a>
                    ) : (
                      <span className="fazer-mono text-muted-foreground">Pending on-chain</span>
                    )}
                  </div>

                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="text-muted-foreground">Date / time</span>
                    <span className="font-medium text-foreground">
                      {new Date(p.createdAt).toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}{" "}
                      ·{" "}
                      {new Date(p.createdAt).toLocaleTimeString("en-US", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="text-muted-foreground">Status</span>
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11.5px] font-semibold bg-muted text-foreground border border-border/60">
                      Pending
                    </span>
                  </div>

                  <div className="rounded-[16px] bg-muted/40 border border-border/50 px-3.5 py-2.5 flex items-center justify-between text-[12px]">
                    <span className="text-muted-foreground font-medium">Refund policy:</span>
                    <span className="text-foreground font-semibold">
                      Funds will refund to @{senderHandle} in {p.refundHours ?? 24} Hrs
                    </span>
                  </div>

                  {p.claimCode ? (
                    <div className="rounded-[16px] bg-muted/40 border border-border/50 px-3.5 py-2.5 flex items-center justify-between text-[12px]">
                      <span className="text-muted-foreground font-medium">Code:</span>
                      <span className="fazer-mono font-semibold text-foreground">#{p.claimCode}</span>
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Bottom Claim Action Button -> Leads to Next Step */}
              <WizardFooter hairline className="bg-card">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPaymentId(p.id);
                    if (typeof window !== "undefined") {
                      sessionStorage.setItem("fazer_claim_payment_id", p.id);
                    }
                    setActiveAccountPayment(null);
                    if (step !== "claim-steps") {
                      setAuthStepConfirmed(false);
                      setStep("claim-steps");
                    }
                  }}
                  className="px-8 h-10 rounded-full text-[13.5px] font-semibold transition-all active:scale-[0.98] select-none flex items-center justify-center cursor-pointer shadow-none bg-theme-btn text-white hover:opacity-95 opacity-100"
                >
                  Claim {showUsdc(p.receive)} {displayTokenSymbol(p.token)}
                </button>
              </WizardFooter>
            </motion.div>
          );
        })()}
      </DrawerPortal>
    </div>
  );
}

/** The claim's unified card: Back, the stepper, and the active step under a divider. */
export function ClaimStepsCard({
  onBack,
  stepper,
  children,
}: {
  onBack?: () => void;
  stepper: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="surface rounded-[26px] border border-border/80 p-5 sm:p-6 space-y-5 shadow-xs">
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-muted/60 hover:bg-muted active:scale-95 text-foreground text-[13px] font-medium transition-all cursor-pointer group shrink-0"
          >
            <ArrowLeft className="size-3.5 stroke-[2.2] group-hover:-translate-x-0.5 transition-transform" />
            <span>Back</span>
          </button>
        </div>

        {stepper}
      </div>

      <div className="border-t fazer-hairline pt-5">{children}</div>
    </div>
  );
}
