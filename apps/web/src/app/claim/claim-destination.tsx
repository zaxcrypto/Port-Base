"use client";

import { Lock, RotateCw } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { GoogleLogo } from "@/components/google-logo";
import { PlatformLogo } from "@/components/platform";
import { useSession } from "@/components/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { checkDestination } from "@/lib/address";
import { showUsdc } from "@/lib/amount";
import { apiRequest, ApiError } from "@/lib/api/client";
import { claimResponse, type ClaimChain, type ClaimResponse } from "@/lib/api/contract";
import { claimRefusalMessage } from "@/lib/claim-messages";
import type { NetworkMode } from "@/lib/network-mode";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";
import { primaryChainIdForMode } from "@/lib/chain";
import { claimFeeDisplay } from "@/lib/fee-display";
import { FAZER_MAINNET_CLAIM_FEE_BPS } from "@/lib/fees";
import { claimStartPath } from "@/lib/oauth-paths";
import { PLATFORM_INFO, PLATFORM_NAMES, type Platform } from "@/lib/platforms";
import { cn } from "@/lib/utils";

export const CLAIM_CHAIN_OPTIONS: {
  id: ClaimChain;
  name: string;
  subtitle: string;
  icon: string;
  isSolana?: boolean;
}[] = [
    { id: "arc", name: "Arc Network", subtitle: "Instant direct payout · Free", icon: "/brand/arc.svg" },
    { id: "base", name: "Base", subtitle: "CCTP V2 auto-mint", icon: "/brand/base.svg" },
    { id: "arbitrum", name: "Arbitrum", subtitle: "CCTP V2 auto-mint", icon: "/brand/arbitrum.svg" },
    { id: "optimism", name: "Optimism", subtitle: "CCTP V2 auto-mint", icon: "/brand/optimism.svg" },
    { id: "polygon", name: "Polygon", subtitle: "CCTP V2 auto-mint", icon: "/brand/polygon.svg" },
    { id: "avalanche", name: "Avalanche", subtitle: "CCTP V2 auto-mint", icon: "/brand/avalanche.svg" },
    { id: "unichain", name: "Unichain", subtitle: "CCTP V2 auto-mint", icon: "/brand/unichain.svg" },
    { id: "monad", name: "Monad", subtitle: "CCTP V2 auto-mint", icon: "/brand/monad.svg" },
    { id: "solana", name: "Solana", subtitle: "CCTP V2 SPL auto-mint", icon: "/brand/solana.svg", isSolana: true },
  ];

const WALLET_PLACEHOLDERS = [
  "Enter MetaMask address (0x…)",
  "Enter Rabby Wallet address (0x…)",
  "Enter Phantom EVM address (0x…)",
  "Enter Coinbase Wallet address (0x…)",
  "Enter Rainbow Wallet address (0x…)",
  "Enter any EVM wallet address (0x…)",
];

function useFastWalletTypingPlaceholder(active: boolean) {
  const [text, setText] = useState("");
  useEffect(() => {
    if (!active) return;
    let word = 0;
    let chars = 0;
    let deleting = false;
    let timer: ReturnType<typeof setTimeout>;

    const tick = () => {
      const target = WALLET_PLACEHOLDERS[word % WALLET_PLACEHOLDERS.length]!;
      if (!deleting) {
        chars++;
        setText(target.slice(0, chars));
        if (chars === target.length) {
          deleting = true;
          timer = setTimeout(tick, 650);
          return;
        }
      } else {
        chars--;
        setText(target.slice(0, chars));
        if (chars === 0) {
          deleting = false;
          word++;
        }
      }
      timer = setTimeout(tick, deleting ? 18 : 34);
    };

    timer = setTimeout(tick, 180);
    return () => clearTimeout(timer);
  }, [active]);

  return active ? text : "0x…";
}

type Problem = { message: string; action?: { label: string; href: string; platform?: Platform } };

function toProblem(error: unknown, returnPath: string, platform: Platform): Problem {
  const name = PLATFORM_NAMES[platform];
  if (error instanceof ApiError) {
    switch (error.code) {
      case "CLAIM_SESSION_REQUIRED":
        return PLATFORM_INFO[platform].signIn === "oauth"
          ? {
            message: `Your ${name} sign-in has expired. Sign in with ${name} again to claim.`,
            action: { label: `Sign in with ${name}`, href: claimStartPath(platform, returnPath), platform },
          }
          : { message: `Your ${name} sign-in has expired. Reload the page and sign in with ${name} again to claim.` };
      case "UNAUTHORIZED":
        return {
          message: "Sign in with Google to claim into a Fazer wallet.",
          action: { label: "Continue with Google", href: `/sign-in?next=${encodeURIComponent(returnPath)}` },
        };
      case "PASSWORD_INVALID":
      case "PASSWORD_LOCKED":
      case "CLAIM_PASSWORD_REQUIRED":
        return { message: error.message };
      case "BAD_REQUEST":
        return { message: "That address can't receive this claim. Check it and try again." };
    }
  }
  return { message: claimRefusalMessage(error, platform) };
}

