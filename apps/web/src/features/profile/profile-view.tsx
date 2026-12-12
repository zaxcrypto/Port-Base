"use client";

import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { Check, ChevronRight, Copy, Edit3, Lock, LogOut, Settings, Share2, ShieldCheck, Smartphone, Users, Wallet, X } from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { toast } from "@/components/dynamic-island-toast";
import { DrawerPortal } from "@/components/drawer-shell";
import { PlatformAvatar } from "@/components/platform-avatar";
import { DefiPositionList } from "@/components/defi-position-list";
import { ActivityList } from "@/components/activity";
import { useSession } from "@/components/session";
import { DevicesWizard } from "@/features/profile/devices-wizard";
import { EditProfileWizard } from "@/features/profile/edit-profile-wizard";
import { PrivacyWizard } from "@/features/profile/privacy-wizard";
import { SettingsSheet } from "@/features/profile/settings-sheet";
import { ProfileWizardSheet } from "@/features/profile/profile-wizard-sheet";
import { ShareProfileWizard } from "@/features/profile/share-profile-wizard";
import { PLATFORMS, PLATFORM_INFO, type Platform } from "@/lib/platforms";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { useNetworkMode } from "@/lib/network-mode-client";
import { cn } from "@/lib/utils";

export interface FazerUserProfileData {
  handle: string;
  name: string;
  avatarUrl?: string | null;
  bio?: string | null;
  /** Claimed @username (no @ prefix) for the self-profile wizards. */
  username?: string | null;
  displayName?: string | null;
  discoverable?: boolean;
  isPrivate?: boolean;
  walletPublic?: boolean;
  walletAddress: string;
  balanceUsdc: string;
  chain: string;
  isSelf?: boolean;
  socials: Partial<Record<Platform, string>>;
  portfolio?: {
    id: string;
    name: string;
    symbol: string;
    balance: number;
    usd: number;
    badge: string;
  }[];
}

interface NetworkWalletItem {
  id: string;
  name: string;
  shortName: string;
  icon: string;
  type: "evm" | "solana";
}

const SUPPORTED_WALLET_NETWORKS: NetworkWalletItem[] = [
  { id: "arc", name: "Arc Testnet", shortName: "Arc", icon: "/brand/arc-network.svg", type: "evm" },
  { id: "base", name: "Base Sepolia", shortName: "Base", icon: "/brand/base.svg", type: "evm" },
  { id: "arbitrum", name: "Arbitrum Sepolia", shortName: "Arbitrum", icon: "/brand/arbitrum.svg", type: "evm" },
  { id: "polygon", name: "Polygon Amoy", shortName: "Polygon", icon: "/brand/polygon.svg", type: "evm" },
  { id: "optimism", name: "OP Sepolia", shortName: "Optimism", icon: "/brand/optimism.svg", type: "evm" },
  { id: "avalanche", name: "Avalanche Fuji", shortName: "Avalanche", icon: "/brand/avalanche.svg", type: "evm" },
  { id: "unichain", name: "Unichain Sepolia", shortName: "Unichain", icon: "/brand/unichain.svg", type: "evm" },
  { id: "monad", name: "Monad Testnet", shortName: "Monad", icon: "/brand/monad.svg", type: "evm" },
  { id: "solana", name: "Solana Devnet", shortName: "Solana", icon: "/brand/solana.svg", type: "solana" },
];

/** The Base Mainnet rail is one CDP Smart Account on Base: no testnet chains are listed. */
const MAINNET_WALLET_NETWORKS: NetworkWalletItem[] = [
  { id: "base", name: "Base", shortName: "Base", icon: "/brand/base.svg", type: "evm" },
];

const MAINNET_DEFAULT_PORTFOLIO = [
  { id: "base", name: "Base", symbol: "USDC", balance: 0, usd: 0, badge: "/brand/base.svg" },
];

const DEFAULT_PORTFOLIO = [
  { id: "arc", name: "Arc Testnet", symbol: "USDC", balance: 0, usd: 0, badge: "/brand/arc-network.svg" },
  { id: "base", name: "Base Mainnet", symbol: "USDC", balance: 0, usd: 0, badge: "/brand/base.svg" },
  { id: "arbitrum", name: "Arbitrum One", symbol: "USDC", balance: 0, usd: 0, badge: "/brand/arbitrum.svg" },
  { id: "polygon", name: "Polygon PoS", symbol: "USDC", balance: 0, usd: 0, badge: "/brand/polygon.svg" },
];