/**
 * Where a claimed payment goes: the recipient's Fazer wallet, or any external wallet address on Arc,
 * Base, Arbitrum, Optimism, Polygon, Avalanche, Ethereum, or Solana (settled directly on Arc or bridged
 * automatically via Circle CCTP V2).
 */
export function ClaimDestination({
  payment,
  platform = "x",
  returnPath,
  newTab = false,
  defaultMode,
  password,
  onQueued,
  onSessionExpired,
}: {
  payment: { id: string; receive: string; requiresPassword?: boolean; networkMode?: NetworkMode; fee?: string; claimFeeBps?: number; token?: string };
  platform?: Platform;
  returnPath: string;
  newTab?: boolean;
  defaultMode?: "wallet" | "address";
  password?: string;
  onQueued: (claim: ClaimResponse) => void;
  onSessionExpired?: () => void;
}) {
  const outside = newTab ? { target: "_blank", rel: "noopener" } : {};
  const { session } = useSession();
  const [mode, setMode] = useState<"wallet" | "address">(() => {
    if (defaultMode) return defaultMode;
    return session.status === "signed-in" ? "wallet" : "address";
  });
  const [first, setFirst] = useState("");
  const [inlinePassword, setInlinePassword] = useState("");
  const [focusedFirst, setFocusedFirst] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  // Synchronous double-submit guard: state alone lets a fast second tap queue another POST.
  const busyRef = useRef(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  const typingPlaceholder = useFastWalletTypingPlaceholder(!focusedFirst && first === "");
  const addressCheck = checkDestination(first);

  const effectivePassword = password || inlinePassword.trim() || undefined;
  const needsInlinePassword = Boolean(payment.requiresPassword && !password);
  const passwordMissing = needsInlinePassword && !effectivePassword;
  const amount = `${showUsdc(payment.receive)} ${(payment.token ?? "USDC").toUpperCase()}`;
  // A claim settles on the payment's own rail: Base on mainnet, Arc on testnet.
  const [viewerMode] = useNetworkMode();
  const paymentMode: NetworkMode = payment.networkMode ?? viewerMode;
  const homeChain = primaryChainIdForMode(paymentMode);
  const homeChainLabel = paymentMode === "mainnet" ? { name: "Base", icon: "/brand/base.svg" } : { name: "Arc Network", icon: "/brand/arc.svg" };

  async function claim(destination?: string) {
    if (passwordMissing) {
      setProblem({ message: "Enter the claim password set by the sender." });
      return;
    }
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setProblem(null);
    // One toast per claim, updated in place when the call resolves.
    const toastId = `claim-${payment.id}`;
    toast.loading(`Claiming ${amount}...`, { id: toastId });
    try {
      const body = {
        paymentId: payment.id,
        ...(destination ? { chain: homeChain, destination } : {}),
        ...(effectivePassword ? { password: effectivePassword } : {}),
      };
      onQueued(
        await apiRequest("/api/claim", claimResponse, {
          method: "POST",
          headers: payment.networkMode ? networkModeHeaders(undefined, payment.networkMode) : undefined,
          body: JSON.stringify(body),
        }),
      );
      toast.success("Claim sent. It usually lands in under a minute.", { id: toastId });
    } catch (error) {
      if (error instanceof ApiError && error.code === "CLAIM_SESSION_REQUIRED" && onSessionExpired) {
        toast.dismiss(toastId);
        onSessionExpired();
        return;
      }
      const next = toProblem(error, returnPath, platform);
      toast.error(next.message, { id: toastId });
      setProblem(next);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const tab = (value: typeof mode, label: string) => (
    <button
      type="button"
      aria-pressed={mode === value}
      onClick={() => {
        setMode(value);
        setProblem(null);
      }}
      className={cn(
        "h-9 flex-1 rounded-full text-[13.5px] font-semibold transition-all outline-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        mode === value
          ? "bg-white dark:bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.06),0_0_0_1px_var(--border)]"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-4">
      {/* Inline Claim Password Box (when accessed directly via /claim/<token> without prior password step) */}
      {needsInlinePassword ? (
        <div className="space-y-1.5">
          <Label htmlFor="claim-inline-password" className="flex items-center gap-1.5 text-[12.5px] font-semibold">
            <Lock className="size-3.5 text-muted-foreground" />
            <span>Claim password</span>
          </Label>
          <Input
            id="claim-inline-password"
            type="password"
            value={inlinePassword}
            onChange={(e) => {
              setInlinePassword(e.target.value);
              if (problem) setProblem(null);
            }}
            placeholder="Enter password set by sender"
            autoComplete="off"
            className="h-11 rounded-xl text-[14px]"
          />
        </div>
      ) : null}

      {paymentMode === "mainnet" && (
        <div className="rounded-2xl border border-border/60 bg-muted/30 dark:bg-muted/20 px-3.5 py-2.5 space-y-1">
          <div className="flex items-center justify-between gap-2 text-[12.5px]">
            <span className="text-muted-foreground">Fazer Fee</span>
            <span className="font-semibold text-foreground fazer-num text-right">
              {claimFeeDisplay(
                { feeUsdc: payment.fee ?? "0.00", feeBps: payment.claimFeeBps ?? Number(FAZER_MAINNET_CLAIM_FEE_BPS), networkMode: "mainnet" },
                payment.token ?? "USDC",
              ).text}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-[12.5px]">
            <span className="text-muted-foreground">Network Fee</span>
            <span className="font-semibold text-foreground text-right">Base network gas</span>
          </div>
          <div className="flex items-center justify-between gap-2 text-[12.5px]">
            <span className="text-muted-foreground">You Receive</span>
            <span className="font-semibold text-foreground fazer-num text-right">
              {showUsdc(payment.receive)} {payment.token ?? "USDC"}
            </span>
          </div>
        </div>
      )}

      <div role="group" aria-label="Where to claim it" className="flex gap-1 rounded-full bg-slate-100 dark:bg-muted p-1 border border-border/60">
        {tab("address", "External Wallet")}
        {tab("wallet", "Fazer Wallet")}
      </div>

      {mode === "wallet" ? (
        session.status === "signed-in" ? (
          <div className="space-y-3 flex flex-col items-center text-center pt-1">
            <p className="text-[13px] text-pretty text-muted-foreground">
              Into Fazer wallet for <span className="font-medium text-foreground">{session.user.email}</span>
            </p>
            <div className="flex items-center justify-center pt-1">
              <Button
                size="lg"
                className="h-10 px-6 min-w-[175px] rounded-full bg-theme-btn text-white hover:opacity-95 shadow-sm text-[13.5px] font-semibold transition-all active:scale-[0.98] cursor-pointer"
                onClick={() => void claim()}
                disabled={busy || passwordMissing}
                aria-busy={busy || undefined}
              >
                {busy ? <><RotateCw className="size-3.5 animate-spin" aria-hidden="true" /><span>{`Claiming ${amount}...`}</span></> : `Claim ${amount}`}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 flex flex-col items-center text-center pt-1">
            <p className="text-[13px] text-pretty text-muted-foreground">
              Sign in with Google to claim into a Fazer wallet.
            </p>
            <div className="flex items-center justify-center pt-1">
              <Button asChild size="lg" variant="secondary" className="h-10 px-6 rounded-full text-[13.5px]">
                <Link href={`/sign-in?next=${encodeURIComponent(returnPath)}`} {...outside}>
                  <GoogleLogo />
                  Continue with Google
                </Link>
              </Button>
            </div>
          </div>
        )
      ) : (
        <form
          noValidate
          className="space-y-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            setTried(true);
            if (addressCheck.ok) void claim(addressCheck.address);
          }}
        >
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 px-1">
              <Label htmlFor="destination" className="text-[12.5px] font-medium text-muted-foreground">
                Wallet address
              </Label>
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
                <Image
                  src={homeChainLabel.icon}
                  alt={homeChainLabel.name}
                  width={15}
                  height={15}
                  unoptimized
                  className="size-3.5 rounded-full shrink-0 object-contain"
                />
                <span>{homeChainLabel.name}</span>
              </span>
            </div>
            <Input
              id="destination"
              value={first}
              onFocus={() => setFocusedFirst(true)}
              onBlur={() => setFocusedFirst(false)}
              onChange={(e) => {
                setFirst(e.target.value);
                if (problem) setProblem(null);
              }}
              placeholder={typingPlaceholder}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={tried && !addressCheck.ok ? true : undefined}
              aria-describedby={tried && !addressCheck.ok ? "destination-check" : undefined}
              className="h-11 rounded-2xl px-3.5 fazer-mono text-[13px] sm:text-[13.5px] placeholder:font-sans placeholder:text-muted-foreground/50"
            />
            {tried && !addressCheck.ok ? (
              <p id="destination-check" role="alert" className="text-[12px] font-medium text-destructive pl-1">
                {addressCheck.error}
              </p>
            ) : null}
          </div>

          <div className="flex items-center justify-center pt-1">
            <Button
              type="submit"
              size="lg"
              className="h-10 px-7 min-w-[180px] rounded-full bg-theme-btn text-white hover:opacity-95 shadow-sm text-[13.5px] font-semibold transition-all active:scale-[0.98] cursor-pointer"
              disabled={busy || passwordMissing}
              aria-busy={busy || undefined}
            >
              {busy ? <><RotateCw className="size-3.5 animate-spin" aria-hidden="true" /><span>{`Claiming ${amount}...`}</span></> : `Claim ${amount}`}
            </Button>
          </div>
        </form>
      )}

      {problem ? (
        <div role="alert" className="text-sm text-destructive">
          <p className="text-pretty">{problem.message}</p>
          {problem.action ? (
            <Button asChild variant="secondary" size="sm" className="mt-3">
              <a href={problem.action.href} {...outside}>
                {problem.action.platform ? <PlatformLogo platform={problem.action.platform} className="size-3.5" /> : null}
                {problem.action.label}
              </a>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