/** GET /api/users/[username]/wallet, a viewer's read of someone else's public wallet. */
interface OtherWalletData {
  address: string | null;
  solanaAddress: string | null;
  balances: { chain: string; usdcUnits: string }[];
  activity: {
    id: string;
    direction: "sent" | "received";
    amountUnits: string;
    token: "USDC";
    status: string;
    createdAt: string;
    txHash: string | null;
    counterparty: { kind: "fazer"; username: string | null } | { kind: "google"; handle: null } | { kind: string; handle: string };
  }[];
}

type OtherWallet =
  | { status: "loading" | "private" | "not_found" | "error" }
  | { status: "ready"; data: OtherWalletData };

const counterpartyLabel = (c: OtherWalletData["activity"][number]["counterparty"]): string =>
  "username" in c ? (c.username ? `@${c.username}` : "Fazer user") : c.handle ? `@${c.handle}` : "Google account";

const activityDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/**
 * The shared profile body: hero → action grid → private card / tabs list → sign-out, plus all the
 * child sheets and self-profile wizards. `mode="sheet"` sits inside the profile drawer's rounded
 * sheet and scrolls as one continuous page; `mode="page"` is the standalone /profile page
 * (page invariants: only the tab list scrolls and Sign Out floats above the bottom nav).
 */
export function ProfileView({
  user,
  mode,
  active = true,
  onClose,
}: {
  user: FazerUserProfileData;
  mode: "sheet" | "page";
  /** False while a parent sheet is closed, so no fetches run in the background. */
  active?: boolean;
  onClose?: () => void;
}) {
  const { signOut } = useSession();
  const router = useRouter();
  const [networkMode] = useNetworkMode();
  const [walletsDrawerOpen, setWalletsDrawerOpen] = useState(false);
  const [socialsDrawerOpen, setSocialsDrawerOpen] = useState(false);
  const [editWizardOpen, setEditWizardOpen] = useState(false);
  const [shareWizardOpen, setShareWizardOpen] = useState(false);
  const [settingsSheetOpen, setSettingsSheetOpen] = useState(false);
  const [privacyWizardOpen, setPrivacyWizardOpen] = useState(false);
  const [devicesWizardOpen, setDevicesWizardOpen] = useState(false);
  const [savedDisplayName, setSavedDisplayName] = useState<string | null>(null);
  const [savedBio, setSavedBio] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [activeProfileTab, setActiveProfileTab] = useState<"tokens" | "defi" | "activity">("tokens");

  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
      setSignOutConfirmOpen(false);
      onClose?.();
      router.push("/");
    }
  };

  const { remote: liveRemote } = useLiveWallet();
  const liveWallet = liveRemote.status === "ready" ? liveRemote.data.wallet : null;

  // Non-self profiles load the public wallet endpoint ONLY when the caller proved a real Fazer
  // username, a platform handle may collide with someone else's Fazer ID, and showing a stranger's
  // wallet as this person's would be a misattribution (money-safety).
  const otherUsername = !user.isSelf ? user.username?.replace(/^@+/, "") || null : null;
  const [otherWalletResult, setOtherWalletResult] = useState<{ for: string; result: OtherWallet } | null>(null);
  useEffect(() => {
    if (!active || !otherUsername) return;
    let cancelled = false;
    void fetch(`/api/users/${encodeURIComponent(otherUsername)}/wallet`, { cache: "no-store" })
      .then(async (res) => {
        if (cancelled) return;
        let result: OtherWallet;
        if (res.ok) {
          result = { status: "ready", data: (await res.json()) as OtherWalletData };
        } else if (res.status === 404) {
          result = { status: "not_found" };
        } else {
          const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
          result = res.status === 403 && body?.error?.code === "PRIVATE" ? { status: "private" } : { status: "error" };
        }
        setOtherWalletResult({ for: otherUsername, result });
      })
      .catch(() => {
        if (!cancelled) setOtherWalletResult({ for: otherUsername, result: { status: "error" } });
      });
    return () => {
      cancelled = true;
    };
  }, [active, otherUsername]);

  const otherWallet: OtherWallet = !otherUsername
    ? { status: "not_found" } // No proven Fazer ID, show Social Profile only, never a guessed wallet.
    : otherWalletResult?.for === otherUsername
      ? otherWalletResult.result
      : { status: "loading" };
  const isPrivateView = !user.isSelf && otherWallet.status === "private";
  const noWalletView = !user.isSelf && otherWallet.status === "not_found";

  const rawAddress =
    (user.isSelf ? liveWallet?.address : otherWallet.status === "ready" ? (otherWallet.data.address ?? undefined) : undefined) ||
    user.walletAddress ||
    "";
  const truncatedAddress = rawAddress
    ? `${rawAddress.slice(0, 6)}...${rawAddress.slice(-4)}`
    : "Not available";
  const solanaAddress = user.isSelf ? (liveWallet?.solanaAddress ?? "") : otherWallet.status === "ready" ? (otherWallet.data.solanaAddress ?? "") : "";
  const truncatedSolana = solanaAddress
    ? `${solanaAddress.slice(0, 4)}...${solanaAddress.slice(-4)}`
    : "Provisioning...";

  const copyAddress = async (addr: string, id: string) => {
    try {
      await navigator.clipboard.writeText(addr);
      setCopiedId(id);
      toast.success("Wallet address copied to clipboard");
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      toast.error("Failed to copy address");
    }
  };

  const walletNetworks = networkMode === "mainnet" ? MAINNET_WALLET_NETWORKS : SUPPORTED_WALLET_NETWORKS;
  const portfolio = user.isSelf
    ? (user.portfolio ?? (networkMode === "mainnet" ? MAINNET_DEFAULT_PORTFOLIO : DEFAULT_PORTFOLIO))
    : otherWallet.status === "ready"
      ? otherWallet.data.balances.map((b) => {
          const net = walletNetworks.find((n) => n.id === b.chain);
          const balance = Number(b.usdcUnits) / 1_000_000;
          return {
            id: b.chain,
            name: net?.name ?? b.chain,
            symbol: "USDC",
            balance,
            usd: balance,
            badge: net?.icon ?? "",
          };
        })
      : [];
  const totalUsdc = portfolio.reduce((sum, item) => sum + item.balance, 0);

  // Socials list: connected on top, unconnected on bottom
  const allSocials: { platform: Platform; name: string; handle: string | null; icon: string }[] = PLATFORMS.filter(
    (p) => p !== "google",
  ).map((p) => {
    const handle = user.socials[p] ?? null;
    return {
      platform: p,
      name: PLATFORM_INFO[p].name,
      handle,
      icon: `/brand/${p}.svg`,
    };
  });

  const getPlatformProfileUrl = (platform: Platform, handle: string): string => {
    switch (platform) {
      case "x":
        return `https://x.com/${handle}`;
      case "telegram":
        return `https://t.me/${handle}`;
      case "github":
        return `https://github.com/${handle}`;
      case "farcaster":
        return `https://warpcast.com/${handle}`;
      case "discord":
        return `https://discord.com`;
      default:
        return "#";
    }
  };

  const connectedSocials = allSocials.filter((s) => s.handle !== null);
  const unconnectedSocials = allSocials.filter((s) => s.handle === null);
  const sortedSocials = [...connectedSocials, ...unconnectedSocials];

  const page = mode === "page";

  const tabPill = (active: boolean) =>
    cn(
      "rounded-full border font-semibold tracking-tight transition-all cursor-pointer whitespace-nowrap",
      page ? "px-3.5 py-1.5 text-xs" : "px-3 py-1 text-[11px]",
      active
        ? "bg-white/90 text-neutral-900 border-black/[0.06] shadow-[0_1px_6px_rgba(0,0,0,0.08),inset_0_1px_0_rgba(255,255,255,0.95)] dark:bg-card dark:text-white dark:border-white/[0.14] dark:bg-gradient-to-b dark:from-white/[0.09] dark:via-white/[0.05] dark:to-white/[0.02] dark:shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.1),0_2px_6px_rgba(0,0,0,0.25)]"
        : "border-transparent text-muted-foreground hover:text-foreground",
    );

  return (
    <>
      {/* Sheet mode scrolls the whole column (hero → grid → tabs → sign out) so the profile reads
          like one page on mobile; page mode keeps the tab list as the inner scroll region and the
          column full-height so Sign Out can pin to the bottom on xl. */}
      <div className={cn("relative flex-1 min-h-0 flex flex-col", page && "h-full")}>
      <div
        className={cn(
          "flex-1 min-h-0 flex flex-col overscroll-contain",
          page ? "gap-3.5 overflow-y-auto no-scrollbar xl:thin-scrollbar px-4 sm:px-6 xl:px-0 pb-0" : "gap-2.5 overflow-y-auto thin-scrollbar p-3 pb-0",
        )}
      >
        {/* 1. Identity Hero Card */}
        <section className={cn("surface shadow-xs select-none border border-border/80 dark:border-white/[0.07] shrink-0", page ? "rounded-[24px] p-6" : "rounded-[20px] p-3.5")}>
          <div className="flex flex-col items-center text-center">
            {/* Avatar Container: Authentic Fazer styling with image or letter avatar */}
            <div className={page ? "mb-3" : "mb-1.5"}>
              <Image
                src={user.avatarUrl || "/ai-avatars/grok-bot.svg"}
                alt=""
                width={76}
                height={76}
                unoptimized
                referrerPolicy="no-referrer"
                className={cn("rounded-full object-cover ring-2 ring-black/5 dark:ring-white/15", page ? "size-[76px]" : "size-[54px]")}
              />
            </div>

            {/* Fazer ID & Display Name */}
            <h1 className={cn("font-bold tracking-tight text-foreground", page ? "text-xl sm:text-2xl" : "text-[17px]")}>
              @{user.handle.replace(/^@+/, "")}
            </h1>
            <p className={cn("mt-0.5 font-medium text-muted-foreground", page ? "text-[13px]" : "text-[12px]")}>{savedDisplayName ?? user.name}</p>
            {(savedBio ?? user.bio) ? (
              <p className={cn("mt-1.5 font-normal leading-snug text-muted-foreground", page ? "max-w-[280px] text-[13px]" : "max-w-[240px] text-[12px]")}>
                {savedBio ?? user.bio}
              </p>
            ) : null}

            {/* Self profile actions (FDS §19.1): Edit primary + Share secondary + circular Settings */}
            {user.isSelf ? (
              <div className={cn("flex w-full items-center justify-center whitespace-nowrap", page ? "mt-4 gap-2.5" : "mt-2.5 gap-2")}>
                <button
                  type="button"
                  onClick={() => setEditWizardOpen(true)}
                  className={cn("flex-1 max-w-[130px] rounded-full bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-secondary/80 dark:text-white dark:border-white/[0.14] dark:hover:bg-accent dark:bg-gradient-to-b dark:from-white/[0.09] dark:via-white/[0.05] dark:to-white/[0.02] dark:shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.1),0_2px_6px_rgba(0,0,0,0.25)] active:scale-95 font-semibold tracking-tight transition-all cursor-pointer flex items-center justify-center gap-1.5 select-none shadow-none whitespace-nowrap", page ? "h-10 text-[13.5px]" : "h-9 text-[12px]")}
                >
                  <Edit3 className="size-4 shrink-0 text-muted-foreground dark:text-foreground/70" />
                  <span>Edit Profile</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShareWizardOpen(true)}
                  className={cn("flex-1 max-w-[130px] rounded-full bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-secondary/80 dark:text-white dark:border-white/[0.14] dark:hover:bg-accent dark:bg-gradient-to-b dark:from-white/[0.09] dark:via-white/[0.05] dark:to-white/[0.02] dark:shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.1),0_2px_6px_rgba(0,0,0,0.25)] active:scale-95 font-semibold tracking-tight transition-all cursor-pointer flex items-center justify-center gap-1.5 select-none shadow-none whitespace-nowrap", page ? "h-10 text-[13.5px]" : "h-9 text-[12px]")}
                >
                  <Share2 className="size-4 shrink-0 text-muted-foreground dark:text-foreground/70" />
                  <span>Share</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsSheetOpen(true)}
                  aria-label="Settings"
                  title="Settings"
                  className={cn("shrink-0 rounded-full bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-secondary/80 dark:text-white dark:border-white/[0.14] dark:hover:bg-accent dark:bg-gradient-to-b dark:from-white/[0.09] dark:via-white/[0.05] dark:to-white/[0.02] dark:shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.1),0_2px_6px_rgba(0,0,0,0.25)] active:scale-95 transition-all cursor-pointer grid place-items-center select-none shadow-none", page ? "size-10" : "size-9")}
                >
                  <Settings className="size-4 text-muted-foreground dark:text-foreground/70" />
                </button>
              </div>
            ) : null}
          </div>
        </section>

        {/* Private accounts (viewed by someone else): no wallet actions or tabs, just a notice. */}
        {isPrivateView ? (
          <section className={cn("surface shadow-xs select-none border border-border/80 dark:border-white/[0.07] shrink-0", page ? "rounded-[24px] p-6" : "rounded-[20px] p-3.5")}>
            <div className="flex flex-col items-center gap-2 text-center">
              <span className="grid size-10 place-items-center rounded-full bg-muted/60 text-muted-foreground">
                <Lock className="size-4" />
              </span>
              <h2 className="text-[15px] font-semibold tracking-tight text-foreground">Account is private</h2>
              <p className="text-[12.5px] text-muted-foreground leading-snug max-w-[280px]">
                You can still send payments to this account using their Fazer ID.
              </p>
            </div>
          </section>
        ) : null}

        {/* Menu rows: a single iOS inset-grouped card in both sheet and page modes,
            with monochrome icon badges, hairline dividers, and Sign Out as the final
            row (FDS §19). */}
        <section className={cn("surface shadow-xs select-none border border-border/80 dark:border-white/[0.07] shrink-0 rounded-2xl overflow-hidden fazer-divide")}>
          {(() => {
            const menuRow = (
              label: string,
              Icon: typeof Wallet,
              onClick: () => void,
              destructive = false,
            ) => (
              <button
                key={label}
                type="button"
                onClick={onClick}
                className={cn("flex w-full items-center gap-3 text-left transition-colors hover:bg-muted/40 dark:hover:bg-white/[0.05] cursor-pointer", page ? "px-4 py-3" : "px-3.5 py-3")}
              >
                <span className={cn("grid shrink-0 place-items-center rounded-full bg-slate-100 text-slate-900 dark:bg-white/[0.08] dark:text-white", page ? "size-9" : "size-8")}>
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <span className={cn("flex-1 truncate font-semibold tracking-tight", page ? "text-[13.5px]" : "text-[13px]", destructive ? "text-rose-500 dark:text-rose-400" : "text-foreground")}>
                  {label}
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" aria-hidden="true" />
              </button>
            );
            return (
              <>
                {!isPrivateView && !noWalletView
                  ? menuRow("Wallet Address", Wallet, () => setWalletsDrawerOpen(true))
                  : null}
                {menuRow("Social Profiles", Users, () => setSocialsDrawerOpen(true))}
                {user.isSelf ? (
                  <>
                    {menuRow("Privacy & Security", ShieldCheck, () => setPrivacyWizardOpen(true))}
                    {menuRow("Connected Devices", Smartphone, () => setDevicesWizardOpen(true))}
                    {menuRow("Sign Out", LogOut, () => setSignOutConfirmOpen(true), true)}
                  </>
                ) : null}
              </>
            );
          })()}
        </section>

        {/* Failed public-wallet load: a small honest line, never fake data. */}
        {!user.isSelf && otherWallet.status === "error" ? (
          <p className="shrink-0 py-2 text-center text-[12.5px] text-muted-foreground">Couldn&apos;t load wallet</p>
        ) : null}

        {/* 4. Filter Tabs: Tokens : DeFi : Activity, hidden for private profiles and non-Fazer users. */}
        {!isPrivateView && !noWalletView && !(!user.isSelf && otherWallet.status === "error") ? (
          <section className={cn("surface shadow-xs select-none border border-border/80 dark:border-white/[0.07]", page ? "rounded-[24px] p-4 sm:p-5" : "rounded-[20px] p-3")}>
            {/* Tab Navigation Pill Bar (page mode: fixed, only the list below scrolls) */}
            <div className={cn("flex items-center justify-between border-b border-border/50 dark:border-white/[0.07] shrink-0", page ? "pb-3.5" : "pb-2")}>
              <div className={cn("flex items-center rounded-full bg-black/[0.035] backdrop-blur-md border border-black/[0.06] dark:bg-secondary dark:border-white/[0.07]", page ? "gap-1 p-1" : "gap-0.5 p-0.5")}>
                <button
                  type="button"
                  onClick={() => setActiveProfileTab("tokens")}
                  className={tabPill(activeProfileTab === "tokens")}
                >
                  Tokens
                </button>
                {user.isSelf ? (
                  <button
                    type="button"
                    onClick={() => setActiveProfileTab("defi")}
                    className={tabPill(activeProfileTab === "defi")}
                  >
                    DeFi
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setActiveProfileTab("activity")}
                  className={tabPill(activeProfileTab === "activity")}
                >
                  Activity
                </button>
              </div>

            </div>

            {activeProfileTab === "tokens" && (
              <div className={cn("flex items-center justify-between gap-3 border border-border/70 dark:border-white/[0.07] bg-muted/30 dark:bg-secondary shrink-0", page ? "mt-3.5 rounded-[18px] p-3.5" : "mt-2.5 rounded-[16px] p-3")}>
                <div className={cn("flex items-center min-w-0", page ? "gap-3" : "gap-2.5")}>
                  <Image
                    src="/brand/usdc-token.svg"
                    alt="USDC"
                    width={32}
                    height={32}
                    className={cn("shrink-0 rounded-full bg-background p-1 ring-1 ring-border/80 dark:ring-white/15 shadow-xs", page ? "size-8" : "size-7")}
                  />
                  <p className={cn("font-semibold text-foreground truncate", page ? "text-sm" : "text-[13px]")}>Total Available</p>
                </div>
                <div className="text-right shrink-0">
                  <p className={cn("font-bold text-foreground fazer-num whitespace-nowrap", page ? "text-sm" : "text-[13px]")}>
                    {totalUsdc.toFixed(2)} USDC
                  </p>
                  <p className="fazer-meta fazer-num whitespace-nowrap">${totalUsdc.toFixed(2)} USD</p>
                </div>
              </div>
            )}

            {/* One continuous scroll for the whole profile on every viewport (mobile & desktop):
                the list grows naturally and the outer column scroller handles overflow. The bottom
                pad keeps the last row clear of the floating bottom nav on page mode. */}
            <div className={cn(page ? "pb-32 xl:pb-12" : "")}>
              {/* TAB 1: Tokens (Multi-Chain USDC Portfolio) */}
              {activeProfileTab === "tokens" && (
                <div className="mt-2 space-y-2">
                  {!user.isSelf && otherWallet.status === "loading" ? (
                    <>
                      <div className="h-14 w-full rounded-[18px] bg-muted/40 animate-pulse" />
                      <div className="h-14 w-full rounded-[18px] bg-muted/40 animate-pulse" />
                      <div className="h-14 w-full rounded-[18px] bg-muted/40 animate-pulse" />
                    </>
                  ) : portfolio.length === 0 ? (
                    <p className="py-6 text-center text-[12.5px] text-muted-foreground">No balances yet</p>
                  ) : (
                    portfolio.map((chain) => (
                      <div
                        key={chain.id}
                        className={cn("flex items-center justify-between border border-border/70 dark:border-white/[0.07] bg-muted/30 dark:bg-secondary transition-colors hover:bg-muted/50 dark:hover:bg-accent", page ? "rounded-[18px] p-3.5" : "rounded-[16px] p-2.5")}
                      >
                        <div className={cn("flex items-center min-w-0", page ? "gap-3" : "gap-2.5")}>
                          {chain.badge && chain.badge.startsWith("/") ? (
                            <Image
                              src={chain.badge}
                              alt={chain.name}
                              width={32}
                              height={32}
                              className={cn("shrink-0 rounded-full bg-background p-1 ring-1 ring-border/80 dark:ring-white/15 shadow-xs", page ? "size-8" : "size-7")}
                            />
                          ) : (
                            <div className={cn("shrink-0 rounded-full bg-muted flex items-center justify-center font-bold text-xs ring-1 ring-border/80", page ? "size-8" : "size-7")}>
                              {chain.symbol.slice(0, 2)}
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className={cn("font-semibold text-foreground truncate", page ? "text-sm" : "text-[13px]")}>{chain.name}</p>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className={cn("font-bold text-foreground", page ? "text-sm" : "text-[13px]")}>
                            {chain.balance.toFixed(2)} {chain.symbol}
                          </p>
                          <p className="fazer-meta">${chain.usd.toFixed(2)} USD</p>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* TAB 2: DeFi (self only, there's no public source for someone else's positions) */}
              {activeProfileTab === "defi" && user.isSelf && (
                <div className="pt-2">
                  <DefiPositionList inDrawer={true} />
                </div>
              )}

              {/* TAB 3: Activity, the viewer's own for self, the account's public list otherwise. */}
              {activeProfileTab === "activity" && (
                <div className="pt-2">
                  {user.isSelf ? (
                    <ActivityList />
                  ) : otherWallet.status === "loading" ? (
                    <div className="space-y-2">
                      <div className="h-12 w-full rounded-[16px] bg-muted/40 animate-pulse" />
                      <div className="h-12 w-full rounded-[16px] bg-muted/40 animate-pulse" />
                      <div className="h-12 w-full rounded-[16px] bg-muted/40 animate-pulse" />
                    </div>
                  ) : otherWallet.status === "ready" && otherWallet.data.activity.length > 0 ? (
                    <div className="space-y-1.5">
                      {otherWallet.data.activity.map((item) => (
                        <div
                          key={item.id}
                          className={cn("flex items-center justify-between gap-3 border border-border/60 dark:border-white/[0.07] bg-muted/30 dark:bg-secondary", page ? "rounded-[16px] px-3 py-2.5" : "rounded-[14px] px-2.5 py-2")}
                        >
                          <div className="min-w-0">
                            <p className={cn("font-semibold text-foreground truncate", page ? "text-[13px]" : "text-[12.5px]")}>
                              {item.direction === "sent" ? "Sent to" : "Received from"}{" "}
                              {counterpartyLabel(item.counterparty)}
                            </p>
                            <p className="fazer-meta capitalize">
                              {item.status} · {activityDay(item.createdAt)}
                            </p>
                          </div>
                          <p className={cn("font-bold text-foreground fazer-num shrink-0", page ? "text-[13px]" : "text-[12.5px]")}>
                            {item.direction === "sent" ? "-" : "+"}
                            {(Number(item.amountUnits) / 1_000_000).toFixed(2)} {item.token}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="py-6 text-center text-[12.5px] text-muted-foreground">No activity yet</p>
                  )}
                </div>
              )}
            </div>
          </section>
        ) : null}

        {/* Sheet mode trailing spacer: safe-area clearance lives on inner content,
            never on the scroll viewport (FDS §0.6). */}
        {!page ? (
          <div className="shrink-0 pb-[max(4px,env(safe-area-inset-bottom))]" aria-hidden="true" />
        ) : null}

      </div>

      </div>

      {/* 1. Wallet Addresses Slide-Up Bottom Sheet Drawer with Background Blur */}
      <DrawerPortal isOpen={walletsDrawerOpen} onClose={() => setWalletsDrawerOpen(false)} zIndex="z-[115]">
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Multi-Chain Wallet Addresses"
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[32px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
        >
          {/* Drag handle */}
          <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

          {/* Header */}
          <div className="flex items-center justify-between px-5 py-3 border-b border-border/50 shrink-0">
            <span className="text-[16px] font-bold text-foreground tracking-tight">
              Wallet Addresses
            </span>
            <button
              type="button"
              onClick={() => setWalletsDrawerOpen(false)}
              aria-label="Close"
              className="size-8 rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain thin-scrollbar p-4 sm:p-5 space-y-2">
            {walletNetworks.map((net) => {
              const addr = net.type === "solana" ? solanaAddress : rawAddress;
              const trunc = net.type === "solana" ? truncatedSolana : truncatedAddress;
              const isCopied = copiedId === net.id;

              return (
                <div
                  key={net.id}
                  className="flex items-center justify-between gap-3 rounded-[20px] border border-border/70 dark:border-white/10 bg-muted/30 dark:bg-white/[0.04] px-4 py-3 transition-colors hover:bg-muted/60 dark:hover:bg-white/[0.07]"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Image
                      src={net.icon}
                      alt={net.name}
                      width={28}
                      height={28}
                      className="size-7 shrink-0 rounded-full bg-background p-0.5 shadow-xs ring-1 ring-border/80"
                    />
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold text-foreground truncate">
                        {net.name}
                      </p>
                      <p className="truncate fazer-mono fazer-meta" title={addr}>
                        {trunc}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={!addr}
                    onClick={() => addr && copyAddress(addr, net.id)}
                    title={`Copy ${net.shortName} address`}
                    aria-label={`Copy ${net.shortName} address`}
                    className="size-8 shrink-0 rounded-full bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/20 dark:hover:bg-[#1a1e27] active:scale-95 transition-all cursor-pointer flex items-center justify-center select-none shadow-none"
                  >
                    {isCopied ? (
                      <Check className="size-3.5 text-success" />
                    ) : (
                      <Copy className="size-3.5 text-muted-foreground" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </motion.div>
      </DrawerPortal>

      {/* 2. Social Accounts Slide-Up Bottom Sheet Drawer with Background Blur */}
      <DrawerPortal isOpen={socialsDrawerOpen} onClose={() => setSocialsDrawerOpen(false)} zIndex="z-[115]">
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Connected Social Accounts"
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[32px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
        >
          {/* Drag handle */}
          <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 mb-1 shrink-0" />

          {/* Header */}
          <div className="flex items-center justify-between px-5 py-3 border-b border-border/50 shrink-0">
            <span className="text-[16px] font-bold text-foreground tracking-tight">
              Connected Accounts
            </span>
            <button
              type="button"
              onClick={() => setSocialsDrawerOpen(false)}
              aria-label="Close"
              className="size-8 rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground grid place-items-center transition-colors cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain thin-scrollbar p-4 sm:p-5 space-y-2">
            {sortedSocials.map((item) => {
              const isConnected = item.handle !== null;
              const profileUrl = isConnected ? getPlatformProfileUrl(item.platform, item.handle!) : null;

              return isConnected && profileUrl ? (
                <a
                  key={item.platform}
                  href={profileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between rounded-[20px] px-4 py-3 border border-border/70 dark:border-white/10 bg-muted/30 dark:bg-white/[0.04] hover:bg-muted/60 dark:hover:bg-white/[0.07] transition-all group cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <PlatformAvatar platform={item.platform} size={28} className="shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold text-foreground truncate">
                        {item.name}
                      </p>
                      <p className="fazer-mono fazer-meta truncate">
                        @{item.handle}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0 text-muted-foreground group-hover:text-foreground transition-colors pl-2">
                    <ChevronRight className="size-4 group-hover:translate-x-0.5 transition-transform" />
                  </div>
                </a>
              ) : (
                <div
                  key={item.platform}
                  className="flex items-center justify-between rounded-[20px] px-4 py-3 border border-border/40 dark:border-white/5 bg-muted/10 opacity-60"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <PlatformAvatar platform={item.platform} size={28} className="shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold text-foreground truncate">
                        {item.name}
                      </p>
                    </div>
                  </div>

                  <span className="text-[11px] font-medium text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-full shrink-0">
                    Not Connected
                  </span>
                </div>
              );
            })}
          </div>
        </motion.div>
      </DrawerPortal>

      {/* Self-profile wizards (shared features/profile) */}
      {user.isSelf ? (
        <>
          <EditProfileWizard
            isOpen={editWizardOpen}
            onClose={() => setEditWizardOpen(false)}
            username={user.username ?? user.handle.replace(/^@+/, "")}
            displayName={savedDisplayName ?? user.displayName ?? user.name}
            bio={savedBio ?? user.bio ?? null}
            onSaved={(saved) => {
              setSavedDisplayName(saved.displayName || user.name);
              setSavedBio(saved.bio);
            }}
          />
          <ShareProfileWizard
            isOpen={shareWizardOpen}
            onClose={() => setShareWizardOpen(false)}
            username={user.username ?? user.handle.replace(/^@+/, "")}
          />
          <SettingsSheet isOpen={settingsSheetOpen} onClose={() => setSettingsSheetOpen(false)} />
          <ProfileWizardSheet
            isOpen={signOutConfirmOpen}
            onClose={() => !signingOut && setSignOutConfirmOpen(false)}
            title="Sign out?"
          >
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setSignOutConfirmOpen(false)}
                disabled={signingOut}
                className="h-10 rounded-full bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] active:scale-95 text-[13.5px] font-semibold tracking-tight transition-all cursor-pointer select-none shadow-none whitespace-nowrap disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                disabled={signingOut}
                className="h-10 rounded-full bg-destructive hover:bg-destructive-hover text-white text-[13.5px] font-semibold tracking-tight transition-colors active:scale-95 cursor-pointer select-none shadow-none whitespace-nowrap disabled:opacity-60"
              >
                {signingOut ? "Signing out…" : "Confirm"}
              </button>
            </div>
          </ProfileWizardSheet>
          <PrivacyWizard
            isOpen={privacyWizardOpen}
            onClose={() => setPrivacyWizardOpen(false)}
            discoverable={user.discoverable ?? true}
            isPrivate={user.isPrivate ?? false}
            walletPublic={user.walletPublic ?? false}
          />
          <DevicesWizard
            isOpen={devicesWizardOpen}
            onClose={() => setDevicesWizardOpen(false)}
          />
        </>
      ) : null}
    </>
  );
}
