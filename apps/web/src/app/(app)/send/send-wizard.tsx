"use client";

import { isConfirming } from "@/lib/submission";
import { createContext, useState, useMemo, useEffect, useRef, Suspense, useCallback, useContext } from "react";
import { useSearchParams } from "next/navigation";
import Image from "next/image";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  BadgeCheck,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  MessageCircleReply,
  RotateCw,
  X,
} from "lucide-react";
import { toast } from "@/components/dynamic-island-toast";
import { FloatingApprovalSheet } from "@/components/floating-approval-sheet";
import { QrScanIcon, QrScannerOverlay } from "@/components/qr-scanner-overlay";
import { NumericKeypad } from "@/components/numeric-keypad";
import { ReceiveDrawer } from "@/components/receive-drawer";
import { DrawerPortal } from "@/components/drawer-shell";
import { SocialAvatar } from "@/components/social-avatar";
import { VerifyIntentView } from "@/app/verify/[intentId]/verify-intent-view";
import {
  extensionBridgePreferProxy,
  extensionFetch,
  invalidateExtensionBalance,
  isExtensionBridgeReady,
  useExtensionBootstrapState,
} from "@/lib/extension-bridge";
import { useExtensionReady } from "@/lib/use-extension-ready";
import { FazerBootScreen } from "@/components/fazer-boot";
import { useQuickSettings } from "@/components/quick-settings-drawer";
import { useSession } from "@/components/session";
import { OutboundCooldownBanner, useOutboundCooldown } from "@/components/outbound-cooldown-banner";
import { fetchWithMfaStepUp, MFA_STEP_UP_HEADER, requestMfaStepUp, subscribeMfaStepUpView } from "@/lib/mfa-step-up-bus";
import type { ParsedPaymentQr } from "@/lib/qr-parser";
import { SpendLimitAlert } from "@/components/spend-limit-alert";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api/client";
import { useInPlainView } from "@/lib/use-in-plain-view";
import { normalizeAmount } from "@/lib/amount";
import { parseUsdc, primaryChainIdForMode } from "@/lib/chain";
import { isReplyClaimAmountEligible } from "@/lib/reply-claim-policy";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { type Approval, ApprovalStopped, asksForApproval, useApproval } from "@/lib/use-approval";
import { getCachedPlatformPasskeySupport, resolveStepUpMethodsForScope, useTwoFactorStatus } from "@/lib/use-two-factor-status";
import type { StepUpRequest } from "@/lib/api/contract";
import type { VerifyResultMessage } from "@/lib/verification-intent-state";
import { useSpendSettings } from "@/lib/use-spend-settings";
import { formatUnits, isAddress } from "viem";
import { FazerReceiptActions, FazerReceiptBrand, FazerReceiptCard } from "@/components/fazer-receipt";
import {
  receiptFooterMotion,
  shouldShowReceiptPlatformRow,
} from "@/lib/receipt-reveal";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { txUrl } from "@/lib/explorer";
import {
  APP_LOCK_EVENT,
  APP_LOCK_EXTERNAL_EVENT,
  APP_LOCK_STORAGE_KEY,
  isSharedAppLockBlocked,
  parseSharedAppLockState,
  readSharedAppLockState,
} from "@/lib/app-lock-state";
import {
  classifyPaymentPollResponse,
  isPaymentPollBudgetExhausted,
  nextPaymentPollDelayMs,
  notifyAppLockRequired,
  PAYMENT_POLL_INITIAL_DELAY_MS,
} from "@/lib/payment-poll";
import { cctpChainsForMode, type CctpChainId } from "@/lib/cctp-chains";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";
import type { NetworkMode } from "@/lib/network-mode";
import { useLiveWallet } from "@/lib/use-live-wallet";
import {
  assetBalanceUnits,
  ETH_SEND_GAS_BUFFER,
  heldAssetOptions,
  overlayBalanceSlotState,
  sendAssetDecimals,
} from "@/lib/send-asset-options";
import { assetVisibilityKeyForAsset, useAssetVisibility } from "@/lib/asset-visibility";
import { useTokenizedStockCatalog } from "@/lib/use-tokenized-stock-catalog";
import { useTokenizedStocks } from "@/lib/use-tokenized-stocks";
import { formatStockAmount, TOKENIZED_STOCKS_CHANGED_EVENT } from "@/lib/tokenized-stocks";
import { bareTickerOf } from "@/lib/tokenized-stock-catalog";
import { registryEntryBySymbol } from "@/lib/tokenized-stock-registry";
import { getInlineTokenIcon } from "@/lib/token-icons";
import { useGasPreflight } from "@/lib/use-gas-preflight";
import { notifyAssetActivityChanged } from "@/lib/asset-activity-refresh";
import { dispatchNotificationsChanged } from "@/lib/use-notifications";
import { useXProfile } from "@/components/recipient";
import { parseFazerParam } from "@/features/profile/pay-link";
import { useEvmAddressValidate } from "@/lib/use-evm-validate";
import {
  atHandle,
  cleanUsername,
  HANDLE_PATTERNS,
  isNumericAccountId,
  isPlatformTemporarilyDisabled,
  linkRecipient,
  notFoundText,
  PLATFORM_INFO,
  PLATFORM_NAMES,
  typedById,
  type Platform,
} from "@/lib/platforms";
import { GoogleLogo } from "@/components/google-logo";
import { cn } from "@/lib/utils";
import { ChatContactProfileDrawer } from "@/features/chat/chat-contact-profile-drawer";
import type { SendQuoteResult } from "@/lib/send-quote";
import { fazerFeeDisplay, networkFeeIsFree } from "@/lib/fee-display";
import { DEFAULT_REFUND_DAYS } from "@/lib/refund-days";
import type { useSend } from "./use-send";
import {
  FazerUserModeLogo,
  RecipientAtPrefix,
  RecipientHandleField,
  SendAmountDisplay,
  SendBackButton,
  SendCloseButton,
  SendFooterBar,
  SendHeaderBar,
  SendHeaderSpacer,
  SendModeGrid,
  SendModeLogos,
  SendModeOption,
  SendRecipientPill,
  SendReviewAmount,
  SendReviewCard,
  SendReviewFeeRow,
  SendReviewFree,
  SendReviewRow,
  SendReviewTotalRow,
  SendStepTitle,
  SendTokenPill,
  SendWizardButton,
  SendWizardFrame,
  SocialPlatformOption,
  SocialRecipientCard,
  SocialRecipientFound,
  SocialRecipientSkeleton,
  sendBodyClass,
  CRYPTO_TOP_LOGOS,
  CRYPTO_WALLET_TILE_LOGOS,
  SOCIAL_PLATFORMS,
  SOCIAL_TILE_LOGOS,
  type SocialPlatformId,
} from "./send-wizard-parts";

export { CRYPTO_TOP_LOGOS, SOCIAL_PLATFORMS, type SocialPlatformId };

export type SendMode = "fazer" | "social" | "crypto";
export type EvmChainId =
  | "arc"
  | "base"
  | "arbitrum"
  | "optimism"
  | "polygon"
  | "avalanche"
  | "unichain"
  | "monad";

export type SendWizardStep =
  | "mode"
  | "fazer-user"
  | "fazer-chain"
  | "social-select"
  | "social-handle"
  | "social-asset"
  | "crypto-chain"
  | "crypto-address"
  | "amount"
  | "protection"
  | "review"
  | "status";


export const EVM_CHAINS: {
  id: EvmChainId;
  name: string;
  subname: string;
  icon: string;
}[] = [
    { id: "arc", name: "Arc Network", subname: "Native USDC", icon: "/brand/arc-network.svg" },
    { id: "base", name: "Base", subname: "Coinbase L2", icon: "/brand/base.svg" },
    { id: "arbitrum", name: "Arbitrum", subname: "Arbitrum One", icon: "/brand/arbitrum.svg" },
    { id: "optimism", name: "Optimism", subname: "OP Mainnet", icon: "/brand/optimism.svg" },
    { id: "polygon", name: "Polygon", subname: "Polygon PoS", icon: "/brand/polygon.svg" },
    { id: "avalanche", name: "Avalanche", subname: "Avalanche C-Chain", icon: "/brand/avalanche.svg" },
    { id: "unichain", name: "Unichain", subname: "Uniswap L2", icon: "/brand/unichain.svg" },
    { id: "monad", name: "Monad", subname: "Monad L1", icon: "/brand/monad.svg" },
  ];

export const TOKENS = [
  { symbol: "USDC", name: "USD Coin", icon: "/brand/usdc-token.svg" },
  { symbol: "EURC", name: "Euro Coin", icon: "/brand/eurc-token.svg" },
] as const;

const FAZER_PET_AVATARS = [
  "/ai-avatars/nova-ai.svg",
  "/ai-avatars/pixel-bot.svg",
  "/ai-avatars/cyber-agent.svg",
  "/ai-avatars/astro-bot.svg",
  "/ai-avatars/echo-bot.svg",
  "/ai-avatars/aurora-ai.svg",
  "/ai-avatars/nexus-ai.svg",
  "/ai-avatars/solis-ai.svg",
  "/ai-avatars/glitch-bot.svg",
  "/ai-avatars/zeno-bot.svg",
  "/ai-avatars/grok-bot.svg",
  "/ai-avatars/sparky-bot.svg",
] as const;

function addressPetAvatar(address: string): string {
  let hash = 0;
  for (let i = 0; i < address.length; i++) {
    hash = (hash * 31 + address.charCodeAt(i)) >>> 0;
  }
  return FAZER_PET_AVATARS[hash % FAZER_PET_AVATARS.length];
}

/**
 * Optional TMA-only callback the send prefill watcher invokes after it has applied a deep link.
 * Normal web and extension sends render without a provider, so this never affects their URLs.
 */
export const TmaSendPrefillConsumptionContext = createContext<((queryKey: string) => void) | null>(null);

export function SendWizard({
  flow,
  inDrawer,
  onDone,
  initialQrScan,
  initialRecipient,
  initialAsset = null,
  initialChain = null,
  focusedPay = false,
  reportReady = false,
}: {
  flow: ReturnType<typeof useSend>;
  inDrawer?: boolean;
  onDone?: () => void;
  initialQrScan?: ParsedPaymentQr | null;
  initialRecipient?: { platform: Platform; handle: string } | null;
  /** Swipe-to-send preselection: the asset was already chosen on the wallet row, so picker
   * steps that would only repeat that choice are skipped. Null means the classic wizard. */
  initialAsset?: string | null;
  initialChain?: EvmChainId | "solana" | null;
  focusedPay?: boolean;
  reportReady?: boolean;
}) {
  useExtensionReady(reportReady);
  const [networkMode] = useNetworkMode();
  const primaryChain = primaryChainIdForMode(networkMode);
  const primaryChainName = networkMode === "mainnet" ? "Base" : "Arc";
  const reducedMotion = useReducedMotion();
  const recipientCandidate =
    initialRecipient ?? (flow.handle ? { platform: flow.platform, handle: flow.handle } : null);
  const validRecipientCandidate =
    recipientCandidate && recipientCandidate.handle && HANDLE_PATTERNS[recipientCandidate.platform].test(recipientCandidate.handle)
      ? recipientCandidate
      : null;
  const supportedRecipient = validRecipientCandidate
    ? SOCIAL_PLATFORMS.find((platform) => platform.id === validRecipientCandidate.platform)
    : undefined;
  const initialSocialRecipient =
    validRecipientCandidate && supportedRecipient && !isPlatformTemporarilyDisabled(validRecipientCandidate.platform)
      ? { platform: validRecipientCandidate.platform as SocialPlatformId, handle: validRecipientCandidate.handle }
      : null;
  const [disabledPlatformNotice, setDisabledPlatformNotice] = useState<string | null>(() =>
    validRecipientCandidate && isPlatformTemporarilyDisabled(validRecipientCandidate.platform)
      ? `${PLATFORM_NAMES[validRecipientCandidate.platform]} payments are currently unavailable. Choose another method below.`
      : null,
  );
  // Prefilled social/email recipients on mainnet pick the asset first (same list the Fazer-user
  // flow shows); testnet only has USDC, so it still lands straight on the amount keypad.
  const [step, setStep] = useState<SendWizardStep>(
    initialSocialRecipient ? (networkMode === "mainnet" ? "social-asset" : "amount") : "mode",
  );
  const [assetFirst, setAssetFirst] = useState(initialSocialRecipient !== null && networkMode === "mainnet");
  const [selectedMode, setSelectedMode] = useState<SendMode>(initialSocialRecipient ? "social" : "fazer");
  const [selectedPlatform, setSelectedPlatform] = useState<SocialPlatformId>(initialSocialRecipient?.platform ?? "x");
  const [typedHandle, setTypedHandle] = useState(initialSocialRecipient?.handle ?? flow.handle ?? "");
  const [checkedHandle, setCheckedHandle] = useState(initialSocialRecipient?.handle ?? flow.handle ?? "");

  // Hydration serves useNetworkMode's server snapshot (the product default) on the first client
  // render, so the initializers above can pick the wrong starting step when localStorage holds
  // the other mode. Once the store settles to the client truth, correct the step during render:
  // testnet never shows the asset step, and on mainnet the asset step comes first exactly once.
  const [settledMode, setSettledMode] = useState<NetworkMode | null>(null);
  const [stepModeCorrected, setStepModeCorrected] = useState(false);
  if (settledMode !== null && settledMode !== networkMode) {
    if (initialSocialRecipient && !stepModeCorrected) {
      if (networkMode === "testnet" && step === "social-asset") {
        setAssetFirst(false);
        setStep("amount");
      } else if (networkMode === "mainnet" && step === "amount") {
        setAssetFirst(true);
        setStep("social-asset");
      }
      setStepModeCorrected(true);
    }
    setSettledMode(networkMode);
  } else if (settledMode === null) {
    setSettledMode(networkMode);
  }

  // Fazer User State
  const [fazerSearchQuery, setFazerSearchQuery] = useState("");
  const [fazerUsers, setFazerUsers] = useState<
    {
      id: string;
      username: string;
      name: string;
      handle: string;
      avatar: string;
      isVerified: boolean;
    }[]
  >([]);
  const [isSearchingFazerUsers, setIsSearchingFazerUsers] = useState(false);
  const [selectedFazerUser, setSelectedFazerUser] = useState<{
    id: string;
    username?: string;
    name: string;
    handle: string;
    avatar: string;
    isVerified?: boolean;
  } | null>(null);
  const [isFazerProfileDrawerOpen, setIsFazerProfileDrawerOpen] = useState(false);
  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false);
  const [isReceiveDrawerOpen, setIsReceiveDrawerOpen] = useState(false);
  const [isDiscordGuideOpen, setIsDiscordGuideOpen] = useState(false);

  // Prefill a Fazer recipient from /send?fazer=<username> (profile "Pay" links). Reacts to
  // client-side navigation too (the watcher below re-fires when the param changes), so a
  // signed-in user already on /send still lands on the resolved recipient, not the menu.
  // Prefill only, never auto-sends.
  const fazerPrefillRef = useRef<string | null>(null);
  const applyFazerPrefill = useCallback(
    async (raw: string | null) => {
      const username = parseFazerParam(raw);
      if (focusedPay || !username || fazerPrefillRef.current === username) return;
      fazerPrefillRef.current = username;
      try {
        const res = await extensionFetch(`/api/users/${encodeURIComponent(username)}`, { cache: "no-store" });
        if (!res.ok) {
          toast.error("Fazer user not found");
          return;
        }
        const body = (await res.json().catch(() => null)) as {
          user?: {
            username: string;
            handle: string;
            displayName: string | null;
            avatarUrl: string | null;
            verified?: boolean;
          };
        } | null;
        const u = body?.user;
        if (!u) {
          toast.error("Fazer user not found");
          return;
        }
        setSelectedMode("fazer");
        setSelectedFazerUser({
          id: u.username,
          username: u.username,
          name: u.displayName ?? u.handle,
          handle: u.handle,
          avatar: u.avatarUrl ?? "",
          isVerified: u.verified,
        });
        flow.change({ handle: u.handle });
        setStep("fazer-chain");
      } catch {
        toast.error("Couldn't resolve this Fazer profile. Check the handle and try again.");
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [focusedPay],
  );

  useEffect(() => {
    if (step !== "fazer-user") return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setIsSearchingFazerUsers(true);
      try {
        const res = await extensionFetch(
          `/api/users/search?q=${encodeURIComponent(fazerSearchQuery.trim())}`,
          { signal: controller.signal, cache: "no-store" },
        );
        const body = (await res.json().catch(() => null)) as {
          users?: {
            username: string;
            handle: string;
            displayName: string;
            avatarUrl: string;
            verified: boolean;
          }[];
        } | null;
        if (res.ok && Array.isArray(body?.users)) {
          setFazerUsers(
            body.users.map((u) => ({
              id: u.username,
              username: u.username,
              name: u.displayName,
              handle: u.handle,
              avatar: u.avatarUrl,
              isVerified: u.verified,
            })),
          );
        } else {
          setFazerUsers([]);
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== "AbortError") {
          setFazerUsers([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsSearchingFazerUsers(false);
        }
      }
    }, 200);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [step, fazerSearchQuery]);

  // Crypto wallet state
  const [selectedCryptoChain, setSelectedCryptoChain] = useState<EvmChainId | "solana" | null>(null);
  const [isEthereumExpanded, setIsEthereumExpanded] = useState(true);
  const [typedAddress, setTypedAddress] = useState("");
  const [checkedAddress, setCheckedAddress] = useState("");

  // Amount & token state
  const [amount, setAmount] = useState(flow.amount || "");
  const [prefilledFromLink, setPrefilledFromLink] = useState(false);

  // Social prefills also arrive through `?platform=&to=` on TMA deep links. Applying them in the
  // watcher (not only in useSend's initial state) keeps client-side navigation correct when Next
  // preserves an already-mounted wizard, and numeric Telegram user IDs stay exact recipient input.
  const socialPrefillRef = useRef<string | null>(null);
  const applySocialPrefill = useCallback(
    (rawPlatform: string | null, rawHandle: string | null, rawAmount: string | null): boolean => {
      if (!rawHandle) socialPrefillRef.current = null;
      if (focusedPay || !rawHandle) return false;
      const linked = linkRecipient(rawPlatform, rawHandle);
      const supported = SOCIAL_PLATFORMS.some((platform) => platform.id === linked.platform);
      if (
        !supported ||
        isPlatformTemporarilyDisabled(linked.platform) ||
        !HANDLE_PATTERNS[linked.platform].test(linked.handle)
      ) {
        return false;
      }
      const prefillAmount = rawAmount ? normalizeAmount(rawAmount) : null;
      const key = `${linked.platform}:${linked.handle}:${prefillAmount ?? ""}`;
      if (socialPrefillRef.current === key) return true;
      socialPrefillRef.current = key;
      const platform = linked.platform as SocialPlatformId;
      const nextAmount = prefillAmount ?? "";
      setSelectedMode("social");
      setSelectedPlatform(platform);
      setTypedHandle(linked.handle);
      setCheckedHandle(linked.handle);
      setAmount(nextAmount);
      setPrefilledFromLink(true);
      flow.change({ platform, handle: linked.handle, amount: nextAmount });
      setAssetFirst(networkMode === "mainnet");
      setStep(networkMode === "mainnet" ? "social-asset" : "amount");
      return true;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [focusedPay, networkMode],
  );

  const cryptoPrefillRef = useRef<string | null>(null);
  const applyCryptoPrefill = useCallback(
    (rawAddress: string | null, rawChain: string | null, rawAmount: string | null): boolean => {
      if (!rawAddress) cryptoPrefillRef.current = null;
      if (focusedPay || !rawAddress || !isAddress(rawAddress)) return false;
      const chain = EVM_CHAINS.some((c) => c.id === rawChain) ? (rawChain as EvmChainId) : primaryChain;
      const prefillAmount = rawAmount ? normalizeAmount(rawAmount) : null;
      const key = `${chain}:${rawAddress}:${prefillAmount ?? ""}`;
      if (cryptoPrefillRef.current === key) return true;
      cryptoPrefillRef.current = key;
      setSelectedMode("crypto");
      setSelectedCryptoChain(chain);
      setTypedAddress(rawAddress);
      // Treat a validated deep-link address as the checked address too. Without this the amount
      // step renders prefilled, but Review remains disabled because checkedAddress never matches it.
      setCheckedAddress(rawAddress);
      setPrefilledFromLink(true);
      if (prefillAmount) {
        setAmount(prefillAmount);
        flow.change({ amount: prefillAmount });
      }
      setStep("amount");
      return true;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [focusedPay],
  );


  const handleQrScanned = (parsed: ParsedPaymentQr) => {
    if (parsed.amount) {
      setAmount(parsed.amount);
    }

    if (parsed.kind === "fazer") {
      setSelectedMode("fazer");
      setSelectedFazerUser({
        id: parsed.username,
        username: parsed.username,
        name: parsed.handle,
        handle: parsed.handle,
        avatar: "",
      });
      setSelectedCryptoChain(primaryChain);
      flow.change({
        handle: parsed.handle,
        ...(parsed.amount ? { amount: parsed.amount } : {}),
      });
      setStep("amount");

      void (async () => {
        try {
          const res = await extensionFetch(
            `/api/users/${encodeURIComponent(parsed.username)}`,
            { cache: "no-store" },
          );
          if (!res.ok) {
            toast.error("Couldn't find this Fazer profile. Check the handle and try again.");
            setStep("fazer-user");
            return;
          }
          const body = (await res.json().catch(() => null)) as {
            user?: {
              username: string;
              handle: string;
              displayName: string;
              avatarUrl: string;
              verified?: boolean;
            };
          } | null;
          const u = body?.user;
          if (!u) {
            toast.error("Couldn't find this Fazer profile. Check the handle and try again.");
            setStep("fazer-user");
            return;
          }
          setSelectedFazerUser({
            id: u.username,
            username: u.username,
            name: u.displayName,
            handle: u.handle,
            avatar: u.avatarUrl,
            isVerified: u.verified,
          });
          flow.change({ handle: u.handle });
        } catch {
          toast.error("Couldn't resolve this Fazer profile. Check the handle and try again.");
          setStep("fazer-user");
        }
      })();
      return;
    }

    if (parsed.kind === "evm") {
      const targetChain: EvmChainId =
        parsed.chainId ??
        (selectedCryptoChain && selectedCryptoChain !== "solana"
          ? selectedCryptoChain
          : primaryChain);
      setSelectedMode("crypto");
      setSelectedCryptoChain(targetChain);
      setTypedAddress(parsed.address);
      setCheckedAddress("");
      flow.change({
        handle: parsed.address,
        ...(parsed.amount ? { amount: parsed.amount } : {}),
      });
      setStep("amount");
      return;
    }

    if (parsed.kind === "solana") {
      setSelectedMode("crypto");
      setSelectedCryptoChain("solana");
      setTypedAddress(parsed.address);
      setCheckedAddress("");
      flow.change({
        handle: parsed.address,
        ...(parsed.amount ? { amount: parsed.amount } : {}),
      });
      setStep("amount");
    }
  };

  const appliedInitialQrRef = useRef<ParsedPaymentQr | null>(null);
  useEffect(() => {
    if (!initialQrScan || appliedInitialQrRef.current === initialQrScan) return;
    appliedInitialQrRef.current = initialQrScan;
    handleQrScanned(initialQrScan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQrScan]);
  const [selectedToken, setSelectedToken] = useState<string>(initialAsset ?? "USDC");
  const [isTokenDropdownOpen, setIsTokenDropdownOpen] = useState(false);

  // Payment Protection State
  const [replyClaim, setReplyClaim] = useState(flow.replyClaim || false);
  const [isPasswordProtected, setIsPasswordProtected] = useState(false);
  const [protectionPassword, setProtectionPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isPrivatePayment, setIsPrivatePayment] = useState(false);
  const [expiryHours, setExpiryHours] = useState<number>(24);
  const [isExpiryDropdownOpen, setIsExpiryDropdownOpen] = useState(false);

  // Accordion open states for Payment Protection items
  const [openProtectionSection, setOpenProtectionSection] = useState<string | null>(null);

  // Status & success state
  const [isRecipientCopied, setIsRecipientCopied] = useState(false);
  const [mockTxHash, setMockTxHash] = useState("");
  const [sentPaymentId, setSentPaymentId] = useState<string | null>(null);
  const [sentPaymentStatus, setSentPaymentStatus] = useState<"pending" | "confirmed" | "failed">("pending");
  const [pollStopReason, setPollStopReason] = useState<null | "locked" | "timeout" | "error">(null);
  const [pollRetryNonce, setPollRetryNonce] = useState(0);
  const [cryptoExplorerUrl, setCryptoExplorerUrl] = useState("");
  const [isCryptoSending, setIsCryptoSending] = useState(false);
  const [approvalSubmitted, setApprovalSubmitted] = useState(false);
  const [isPreparingVerifyIntent, setIsPreparingVerifyIntent] = useState(false);
  const [activeVerifyIntent, setActiveVerifyIntent] = useState<{ intentId: string; claimPassword?: string } | null>(null);
  const [lastVerifyIntent, setLastVerifyIntent] = useState<{ intentId: string; claimPassword?: string } | null>(activeVerifyIntent);
  if (activeVerifyIntent && activeVerifyIntent !== lastVerifyIntent) setLastVerifyIntent(activeVerifyIntent);
  const renderedVerifyIntent = activeVerifyIntent ?? lastVerifyIntent;
  const [generatedClaimUrl, setGeneratedClaimUrl] = useState("");
  const [telegramShareUrl, setTelegramShareUrl] = useState("");
  const [, setRecipientDmStatus] = useState<string | null>(null);
  const [sentClaimCode, setSentClaimCode] = useState<string | null>(null);
  const [sendQuoteState, setSendQuoteState] = useState<{ key: string; quote: SendQuoteResult } | null>(null);
  const [resolvedSendQuoteKey, setResolvedSendQuoteKey] = useState<string | null>(null);
  const [settledSummary, setSettledSummary] = useState<{
    recipientReceiveUsdc: string;
    walletDebitUsdc: string;
    totalFeeUsdc: string;
    sourceGasFeeUsdc: string;
    platformFeeUsdc: string;
    platformFeeBps?: number;
    sourceGasFeeUnits?: string;
    feeMode: "sponsored" | "added_on_top" | "deducted_from_amount";
  } | null>(null);
  const { openQuickSettings } = useQuickSettings();
  const { session } = useSession();
  const sessionReady = session.status === "signed-in";
  const extensionBootstrap = useExtensionBootstrapState();
  const cachedBootstrapWallet = extensionBootstrap?.wallets[networkMode] ?? null;
  // Shared client App Lock state for pay overlays: while the lock is engaged the wallet and
  // tokenized-stock reads are gated, so the balance slot must announce "Locked" instead of
  // spinning on a skeleton that cannot resolve. Event-driven only - the AppLockGate, the
  // extension bridge and the storage event all push; nothing here polls.
  const [sharedAppLockBlocked, setSharedAppLockBlocked] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return isSharedAppLockBlocked(readSharedAppLockState(), Date.now());
  });
  useEffect(() => {
    const applyShared = (raw: string | null) => {
      const parsed = parseSharedAppLockState(raw);
      if (parsed) setSharedAppLockBlocked(isSharedAppLockBlocked(parsed, Date.now()));
    };
    const onLockEvent = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      applyShared(typeof detail === "string" ? detail : detail == null ? null : JSON.stringify(detail));
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === APP_LOCK_STORAGE_KEY) applyShared(event.newValue);
    };
    window.addEventListener(APP_LOCK_EVENT, onLockEvent);
    window.addEventListener(APP_LOCK_EXTERNAL_EVENT, onLockEvent);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(APP_LOCK_EVENT, onLockEvent);
      window.removeEventListener(APP_LOCK_EXTERNAL_EVENT, onLockEvent);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  const [recipientRetryNonce, setRecipientRetryNonce] = useState(0);
  const onAnotherSite = useOnAnotherSite();
  // Inside another site's frame a direct send may only ever confirm with a passkey: anything
  // typed into the frame (PIN, password) can be overlayed or keylogged by the outer page, while
  // the passkey ceremony is browser chrome it cannot touch. Users without a passkey hit the hard
  // block with the Continue on Fazer escape instead of a weaker fallback. The intent-bound PIN
  // fallback of /verify/[intentId] is a separate flow and stays exactly as designed.
  const stepUpOpts = onAnotherSite ? { passkeyOnly: true as const } : undefined;
  const [reviewFooter, setReviewFooter] = useState<HTMLDivElement | null>(null);
  const { plain: reviewPlain, covered: reviewCovered } = useInPlainView(reviewFooter, onAnotherSite && step === "review");
  const spendSettings = useSpendSettings({ enabled: !focusedPay });
  const cryptoApprover = useApproval();
  const twoFactor = useTwoFactorStatus(!focusedPay);
  const [stepUpView, setStepUpView] = useState<string | null>(null);
  useEffect(() => subscribeMfaStepUpView(setStepUpView), []);
  // The method the verification sheet opens on for this user/device on the send scope:
  // passkey only when one is actually enrolled (and the platform supports it), else the PIN
  // pad or legacy password - so the review button never promises a passkey to a PIN-only user.
  const stepUpSmartDefault = useMemo(() => {
    const status = twoFactor.status;
    const platform = getCachedPlatformPasskeySupport();
    if (!status || platform === null) return null;
    const methods = resolveStepUpMethodsForScope(
      {
        totp: status.totpConfigured,
        passkey: status.hasPasskey,
        pin: status.hasPin === true,
        password: status.hasSecurityPassword,
      },
      platform,
      "send",
    );
    // The phrasing must agree with what the sheet can actually offer inside the frame.
    return (onAnotherSite ? methods.filter((method) => method === "passkey") : methods)[0] ?? null;
  }, [twoFactor.status, onAnotherSite]);
  const outboundCooldown = useOutboundCooldown();

  /**
   * Executes a Tier 2 outbound send through Fazer's canonical Smart-Default verification sheet
   * (Passkey -> 6-Digit Payment PIN only, never Google Authenticator) in normal web and framed
   * extension surfaces alike.
   */
  async function runWithTier2Verification<T>(
    action: StepUpRequest,
    execute: (approval: Approval | null, stepUpToken: string | null) => Promise<T>,
  ): Promise<T> {
    // Every outbound transfer requires Tier 2 step-up verification (Passkey or 6-digit PIN).
    // Prompt immediately on click instead of burning a full Round-1 POST /api/send round-trip
    // just to receive 403 APPROVAL_REQUIRED (cuts 1.5-3s of latency before the sheet opens).
    let stepUpToken: string | null = await requestMfaStepUp("send", "Confirm Transfer", stepUpOpts);
    if (!stepUpToken) throw new ApprovalStopped("cancelled", "Nothing was approved.");

    for (let round = 1; round <= 3; round++) {
      try {
        return await execute(null, stepUpToken);
      } catch (err) {
        if (!asksForApproval(err) || round === 3) throw err;
        stepUpToken = await requestMfaStepUp("send", "Confirm Transfer", stepUpOpts);
        if (!stepUpToken) throw new ApprovalStopped("cancelled", "Nothing was approved.");
      }
    }
    throw new ApprovalStopped("cancelled", "Nothing was approved.");
  }

  // Wallet balance (reflects selected crypto chain when in crypto mode)
  const { remote, multiChainBalances, reload: reloadWallet } = useLiveWallet({
    enabled: !focusedPay || sessionReady,
    includeMultiChain: !focusedPay,
    includeNotifications: !focusedPay,
    subscribeStream: !focusedPay,
  });
  const wallet = remote.status === "ready" ? remote.data.wallet : null;
  // Base Mainnet sends any Base asset (USDC, native ETH, live B20 tokenized stocks) to a Fazer
  // user, a social handle or an external 0x address alike; testnet stays USDC/EURC across the
  // CCTP chains.
  const isMainnetSend = networkMode === "mainnet";

  // Swipe preselection skips exactly the picker step that repeats the row's choice: on mainnet
  // the chain pickers are asset pickers (any asset for Fazer/social/crypto alike, since stocks
  // send directly everywhere); on testnet they are chain pickers and every row carries its
  // chain. Everything else in the wizard stays byte-identical.
  const presetSkipsFazerPicker = isMainnetSend ? Boolean(initialAsset) : Boolean(initialChain);
  const presetSkipsCryptoPicker = isMainnetSend
    ? Boolean(initialAsset)
    : Boolean(initialChain);
  const advanceAfterFazerUser = () => {
    if (presetSkipsFazerPicker) {
      setSelectedCryptoChain(isMainnetSend ? "base" : initialChain);
      setStep("amount");
    } else {
      setStep("fazer-chain");
    }
  };
  const { isVisible: isAssetVisible } = useAssetVisibility();
  const stockCatalog = useTokenizedStockCatalog(isMainnetSend && (!focusedPay || sessionReady));
  const defaultEnabledBySymbol = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const entry of stockCatalog.entries) {
      map.set(entry.symbol.toUpperCase(), entry.defaultEnabled);
    }
    return map;
  }, [stockCatalog.entries]);
  const { stocks: tokenizedStocks, loading: tokenizedStocksLoading } = useTokenizedStocks(isMainnetSend && (!focusedPay || sessionReady));
  const selectedStock = tokenizedStocks.find((stock) => stock.symbol === selectedToken) ?? null;
  const activeEthBalance = wallet?.ethBalance !== undefined ? Number(wallet.ethBalance) : 0;
  const ethPrice = wallet?.ethPrice ?? 0;
  const cachedBootstrapUsdc = cachedBootstrapWallet ? Number(cachedBootstrapWallet.totalUsdc) : null;
  const hasCachedBalance = cachedBootstrapUsdc !== null && Number.isFinite(cachedBootstrapUsdc);
  // Pay overlays only: the main wizard sits behind the AppLockGate already, but a focused-pay
  // form must never show a balance skeleton it cannot resolve while the lock is engaged.
  const overlayLocked =
    (focusedPay || onAnotherSite) &&
    (sharedAppLockBlocked ||
      extensionBootstrap?.appLock.locked === true ||
      (remote.status === "failed" && remote.error?.status === 423));
  const balanceSlot = overlayBalanceSlotState({
    locked: overlayLocked,
    signedOut: session.status === "signed-out",
    remoteStatus: remote.status,
    hasCache: hasCachedBalance,
  });
  const activeChainUsdc =
    (selectedMode === "crypto" || selectedMode === "fazer") && selectedCryptoChain
      ? multiChainBalances[selectedCryptoChain]?.usdc ??
      (selectedCryptoChain === primaryChain ? (wallet ? Number(wallet.balance) : cachedBootstrapUsdc ?? 0) : 0)
      : wallet
        ? Number(wallet.balance)
        : (cachedBootstrapUsdc ?? 0);
  const isBaseAsset = isMainnetSend && selectedToken !== "USDC" && selectedToken !== "EURC";
  const selectedAssetBalance = !isBaseAsset
    ? activeChainUsdc
    : selectedToken === "ETH"
      ? activeEthBalance
      : (selectedStock?.balance ?? 0);
  // Native ETH keeps a small gas buffer so Max never strands the account unable to pay fallback gas.
  const keypadBalance = selectedToken === "ETH" ? Math.max(0, selectedAssetBalance - ETH_SEND_GAS_BUFFER) : selectedAssetBalance;
  // Presets and the over-balance check work in the selected asset's own decimals
  // (USDC 6, B20 stocks 8, native ETH 18), floored so they can never exceed the balance.
  const selectedAssetDecimals = sendAssetDecimals(selectedToken);
  const exactBalanceUnits = assetBalanceUnits(keypadBalance, selectedAssetDecimals);
  const flooredTwoDecimals = Math.floor(selectedAssetBalance * 100) / 100;
  const balance = formatUnits(exactBalanceUnits, selectedAssetDecimals);
  const formattedBalance = isBaseAsset
    ? formatStockAmount(selectedAssetBalance)
    : flooredTwoDecimals.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
  const balanceReady = isBaseAsset && selectedToken !== "ETH" ? Boolean(selectedStock) : remote.status === "ready" || hasCachedBalance;
  const isOverBalance = (focusedPay ? balanceReady : true) && Boolean(amount && Number(amount) > Number(balance));
  // Every live B20 stock is directly sendable to a raw 0x address exactly as to a Fazer user
  // (the locked direct-routing policy) - no asset is ever force-reset out of crypto mode.
  // Deterministic gas pre-flight on the mainnet review step: confirm stays disabled until it
  // answers, so a Base transfer can never fail onchain for want of gas.
  const [sendPreflightNonce, setSendPreflightNonce] = useState(0);
  const sendGasRequired = isMainnetSend && (selectedMode === "fazer" || selectedMode === "crypto" || selectedMode === "social");
  const sendGasPreflight = useGasPreflight("send", selectedToken, amount, sendGasRequired && step === "review", sendPreflightNonce);
  const usdcAssetBalance = (selectedCryptoChain === primaryChain || selectedMode === "fazer")
    ? (multiChainBalances[primaryChain]?.usdc ?? (wallet ? Number(wallet.balance) : cachedBootstrapUsdc ?? 0))
    : activeChainUsdc;
  const assetOptions = [
    { symbol: "USDC", name: "USD Coin", icon: getInlineTokenIcon("USDC", "/tokens/usdc.svg"), balance: usdcAssetBalance, price: 1 },
    { symbol: "ETH", name: "Ethereum", icon: getInlineTokenIcon("ETH", "/tokens/eth.svg"), balance: activeEthBalance, price: ethPrice },
    ...tokenizedStocks
      .filter((stock) => {
        if (stock.contractAddress === null || stock.zeroSupply) return false;
        // Always show held balances and the active selection; hide zero-balance disabled stocks
        // to match Portfolio and Swap visibility preferences.
        if (stock.balance > 0 || stock.symbol === selectedToken) return true;
        const defaultEnabled = defaultEnabledBySymbol.get(stock.symbol.toUpperCase()) ?? true;
        return isAssetVisible(assetVisibilityKeyForAsset(stock.symbol), defaultEnabled);
      })
      .map((stock) => ({
        symbol: stock.symbol,
        bare: stock.bareSymbol,
        name: stock.name,
        icon: stock.icon,
        balance: stock.balance,
        price: stock.price,
        paused: stock.transferPaused,
      })),
  ];
  // All modes offer every held asset: stocks send directly to external 0x addresses on the
  // same rail they use for Fazer users.
  const assetOptionsForMode = assetOptions;
  // The reply-claim $5 USD floor: non-USDC amounts convert through the same per-asset price the
  // selector already displays, so the toggle and the backend agree exactly.
  const numericAmount = Number(amount);
  const selectedTokenPriceUsd =
    selectedToken === "USDC" ? 1 : (assetOptions.find((a) => a.symbol === selectedToken)?.price ?? null);
  const paymentUsdValue =
    Number.isFinite(numericAmount) && selectedTokenPriceUsd !== null ? numericAmount * selectedTokenPriceUsd : null;
  const replyClaimBelowMin = !isReplyClaimAmountEligible(paymentUsdValue);
  useEffect(() => {
    if (replyClaim && replyClaimBelowMin) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- auto-uncheck when amount drops below the $5 reply-claim minimum
      setReplyClaim(false);
      flow.change({ replyClaim: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyClaim, replyClaimBelowMin]);
  const selectedAssetIcon = isMainnetSend
    ? (assetOptions.find((asset) => asset.symbol === selectedToken)?.icon ?? "/brand/usdc-token.svg")
    : selectedToken === "USDC" ? "/brand/usdc-token.svg" : "/brand/eurc-token.svg";
  const renderAssetSelector = (nextStep: "amount" | "crypto-address") => (
    <motion.div
      key={`step-asset-selection-${nextStep}`}
      initial={{ opacity: 0, x: 8 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -8 }}
      transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
      className="space-y-3 pt-1 flex flex-col flex-1 min-h-0"
    >
      <div className="space-y-1.5 flex-1 min-h-0 overflow-y-auto thin-scrollbar pr-0.5 pb-4">
        {tokenizedStocksLoading && tokenizedStocks.length === 0 && selectedMode !== "crypto" ? (
          <div className="space-y-2 pt-1">
            <Skeleton className="h-16 rounded-[20px]" />
            <Skeleton className="h-16 rounded-[20px]" />
            <Skeleton className="h-16 rounded-[20px]" />
          </div>
        ) : assetOptionsForMode.map((asset) => {
          const assetBalance = asset.symbol === "USDC"
            ? asset.balance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : formatStockAmount(asset.balance);
          const paused = "paused" in asset && asset.paused === true;
          return (
            <button
              key={asset.symbol}
              type="button"
              disabled={paused}
              onClick={() => {
                if (paused) return;
                setSelectedToken(asset.symbol);
                setSelectedCryptoChain("base");
                if (nextStep === "crypto-address") setCheckedAddress("");
                setStep(nextStep);
              }}
              className={cn(
                "w-full p-3 rounded-[20px] border border-border/80 bg-card hover:bg-slate-50 dark:hover:bg-slate-900/40 hover:border-border transition-all flex items-center justify-between group cursor-pointer select-none text-left active:scale-[0.99]",
                paused && "opacity-55 cursor-not-allowed hover:bg-card hover:border-border/80 active:scale-100",
              )}
            >
              <div className="flex items-center gap-3 min-w-0">
                <Image
                  src={asset.icon}
                  alt={asset.symbol}
                  width={30}
                  height={30}
                  unoptimized
                  className="size-7.5 rounded-full shrink-0 shadow-2xs object-cover"
                />
                <div className="min-w-0 text-left">
                  <div className="text-[14px] font-semibold text-foreground tracking-[-0.01em] truncate">
                    {bareTickerOf(asset.symbol)}
                  </div>
                  <div className="text-[11.5px] text-muted-foreground font-normal truncate">
                    {paused ? `${asset.name} · Paused by issuer` : `${asset.name} · $${asset.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0 ml-2">
                <span className="text-[12px] font-medium fazer-num text-muted-foreground whitespace-nowrap">
                  {assetBalance} {bareTickerOf(asset.symbol)}
                </span>
                <ChevronRight className="size-4 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all" />
              </div>
            </button>
          );
        })}
      </div>
    </motion.div>
  );
  const parsedAmountUnits = useMemo(() => {
    try {
      return amount && /^\d+(\.\d{1,6})?$/.test(amount) ? parseUsdc(amount) : 0n;
    } catch {
      return 0n;
    }
  }, [amount]);
  const isCryptoOverDailyLimit = Boolean(
    !focusedPay &&
    spendSettings.loaded &&
    !isBaseAsset &&
    parsedAmountUnits > 0n &&
    parsedAmountUnits > spendSettings.remainingUnits,
  );

  // Explicit Social Profile lookup (fires only when Check button is clicked)
  const isGoogle = selectedPlatform === "google";
  const isNumericIdPlatform = typedById(selectedPlatform);
  const cleanTypedHandle = cleanUsername(selectedPlatform, typedHandle);
  const isHandleChecked = Boolean(cleanTypedHandle) && checkedHandle === cleanTypedHandle;
  const isHandleFormatValid = Boolean(cleanTypedHandle) && HANDLE_PATTERNS[selectedPlatform].test(cleanTypedHandle);
  const socialLookup = useXProfile(checkedHandle, selectedPlatform, {
    enabled: !focusedPay || sessionReady,
    deferUntilPaint: focusedPay,
    retryNonce: recipientRetryNonce,
  });
  const recipientPending = selectedMode === "social" && socialLookup.status !== "found";
  // What the sender verifies a social recipient by. The payment always routes by exactly what was
  // typed (the numeric user ID on Discord and Telegram), but the server resolves the account fresh
  // by that ID and answers its current username, so the sender reads `@patluffofficial` instead of
  // a raw snowflake. The resolved name is only ever a display label - never what the payment routes
  // by - and it is shown only while the lookup still matches the typed recipient. Username-typed
  // platforms (X, GitHub) render the typed handle on frame one as always; on ID-typed platforms the
  // typed value is an unreadable snowflake, so the pill waits out the lookup instead, and a failed
  // lookup falls back to the typed value since the payment cannot proceed without one anyway.
  const resolvedSocialHandle =
    !isGoogle && isHandleChecked && socialLookup.status === "found" ? socialLookup.profile.handle : null;
  const socialRecipientDisplay = isGoogle
    ? typedHandle
    : resolvedSocialHandle
      ? `@${resolvedSocialHandle}`
      : isNumericIdPlatform && isHandleChecked && socialLookup.status === "loading"
        ? "…"
        : `@${typedHandle}`;
  const overLoadedBalance = (focusedPay ? balanceReady : true) && Number(amount) > Number(balance);
  // Secondary stocks are strictly direct-only (the locked routing policy): they can never sit
  // in escrow, so the one impossible combination is an unlinked social recipient - escrow is
  // their only delivery path. The picker stays quiet, the note explains, and submit disables.
  const selectedRegistryEntry = registryEntryBySymbol(selectedToken);
  const secondaryDirectOnly = Boolean(selectedRegistryEntry && !selectedRegistryEntry.primary);
  const secondaryBlockedSocial =
    secondaryDirectOnly &&
    selectedMode === "social" &&
    isHandleChecked &&
    socialLookup.status === "found" &&
    socialLookup.profile.onDots !== true;
  // A primary stock targeted at an unlinked handle escrows - but only when the escrow's owner
  // allowlist already covers it. Until then the same clean direct-only state applies, checked
  // lazily per symbol exactly when this combination is on screen.
  const primaryNeedsAllowlistCheck =
    Boolean(selectedRegistryEntry?.primary) &&
    selectedMode === "social" &&
    isHandleChecked &&
    socialLookup.status === "found" &&
    socialLookup.profile.onDots !== true;
  const [escrowAllowlist, setEscrowAllowlist] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!primaryNeedsAllowlistCheck || !selectedRegistryEntry) return;
    const key = selectedRegistryEntry.bareTicker;
    if (escrowAllowlist[key] !== undefined) return;
    let cancelled = false;
    void extensionFetch(`/api/send/escrow-allowlist?symbol=${encodeURIComponent(key)}`, { cache: "no-store", headers: networkModeHeaders(undefined, networkMode) })
      .then(async (res) => {
        if (!res.ok) return;
        const body = (await res.json()) as { escrowAllowlisted?: boolean };
        if (!cancelled && typeof body.escrowAllowlisted === "boolean") {
          setEscrowAllowlist((current) => ({ ...current, [key]: body.escrowAllowlisted! }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [primaryNeedsAllowlistCheck, selectedRegistryEntry, escrowAllowlist, networkMode]);
  // Unknown (still loading or unreadable) stays permissive in the UI: the server is the hard
  // gate and answers TOKEN_NOT_ESCROW_ALLOWLISTED before anything reaches a transaction.
  const primaryBlockedSocial =
    primaryNeedsAllowlistCheck && selectedRegistryEntry !== null && escrowAllowlist[selectedRegistryEntry.bareTicker] === false;
  const amountBlocked = overlayLocked || !amount || Number(amount) <= 0 || (focusedPay && recipientPending) || overLoadedBalance || secondaryBlockedSocial || primaryBlockedSocial;
  const openOnFazerUrl =
    selectedMode === "social" && cleanTypedHandle
      ? `/send/${encodeURIComponent(selectedPlatform)}/${encodeURIComponent(cleanTypedHandle)}${amount ? `?${new URLSearchParams({ amount })}` : ""}`
      : "/send";

  // Paying an unlinked Telegram @username: anti-squatting rules lock private + password + 24h refund.
  const isUsernameBound = socialLookup.status === "found" && socialLookup.profile.usernameBound === true;
  // A recipient linked on Fazer is paid directly into their wallet: the protection step is
  // skipped in navigation and every escrow-only control neutralizes here, so nothing anywhere
  // can offer or submit what a direct transfer cannot honor.
  const recipientOnDots = selectedMode === "social" && socialLookup.status === "found" && socialLookup.profile.onDots === true;
  const effectivePasswordProtected = (isPasswordProtected || isUsernameBound) && !recipientOnDots;
  const effectivePrivatePayment = (isPrivatePayment || isUsernameBound) && !recipientOnDots;
  const effectiveExpiryHours = isUsernameBound ? 24 : expiryHours;
  const passwordInvalid =
    effectivePasswordProtected &&
    (!protectionPassword || protectionPassword.length < 8 || confirmPassword !== protectionPassword);

  // Explicit EVM / Solana Address validation & ENS lookup (fires only when Check button is clicked)
  const cleanTypedAddress = typedAddress.trim();
  const isAddressChecked = Boolean(cleanTypedAddress) && checkedAddress === cleanTypedAddress;
  const evmStatus = useEvmAddressValidate(
    checkedAddress,
    Boolean(checkedAddress) && Boolean(selectedCryptoChain),
    selectedCryptoChain ?? undefined,
  );
  const resolvedCryptoAddress =
    evmStatus.status === "valid" ? evmStatus.address : cleanTypedAddress;

  const isAddressValid = useMemo(() => {
    if (!typedAddress.trim()) return false;
    if (evmStatus.status === "valid") return true;
    if (selectedCryptoChain === "solana") {
      return typedAddress.trim().length >= 32 && typedAddress.trim().length <= 44;
    }
    return isAddress(typedAddress.trim());
  }, [typedAddress, selectedCryptoChain, evmStatus.status]);

  const activeQuoteChain: CctpChainId =
    selectedMode === "social" ? primaryChain : ((selectedCryptoChain ?? primaryChain) as CctpChainId);
  const sendQuoteKey =
    (step === "amount" || step === "review") && parsedAmountUnits > 0n && (!focusedPay || sessionReady)
      ? `${networkMode}:${selectedMode}:${activeQuoteChain}:${bareTickerOf(selectedToken)}:${amount}:${resolvedCryptoAddress}:${selectedFazerUser?.username ?? ""}`
      : null;
  const sendQuote = sendQuoteKey && sendQuoteState?.key === sendQuoteKey ? sendQuoteState.quote : null;

  // A confirmed Base send changes ETH/B20 balances the wallet stream does not carry, so the
  // stock portfolio and the notification bell refresh the moment the receipt lands.
  useEffect(() => {
    if (!isMainnetSend || sentPaymentStatus !== "confirmed") return;
    window.dispatchEvent(new Event(TOKENIZED_STOCKS_CHANGED_EVENT));
    dispatchNotificationsChanged();
    notifyAssetActivityChanged();
  }, [isMainnetSend, sentPaymentStatus]);
  const isLoadingSendQuote = Boolean(sendQuoteKey && resolvedSendQuoteKey !== sendQuoteKey && !sendQuote);

  const handleVerifyResult = useCallback((result: VerifyResultMessage) => {
    setActiveVerifyIntent(null);
    setIsPreparingVerifyIntent(false);
    if (result.status === "executed") {
      setSentPaymentId(result.paymentId ?? null);
      setGeneratedClaimUrl(result.claimUrl ?? "");
      setTelegramShareUrl(result.telegramShareUrl ?? "");
      setRecipientDmStatus(result.recipientDmStatus ?? null);
      setSentClaimCode(result.claimCode ?? null);
      setMockTxHash(result.txHash ?? "");
      setSentPaymentStatus(result.txHash ? "confirmed" : "pending");
      if (sendQuote) {
        setSettledSummary({
          recipientReceiveUsdc: sendQuote.recipientReceiveUsdc,
          walletDebitUsdc: sendQuote.walletDebitUsdc,
          totalFeeUsdc: sendQuote.totalFeeUsdc,
          sourceGasFeeUsdc: sendQuote.sourceGasFeeUsdc,
          platformFeeUsdc: sendQuote.platformFeeUsdc,
          platformFeeBps: sendQuote.platformFeeBps,
          sourceGasFeeUnits: sendQuote.sourceGasFeeUnits,
          feeMode: sendQuote.arcSponsoredFree ? "sponsored" : sendQuote.feeMode,
        });
      }
      spendSettings.reload();
      reloadWallet?.();
      invalidateExtensionBalance(networkMode);
      setStep("status");
      return;
    }
    if (result.status === "failed" || result.status === "expired") {
      toast.error(result.status === "expired" ? "Verification expired. Please try again." : "Payment verification failed. Please try again.");
    }
  }, [networkMode, reloadWallet, sendQuote, spendSettings]);

  // Warm the guide image as soon as Discord is picked so the help sheet paints instantly.
  useEffect(() => {
    if (selectedPlatform !== "discord" || typeof window === "undefined") return;
    const img = new window.Image();
    img.src = "/help/discord-user-id.png";
  }, [selectedPlatform]);

  // Live dynamic fee & gas pre-flight quote when user is on Amount or Review step
  useEffect(() => {
    if (!sendQuoteKey) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const qs = new URLSearchParams({
            mode: selectedMode,
            chain: activeQuoteChain,
            amount,
          });
          if (isMainnetSend && selectedToken !== "USDC") qs.set("token", selectedToken);
          if (selectedMode === "crypto" && resolvedCryptoAddress) {
            qs.set("to", resolvedCryptoAddress);
          } else if (selectedMode === "fazer" && selectedFazerUser?.username) {
            qs.set("recipientUsername", selectedFazerUser.username);
          }
          const res = await extensionFetch(`/api/send/quote?${qs.toString()}`, {
            cache: "no-store",
            signal: controller.signal,
            headers: { "x-fazer-network-mode": networkMode },
          });
          if (!res.ok || controller.signal.aborted) return;
          const q = (await res.json()) as SendQuoteResult;
          if (!controller.signal.aborted) {
            setSendQuoteState({ key: sendQuoteKey, quote: q });
          }
        } catch {
          // ignore abort
        } finally {
          if (!controller.signal.aborted) {
            setResolvedSendQuoteKey(sendQuoteKey);
          }
        }
      })();
    }, 200);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [
    sendQuoteKey,
    activeQuoteChain,
    amount,
    selectedMode,
    resolvedCryptoAddress,
    selectedFazerUser?.username,
    networkMode,
    isMainnetSend,
    selectedToken,
  ]);

  // Sync back to flow
  const handleConfirmSend = async () => {
    setSentPaymentStatus("pending");
    if (onAnotherSite && !reviewPlain) return;
    if (focusedPay && recipientPending) return;
    if (selectedMode === "fazer") {
      const recipientUsername =
        selectedFazerUser?.username ||
        selectedFazerUser?.handle.replace(/^@+/, "") ||
        "";
      if (!selectedCryptoChain || !recipientUsername || isCryptoSending || isCryptoOverDailyLimit || outboundCooldown.active) return;
      setApprovalSubmitted(false);
      setIsCryptoSending(true);
      const idempotencyKey = crypto.randomUUID();
      // The token actually posted: ETH/stock on mainnet, otherwise USDC. For a non-USDC send the
      // passkey binds the typed asset amount + symbol, not the USDC-valued spend envelope.
      const postedToken = isMainnetSend ? (selectedToken === "EURC" ? "USDC" : selectedToken) : "USDC";
      const assetBound = postedToken !== "USDC";
      try {
        const json = await runWithTier2Verification<{
          txHash?: string | null;
          pending?: boolean;
          explorerUrl?: string;
          feeMode?: "sponsored" | "added_on_top" | "deducted_from_amount";
          walletDebitUsdc?: string;
          recipientReceiveUsdc?: string;
          totalFeeUsdc?: string;
          sourceGasFeeUsdc?: string;
          platformFeeUsdc?: string;
          platformFeeBps?: number;
          sourceGasFeeUnits?: string;
        } | null>(
          {
            type: "transfer",
            kind: "fazer_send",
            chain: selectedCryptoChain,
            recipient: recipientUsername,
            amount: assetBound ? amount : sendQuote?.walletDebitUsdc || amount,
            ...(assetBound ? { token: postedToken } : {}),
            idempotencyKey,
          },
          async (approval, stepUpToken) => {
            setApprovalSubmitted(Boolean(approval || stepUpToken));
            const headers: Record<string, string> = {
              "content-type": "application/json",
              "x-fazer-network-mode": networkMode,
            };
            if (stepUpToken) headers[MFA_STEP_UP_HEADER] = stepUpToken;
            const res = await fetchWithMfaStepUp(
              "/api/send/fazer",
              {
                method: "POST",
                headers,
                body: JSON.stringify({
                  recipientUsername,
                  chain: selectedCryptoChain,
                  amount,
                  token: postedToken,
                  quoteToken: sendQuote?.quoteToken,
                  idempotencyKey,
                  ...(approval ?? {}),
                }),
              },
              "send",
              "Confirm Transfer",
              stepUpOpts,
            );
            const body = (await res.json().catch(() => null)) as {
              txHash?: string | null;
              explorerUrl?: string;
              feeMode?: "sponsored" | "added_on_top" | "deducted_from_amount";
              walletDebitUsdc?: string;
              recipientReceiveUsdc?: string;
              totalFeeUsdc?: string;
              sourceGasFeeUsdc?: string;
              platformFeeUsdc?: string;
              platformFeeBps?: number;
              sourceGasFeeUnits?: string;
              error?: { code?: string; message?: string };
            } | null;
            if (!res.ok) {
              throw new ApiError(
                res.status,
                (body?.error?.code ?? "INTERNAL") as ApiError["code"],
                body?.error?.message ?? "Transfer failed. Please try again.",
              );
            }
            return { ...body, pending: isConfirming(res.status, body) };
          },
        );
        if (!json?.pending && !json?.txHash) {
          toast.error("Transfer failed. Please try again.");
          return;
        }
        setSettledSummary({
          recipientReceiveUsdc: json.recipientReceiveUsdc ?? sendQuote?.recipientReceiveUsdc ?? amount,
          walletDebitUsdc: json.walletDebitUsdc ?? sendQuote?.walletDebitUsdc ?? amount,
          totalFeeUsdc: json.totalFeeUsdc ?? sendQuote?.totalFeeUsdc ?? "0.00",
          sourceGasFeeUsdc: json.sourceGasFeeUsdc ?? sendQuote?.sourceGasFeeUsdc ?? "0.00",
          platformFeeUsdc: json.platformFeeUsdc ?? sendQuote?.platformFeeUsdc ?? "0.00",
          platformFeeBps: json.platformFeeBps ?? sendQuote?.platformFeeBps,
          sourceGasFeeUnits: json.sourceGasFeeUnits ?? sendQuote?.sourceGasFeeUnits,
          feeMode: json.feeMode ?? sendQuote?.feeMode ?? "sponsored",
        });
        setMockTxHash(json.pending ? "" : json.txHash ?? "");
        setSentPaymentStatus(json.pending ? "pending" : "confirmed");
        setCryptoExplorerUrl(json.pending ? "" : json.explorerUrl ?? "");
        spendSettings.reload();
        setStep("status");
      } catch (err) {
        if (err instanceof ApprovalStopped && err.reason === "cancelled") return;
        toast.error(err instanceof Error ? err.message : "Network error while sending USDC. Please try again.");
      } finally {
        setIsCryptoSending(false);
      }
      return;
    }

    if (selectedMode === "crypto") {
      if (!selectedCryptoChain || !resolvedCryptoAddress || isCryptoSending || isCryptoOverDailyLimit || outboundCooldown.active) return;
      setApprovalSubmitted(false);
      setIsCryptoSending(true);
      const idempotencyKey = crypto.randomUUID();
      // Non-USDC crypto sends (native ETH) bind the typed asset amount + symbol to the passkey;
      // USDC/EURC keep the USDC-valued debit binding exactly as before.
      const postedToken = selectedToken === "EURC" ? "USDC" : selectedToken;
      const assetBound = postedToken !== "USDC";
      try {
        const json = await runWithTier2Verification<{
          txHash?: string | null;
          pending?: boolean;
          explorerUrl?: string;
          feeMode?: "sponsored" | "added_on_top" | "deducted_from_amount";
          walletDebitUsdc?: string;
          recipientReceiveUsdc?: string;
          totalFeeUsdc?: string;
          sourceGasFeeUsdc?: string;
          platformFeeUsdc?: string;
          platformFeeBps?: number;
          sourceGasFeeUnits?: string;
        } | null>(
          {
            type: "transfer",
            kind: "crypto_send",
            chain: selectedCryptoChain,
            recipient: resolvedCryptoAddress,
            amount: assetBound ? amount : sendQuote?.walletDebitUsdc || amount,
            ...(assetBound ? { token: postedToken } : {}),
            idempotencyKey,
          },
          async (approval, stepUpToken) => {
            setApprovalSubmitted(Boolean(approval || stepUpToken));
            const headers: Record<string, string> = {
              "content-type": "application/json",
              "x-fazer-network-mode": networkMode,
            };
            if (stepUpToken) headers[MFA_STEP_UP_HEADER] = stepUpToken;
            const res = await fetchWithMfaStepUp(
              "/api/send/crypto",
              {
                method: "POST",
                headers,
                body: JSON.stringify({
                  chain: selectedCryptoChain,
                  to: resolvedCryptoAddress,
                  amount,
                  token: postedToken,
                  quoteToken: sendQuote?.quoteToken,
                  idempotencyKey,
                  ...(approval ?? {}),
                }),
              },
              "send",
              "Confirm Transfer",
              stepUpOpts,
            );
            const body = (await res.json().catch(() => null)) as {
              txHash?: string | null;
              explorerUrl?: string;
              feeMode?: "sponsored" | "added_on_top" | "deducted_from_amount";
              walletDebitUsdc?: string;
              recipientReceiveUsdc?: string;
              totalFeeUsdc?: string;
              sourceGasFeeUsdc?: string;
              platformFeeUsdc?: string;
              platformFeeBps?: number;
              sourceGasFeeUnits?: string;
              error?: { code?: string; message?: string };
            } | null;
            if (!res.ok) {
              throw new ApiError(
                res.status,
                (body?.error?.code ?? "INTERNAL") as ApiError["code"],
                body?.error?.message ?? "Transfer failed. Please try again.",
              );
            }
            return { ...body, pending: isConfirming(res.status, body) };
          },
        );
        if (!json?.pending && !json?.txHash) {
          toast.error("Transfer failed. Please try again.");
          return;
        }
        setSettledSummary({
          recipientReceiveUsdc: json.recipientReceiveUsdc ?? sendQuote?.recipientReceiveUsdc ?? amount,
          walletDebitUsdc: json.walletDebitUsdc ?? sendQuote?.walletDebitUsdc ?? amount,
          totalFeeUsdc: json.totalFeeUsdc ?? sendQuote?.totalFeeUsdc ?? "0.00",
          sourceGasFeeUsdc: json.sourceGasFeeUsdc ?? sendQuote?.sourceGasFeeUsdc ?? "0.00",
          platformFeeUsdc: json.platformFeeUsdc ?? sendQuote?.platformFeeUsdc ?? "0.00",
          platformFeeBps: json.platformFeeBps ?? sendQuote?.platformFeeBps,
          sourceGasFeeUnits: json.sourceGasFeeUnits ?? sendQuote?.sourceGasFeeUnits,
          feeMode: json.feeMode ?? sendQuote?.feeMode ?? "sponsored",
        });
        setMockTxHash(json.pending ? "" : json.txHash ?? "");
        setSentPaymentStatus(json.pending ? "pending" : "confirmed");
        setCryptoExplorerUrl(json.pending ? "" : json.explorerUrl ?? "");
        spendSettings.reload();
        setStep("status");
      } catch (err) {
        if (err instanceof ApprovalStopped && err.reason === "cancelled") return;
        toast.error(err instanceof Error ? err.message : "Network error while sending USDC. Please try again.");
      } finally {
        setIsCryptoSending(false);
      }
      return;
    }

    if (selectedMode === "social") {
      if (!cleanTypedHandle || isCryptoSending || isCryptoOverDailyLimit || outboundCooldown.active) return;
      const platform = selectedPlatform as Platform;
      const refundDays = recipientOnDots ? DEFAULT_REFUND_DAYS : isUsernameBound ? 1 : Math.max(1, Math.min(30, Math.round(effectiveExpiryHours / 24)));
      const effectiveReplyClaim =
        !recipientOnDots && platform === "x" && !effectivePasswordProtected && !effectivePrivatePayment && !replyClaimBelowMin && replyClaim;
      const normalizedAmt = amount.replace(/\.0+$/, "").replace(/(\.\d*?[1-9])0+$/, "$1");

      setApprovalSubmitted(false);
      setIsCryptoSending(true);
      setCryptoExplorerUrl("");
      setMockTxHash("");
      setSentPaymentStatus("pending");
      setSentPaymentId(null);
      setGeneratedClaimUrl("");
      setSentClaimCode(null);

      const idempotencyKey = crypto.randomUUID();
      try {
        if (onAnotherSite || focusedPay) {
          setIsPreparingVerifyIntent(true);
          try {
            const intentInit: RequestInit = {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-fazer-network-mode": networkMode,
              },
              body: JSON.stringify({
                channel: "extension",
                recipientPlatform: platform,
                recipientHandleOrAddress: cleanTypedHandle,
                amount: normalizedAmt,
                asset: isMainnetSend && selectedToken !== "USDC" ? selectedToken : "USDC",
                chain: primaryChain,
                refundDays,
                replyClaim: effectiveReplyClaim,
                isPrivate: effectivePrivatePayment,
                idempotencyKey,
              }),
            };
            let res = extensionBridgePreferProxy()
              ? await extensionFetch("/api/verify/intents", intentInit)
              : await fetch("/api/verify/intents", intentInit);
            if (res.status === 401 && isExtensionBridgeReady()) {
              res = await extensionFetch("/api/verify/intents", intentInit);
            }
            const body = (await res.json().catch(() => null)) as { intentId?: string; error?: { message?: string } } | null;
            if (!res.ok || !body?.intentId) throw new Error(body?.error?.message ?? "Could not start verification.");
            setActiveVerifyIntent({
              intentId: body.intentId,
              ...(effectivePasswordProtected && protectionPassword ? { claimPassword: protectionPassword } : {}),
            });
            return;
          } finally {
            setIsPreparingVerifyIntent(false);
          }
        }
        const json = await runWithTier2Verification<{
          payment?: {
            id: string;
            route: "direct" | "escrow";
            status: string;
            txHash: string | null;
            claimUrl: string | null;
            claimCode?: string | null;
            recipientDmStatus?: "delivered" | "unreachable" | null;
            telegramShareUrl?: string;
          };
          fees?: {
            feeMode: "sponsored" | "added_on_top" | "deducted_from_amount";
            platformFeeBps: number;
            platformFeeUsdc: string;
            recipientReceiveUsdc: string;
            walletDebitUsdc: string;
            totalFeeUsdc: string;
            sourceGasFeeUsdc: string;
            sourceGasFeeUnits: string;
          };
        } | null>(
          {
            type: "payment",
            platform,
            handle: cleanTypedHandle,
            amount: normalizedAmt,
            idempotencyKey,
            ...(isMainnetSend && selectedToken !== "USDC" ? { token: selectedToken } : {}),
          },
          async (approval, stepUpToken) => {
            setApprovalSubmitted(Boolean(approval || stepUpToken));
            const headers: Record<string, string> = {
              "content-type": "application/json",
              "x-fazer-network-mode": networkMode,
            };
            if (stepUpToken) headers[MFA_STEP_UP_HEADER] = stepUpToken;
            const res = await fetchWithMfaStepUp(
              "/api/send",
              {
                method: "POST",
                headers,
                body: JSON.stringify({
                  platform,
                  handle: cleanTypedHandle,
                  ...(socialLookup.status === "found" && socialLookup.profile.userId
                    ? { expectedAccountId: socialLookup.profile.userId }
                    : {}),
                  amount: normalizedAmt,
                  ...(isMainnetSend && selectedToken !== "USDC" ? { token: selectedToken } : {}),
                  idempotencyKey,
                  refundDays,
                  replyClaim: effectiveReplyClaim,
                  ...(effectivePasswordProtected && protectionPassword ? { claimPassword: protectionPassword } : {}),
                  ...(effectivePrivatePayment ? { isPrivate: true } : {}),
                  ...(approval ?? {}),
                }),
              },
              "send",
              "Confirm Transfer",
              stepUpOpts,
            );
            const body = (await res.json().catch(() => null)) as {
              payment?: {
                id: string;
                route: "direct" | "escrow";
                status: string;
                txHash: string | null;
                claimUrl: string | null;
                claimCode?: string | null;
                recipientDmStatus?: "delivered" | "unreachable" | null;
                telegramShareUrl?: string;
              };
              error?: { code?: string; message?: string };
            } | null;
            if (!res.ok) {
              throw new ApiError(
                res.status,
                (body?.error?.code ?? "INTERNAL") as ApiError["code"],
                body?.error?.message ?? "Payment failed. Please try again.",
              );
            }
            return body;
          },
        );

        if (!json?.payment) {
          toast.error("Payment failed. Please try again.");
          return;
        }

        setSentPaymentId(json.payment.id);
        setGeneratedClaimUrl(json.payment.claimUrl ?? "");
        setTelegramShareUrl(json.payment.telegramShareUrl ?? "");
        setRecipientDmStatus(json.payment.recipientDmStatus ?? null);
        setSentClaimCode(json.payment.claimCode ?? null);
        setMockTxHash(json.payment.txHash ?? "");
        // The server derives the fee breakdown from what it actually charged; without it the
        // receipt's null summary would misread a mainnet send as "Free - Sponsored".
        if (json.fees) {
          setSettledSummary({
            recipientReceiveUsdc: json.fees.recipientReceiveUsdc,
            walletDebitUsdc: json.fees.walletDebitUsdc,
            totalFeeUsdc: json.fees.totalFeeUsdc,
            sourceGasFeeUsdc: json.fees.sourceGasFeeUsdc,
            platformFeeUsdc: json.fees.platformFeeUsdc,
            platformFeeBps: json.fees.platformFeeBps,
            sourceGasFeeUnits: json.fees.sourceGasFeeUnits,
            feeMode: json.fees.feeMode,
          });
        } else if (sendQuote) {
          setSettledSummary({
            recipientReceiveUsdc: sendQuote.recipientReceiveUsdc,
            walletDebitUsdc: sendQuote.walletDebitUsdc,
            totalFeeUsdc: sendQuote.totalFeeUsdc,
            sourceGasFeeUsdc: sendQuote.sourceGasFeeUsdc,
            platformFeeUsdc: sendQuote.platformFeeUsdc,
            platformFeeBps: sendQuote.platformFeeBps,
            sourceGasFeeUnits: sendQuote.sourceGasFeeUnits,
            feeMode: sendQuote.arcSponsoredFree ? "sponsored" : sendQuote.feeMode,
          });
        }
        if (json.payment.status === "failed") {
          setSentPaymentStatus("failed");
          setGeneratedClaimUrl("");
          setTelegramShareUrl("");
          setSentClaimCode(null);
        } else {
          // Stay in live "pending" until an actual on-chain txHash is verified so we never
          // skip the confirming stage or show a static receipt without an explorer link.
          setSentPaymentStatus(json.payment.txHash ? "confirmed" : "pending");
        }
        spendSettings.reload();
        setStep("status");
      } catch (err) {
        if (err instanceof ApprovalStopped && err.reason === "cancelled") return;
        toast.error(err instanceof Error ? err.message : "Payment failed. Please try again.");
      } finally {
        setIsCryptoSending(false);
      }
      return;
    }
  };

  useEffect(() => {
    if (!onDone || !onAnotherSite) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isQrScannerOpen || isReceiveDrawerOpen || isDiscordGuideOpen || isFazerProfileDrawerOpen || cryptoApprover.ask) return;
      event.preventDefault();
      onDone();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onDone, onAnotherSite, isQrScannerOpen, isReceiveDrawerOpen, isDiscordGuideOpen, isFazerProfileDrawerOpen, cryptoApprover.ask]);

  // Auto-resume confirmation polling if App Lock is unlocked in-place while waiting on a 423.
  useEffect(() => {
    if (pollStopReason !== "locked" || step !== "status" || sentPaymentStatus !== "pending") return;
    const onAppLockEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ locked?: boolean } | null>).detail;
      if (detail?.locked === false) {
        setPollStopReason(null);
        setPollRetryNonce((n) => n + 1);
      }
    };
    window.addEventListener(APP_LOCK_EVENT, onAppLockEvent);
    return () => window.removeEventListener(APP_LOCK_EVENT, onAppLockEvent);
  }, [pollStopReason, step, sentPaymentStatus]);

  // Live poll GET /api/payments/[id] while on the social status screen until Circle & Arc confirm txHash
  useEffect(() => {
    if (step !== "status" || selectedMode !== "social" || !sentPaymentId || (mockTxHash && sentPaymentStatus === "confirmed")) return;
    let cancelled = false;
    let attempts = 0;
    let notFoundCount = 0;
    let sawSettledWithoutHash = false;
    const startedAt = Date.now();
    const controller = new AbortController();

    const poll = async () => {
      attempts += 1;
      try {
        const res = await extensionFetch(`/api/payments/${encodeURIComponent(sentPaymentId)}`, {
          cache: "no-store",
          headers: { "x-fazer-network-mode": networkMode },
          signal: controller.signal,
        });
        if (cancelled) return;
        const kind = classifyPaymentPollResponse(res.status);
        if (kind === "locked") {
          notifyAppLockRequired();
          setPollStopReason("locked");
          return;
        }
        if (kind === "unauthorized") {
          setPollStopReason("error");
          return;
        }
        if (kind === "not_found") {
          notFoundCount += 1;
          if (notFoundCount >= 3) {
            setPollStopReason("error");
            return;
          }
        }
        const body = kind === "ok"
          ? ((await res.json().catch(() => null)) as {
              payment?: {
                status?: string;
                txHash?: string | null;
                claimUrl?: string | null;
                recipientDmStatus?: "delivered" | "unreachable" | null;
                telegramShareUrl?: string;
              };
            } | null)
          : null;
        if (cancelled) return;
        if (res.ok && body?.payment) {
          setPollStopReason(null);
          if (body.payment.claimUrl) {
            setGeneratedClaimUrl(body.payment.claimUrl);
          }
          if (body.payment.recipientDmStatus !== undefined) {
            setRecipientDmStatus(body.payment.recipientDmStatus ?? null);
          }
          if (body.payment.telegramShareUrl !== undefined) {
            setTelegramShareUrl(body.payment.telegramShareUrl);
          }
          if (body.payment.status === "failed") {
            setSentPaymentStatus("failed");
            setGeneratedClaimUrl("");
            setTelegramShareUrl("");
            setSentClaimCode(null);
            toast.error("Payment failed on-chain. Your balance was not deducted.");
            return;
          }
          if (body.payment.txHash) {
            setMockTxHash(body.payment.txHash);
            setSentPaymentStatus("confirmed");
            return;
          }
          if (body.payment.status === "completed" || body.payment.status === "held") {
            sawSettledWithoutHash = true;
          }
        }
      } catch {
        if (cancelled || controller.signal.aborted) return;
      }
      if (!cancelled && !isPaymentPollBudgetExhausted(attempts, Date.now() - startedAt)) {
        timer = setTimeout(poll, nextPaymentPollDelayMs(attempts));
      } else if (!cancelled && sawSettledWithoutHash) {
        setSentPaymentStatus("confirmed");
      } else if (!cancelled) {
        setPollStopReason("timeout");
      }
    };

    let timer: ReturnType<typeof setTimeout> = setTimeout(poll, PAYMENT_POLL_INITIAL_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [step, selectedMode, sentPaymentId, mockTxHash, sentPaymentStatus, networkMode, pollRetryNonce]);

  const handleStartOver = () => {
    if (focusedPay) { onDone?.(); return; }
    flow.startOver();
    setSentPaymentId(null);
    setMockTxHash("");
    setSentPaymentStatus("pending");
    setPollStopReason(null);
    setGeneratedClaimUrl("");
    setTelegramShareUrl("");
    setSentClaimCode(null);
    setApprovalSubmitted(false);
    setFazerSearchQuery("");
    setSelectedFazerUser(null);
    setIsFazerProfileDrawerOpen(false);
    setSelectedCryptoChain(null);
    setTypedHandle("");
    setCheckedHandle("");
    setTypedAddress("");
    setCheckedAddress("");
    setAmount("");
    setReplyClaim(false);
    setIsPasswordProtected(false);
    setProtectionPassword("");
    setConfirmPassword("");
    setShowPassword(false);
    setShowConfirmPassword(false);
    setIsPrivatePayment(false);
    setExpiryHours(24);
    setOpenProtectionSection(null);
    setAssetFirst(false);
    setStep("mode");
  };

  // Back Navigation Helper
  const handleBack = () => {
    if (focusedPay && step === "amount" && !assetFirst) { onDone?.(); return; }
    switch (step) {
      case "social-asset":
        setAssetFirst(false);
        setStep("mode");
        break;
      case "fazer-user":
      case "social-select":
      case "crypto-chain":
        setStep("mode");
        break;
      case "fazer-chain":
        setStep("fazer-user");
        break;
      case "social-handle":
        setStep("social-select");
        break;
      case "crypto-address":
        setStep(presetSkipsCryptoPicker ? "mode" : "crypto-chain");
        break;
      case "amount":
        if (assetFirst) {
          setStep("social-asset");
        } else if (selectedMode === "fazer") {
          setStep(presetSkipsFazerPicker ? "fazer-user" : "fazer-chain");
        } else if (selectedMode === "social") {
          setStep("social-handle");
        } else {
          setStep("crypto-address");
        }
        break;
      case "protection":
        setStep("amount");
        break;
      case "review":
        if (selectedMode === "social" && !recipientOnDots) {
          setStep("protection");
        } else {
          setStep("amount");
        }
        break;
      default:
        break;
    }
  };

  // Step Header Title
  const stepTitle = useMemo(() => {
    switch (step) {
      case "mode":
        return "Send";
      case "fazer-user":
        return "Select Fazer User";
      case "fazer-chain":
        return isMainnetSend ? "Select Asset" : "Select Chain";
      case "social-select":
        return "Select Social Platform";
      case "social-handle":
        return `Pay on ${SOCIAL_PLATFORMS.find((p) => p.id === selectedPlatform)?.name || "Social"}`;
      case "social-asset":
        return "Select Asset";
      case "crypto-chain":
        return isMainnetSend ? "Select Asset" : "Select Chain";
      case "crypto-address":
        return selectedCryptoChain === "solana" ? "Pay to Solana" : `Pay to ${EVM_CHAINS.find((c) => c.id === selectedCryptoChain)?.name || "EVM"}`;
      case "amount":
        return "Enter Amount";
      case "protection":
        return "Payment Protection";
      case "review":
        return "Review Payment";
      case "status":
        return "Payment Sent";
    }
  }, [step, selectedPlatform, selectedCryptoChain, isMainnetSend]);

  if (isPreparingVerifyIntent && (inDrawer || onAnotherSite || focusedPay)) {
    return <FazerBootScreen embedded label="Preparing For Verification" />;
  }

  if (activeVerifyIntent && (inDrawer || onAnotherSite || focusedPay)) {
    return (
      <VerifyIntentView
        key={activeVerifyIntent.intentId}
        embedded
        intentId={activeVerifyIntent.intentId}
        surface="extension"
        claimPassword={activeVerifyIntent.claimPassword}
        onResult={handleVerifyResult}
        recipientDisplay={selectedMode === "social" && resolvedSocialHandle ? `@${resolvedSocialHandle}` : null}
      />
    );
  }

  return (
    <SendWizardFrame>
      <Suspense fallback={null}>
        <SendPrefillWatcher onFazerPrefill={applyFazerPrefill} onSocialPrefill={applySocialPrefill} onCryptoPrefill={applyCryptoPrefill} />
      </Suspense>
      {/* Top Header Bar: hidden on standalone /send mode step where all three slots are empty */}
      {inDrawer || onDone || focusedPay || step !== "mode" ? (
        <SendHeaderBar
          left={
            // Left Side: Tactile Back button or spacer
            step === "status" ? (
              <FazerReceiptBrand />
            ) : step !== "mode" && !(focusedPay && step === "amount" && !assetFirst) && !(focusedPay && step === "social-asset") ? (
              <SendBackButton onClick={handleBack} />
            ) : (
              <SendHeaderSpacer />
            )
          }
          center={
            // Centered Step Title or Amount Recipient Pill
            step === "amount" || step === "social-asset" ? (
              selectedMode === "fazer" ? (
                <button
                  type="button"
                  onClick={() => setIsFazerProfileDrawerOpen(true)}
                  className="inline-flex items-center gap-1.5 h-7 pl-1 pr-2.5 rounded-full bg-slate-100/90 dark:bg-slate-800/70 hover:bg-slate-200/80 dark:hover:bg-slate-700/80 border border-border/70 text-[12px] font-medium text-foreground max-w-[210px] truncate shadow-2xs cursor-pointer active:scale-95 transition-all group"
                >
                  <div className="size-4.5 rounded-full overflow-hidden shrink-0 border border-border/70">
                    {selectedFazerUser?.avatar ? (
                      <Image
                        src={selectedFazerUser.avatar}
                        alt=""
                        width={18}
                        height={18}
                        className="size-full object-cover"
                      />
                    ) : (
                      <div className="size-full bg-muted flex items-center justify-center text-[8px] font-bold">
                        {selectedFazerUser?.name?.[0] || "F"}
                      </div>
                    )}
                  </div>
                  <span className="truncate">
                    {selectedFazerUser?.handle || "@user"}
                  </span>
                  <ChevronRight className="size-3 text-muted-foreground group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>
              ) : (
                <SendRecipientPill
                  icon={
                    selectedMode === "social"
                      ? SOCIAL_PLATFORMS.find((p) => p.id === selectedPlatform)?.icon || "/brand/x.svg"
                      : selectedCryptoChain === "solana"
                        ? "/brand/solana.svg"
                        : EVM_CHAINS.find((c) => c.id === selectedCryptoChain)?.icon || "/brand/ethereum.svg"
                  }
                >
                  Paying{" "}
                  {selectedMode === "social"
                    ? socialRecipientDisplay
                    : evmStatus.status === "valid" && evmStatus.ensName
                      ? evmStatus.ensName
                      : `${resolvedCryptoAddress.slice(0, 6)}...${resolvedCryptoAddress.slice(-4)}`}
                </SendRecipientPill>
              )
            ) : step !== "mode" && step !== "status" ? (
              <SendStepTitle>{stepTitle}</SendStepTitle>
            ) : inDrawer && step === "mode" ? (
              <SendStepTitle>Send</SendStepTitle>
            ) : null
          }
          right={
            // Right Spacer or Close Button
            onDone ? <SendCloseButton onClick={onDone} /> : <SendHeaderSpacer />
          }
        />
      ) : null}

      {/* Main Step Body with Smooth Transitions */}
      <div className={sendBodyClass(step === "amount", inDrawer || onAnotherSite || focusedPay)}>
        {step === "social-asset" ? (
          <p className="shrink-0 pb-2 text-center text-[13px] font-medium text-muted-foreground">Select Asset</p>
        ) : null}
        <AnimatePresence mode="popLayout" initial={step === "status"}>
          {/* ========================================================================= */}
          {/* STEP 1: MODE SELECTION (Fazer User vs Social Profile vs Crypto Wallet)   */}
          {/* ========================================================================= */}
          {step === "mode" && (
            <motion.div
              key="step-mode"
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              className="space-y-3 flex flex-col flex-1 min-h-0"
            >
              {disabledPlatformNotice ? (
                <div className="flex items-start gap-2 rounded-2xl border border-border bg-muted/60 px-3.5 py-3 text-left text-[13px] text-foreground">
                  <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="flex-1 leading-snug">{disabledPlatformNotice}</span>
                  <button
                    type="button"
                    aria-label="Dismiss"
                    onClick={() => setDisabledPlatformNotice(null)}
                    className="rounded-full p-0.5 opacity-70 transition-opacity hover:opacity-100"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : null}

              <SendModeGrid>
                {/* Option 0: Fazer User */}
                <SendModeOption
                  label="Fazer User"
                  onClick={() => {
                    setDisabledPlatformNotice(null);
                    setSelectedMode("fazer");
                    setSelectedFazerUser(null);
                    setSelectedCryptoChain(null);
                    setStep("fazer-user");
                  }}
                >
                  <FazerUserModeLogo />
                </SendModeOption>

                {/* Option 1: Social Profile */}
                <SendModeOption
                  label="Social Profile"
                  onClick={() => {
                    setDisabledPlatformNotice(null);
                    setSelectedMode("social");
                    setStep("social-select");
                  }}
                >
                  <SendModeLogos items={SOCIAL_TILE_LOGOS} />
                </SendModeOption>

                {/* Option 2: Crypto Wallet */}
                <SendModeOption
                  label="Crypto Wallet"
                  onClick={() => {
                    setDisabledPlatformNotice(null);
                    setSelectedMode("crypto");
                    if (presetSkipsCryptoPicker) {
                      setSelectedCryptoChain(isMainnetSend ? "base" : initialChain);
                      setStep("crypto-address");
                    } else {
                      setStep("crypto-chain");
                    }
                  }}
                >
                  <SendModeLogos items={CRYPTO_WALLET_TILE_LOGOS} fit="contain" />
                </SendModeOption>
              </SendModeGrid>
            </motion.div>
          )}

          {/* ========================================================================= */}
          {/* STEP 2: FAZER USER SEARCH & SELECTION                                     */}
          {/* ========================================================================= */}
          {step === "fazer-user" && (
            <motion.div
              key="step-fazer-user"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              className="space-y-3.5 pt-1 flex flex-col flex-1 min-h-0"
            >
              {/* Search input with clean porcelain/midnight styling */}
              <div>
                <label className="text-[12.5px] font-medium text-foreground px-1 mb-1.5 block">
                  Search with Fazer ID
                </label>
                <div className="h-12 pl-4 pr-1.5 rounded-full border border-border/80 bg-card flex items-center gap-2.5 focus-within:border-foreground/30 focus-within:ring-2 focus-within:ring-foreground/10 transition-all shadow-2xs">
                  <div className="size-5 rounded-full overflow-hidden shrink-0 flex items-center justify-center">
                    <Image
                      src="/brand/fazer-mark-3d-light.svg"
                      alt="Fazer"
                      width={20}
                      height={20}
                      className="dark:hidden size-full object-contain"
                    />
                    <Image
                      src="/brand/fazer-mark-3d-dark.svg"
                      alt="Fazer"
                      width={20}
                      height={20}
                      className="hidden dark:block size-full object-contain"
                    />
                  </div>
                  <input
                    type="text"
                    value={fazerSearchQuery}
                    onChange={(e) => setFazerSearchQuery(e.target.value)}
                    placeholder="Search by name or @fazer_id..."
                    className="flex-1 bg-transparent text-[14px] font-medium text-foreground placeholder:text-muted-foreground/50 outline-none border-none min-w-0 pr-1"
                  />
                  {fazerSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setFazerSearchQuery("")}
                      aria-label="Clear search"
                      className="text-muted-foreground hover:text-foreground p-1 cursor-pointer shrink-0"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsQrScannerOpen(true)}
                    aria-label="Scan QR code"
                    title="Scan QR code"
                    className="size-9 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/70 dark:hover:bg-accent grid place-items-center transition-colors shrink-0 cursor-pointer active:scale-95"
                  >
                    <QrScanIcon className="size-4.5" />
                  </button>
                </div>
              </div>

              {/* Fazer Users List */}
              <div className="space-y-1.5 flex-1 min-h-0 overflow-y-auto thin-scrollbar pr-0.5 pb-4">
                <div className="text-[11.5px] font-medium text-muted-foreground px-1 py-1">
                  {fazerSearchQuery ? "Matching Fazer Users" : "Recent on Fazer"}
                </div>

                {isSearchingFazerUsers && fazerUsers.length === 0 ? (
                  <div className="space-y-2 pt-1">
                    <Skeleton className="h-16 rounded-[20px]" />
                    <Skeleton className="h-16 rounded-[20px]" />
                    <Skeleton className="h-16 rounded-[20px]" />
                  </div>
                ) : fazerUsers.length === 0 ? (
                  <div className="rounded-[20px] border border-border/70 bg-muted/30 p-5 text-center space-y-1">
                    <p className="text-[13.5px] font-semibold text-foreground">
                      {fazerSearchQuery.trim()
                        ? `No Fazer user found for "${fazerSearchQuery.trim()}"`
                        : "No recent contacts yet"}
                    </p>
                    <p className="text-[12px] text-muted-foreground">
                      Search an exact @fazer_id, or use Social Profile / Crypto Wallet.
                    </p>
                  </div>
                ) : (
                  fazerUsers.map((user) => (
                    <button
                      key={user.id}
                      type="button"
                      onClick={() => {
                        setSelectedFazerUser(user);
                        flow.change({ handle: user.handle });
                        advanceAfterFazerUser();
                      }}
                      className="w-full p-3 rounded-[20px] border border-border/80 bg-card hover:bg-slate-50 dark:hover:bg-slate-900/40 hover:border-border transition-all flex items-center justify-between group cursor-pointer select-none text-left active:scale-[0.99]"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="size-10 rounded-full overflow-hidden shrink-0 border border-border/70 bg-muted">
                          {user.avatar ? (
                            <Image
                              src={user.avatar}
                              alt={user.name}
                              width={40}
                              height={40}
                              className="size-full object-cover"
                            />
                          ) : (
                            <div className="size-full flex items-center justify-center font-bold text-foreground text-[14px]">
                              {user.name[0]}
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[14px] font-semibold text-foreground truncate tracking-tight">
                              {user.name}
                            </span>
                            {user.isVerified && (
                              <BadgeCheck className="size-3.5 fill-[#315cff] text-white shrink-0" />
                            )}
                          </div>
                          <span className="text-[12px] text-muted-foreground fazer-mono truncate block">
                            {user.handle}
                          </span>
                        </div>
                      </div>
                      <ChevronRight className="size-4 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0 ml-2" />
                    </button>
                  ))
                )}
              </div>
            </motion.div>
          )}

          {/* ========================================================================= */}
          {/* STEP 3: FAZER USER SELECT CHAIN                                           */}
          {/* ========================================================================= */}
          {step === "fazer-chain" && isMainnetSend && renderAssetSelector("amount")}
          {step === "fazer-chain" && !isMainnetSend && (
            <motion.div
              key="step-fazer-chain"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              className="space-y-3 flex flex-col flex-1 min-h-0"
            >
              <div className="text-[12px] font-medium text-muted-foreground px-1">
                Select settlement network for payment
              </div>

              {/* Chain Selection List (All supported EVM chains + Solana Devnet with live balance) */}
              <div className="space-y-1.5 flex-1 min-h-0 overflow-y-auto thin-scrollbar pr-0.5 pb-4">
                {[
                  ...EVM_CHAINS,
                  { id: "solana" as const, name: "Solana", subname: "Solana Devnet", icon: "/brand/solana.svg" },
                ].map((chain) => {
                  const chainBal =
                    multiChainBalances[chain.id]?.usdc ??
                    (chain.id === primaryChain && wallet ? Number(wallet.balance) : 0);
                  return (
                    <button
                      key={chain.id}
                      type="button"
                      onClick={() => {
                        setSelectedCryptoChain(chain.id);
                        setStep("amount");
                      }}
                      className="w-full p-3 rounded-[20px] border border-border/80 bg-card hover:bg-slate-50 dark:hover:bg-slate-900/40 hover:border-border transition-all flex items-center justify-between group cursor-pointer select-none text-left active:scale-[0.99]"
                    >
                      <div className="flex items-center gap-3">
                        <Image
                          src={chain.icon}
                          alt={chain.name}
                          width={30}
                          height={30}
                          className="size-7.5 rounded-full shrink-0 shadow-2xs object-cover"
                        />
                        <div className="text-left">
                          <div className="text-[14px] font-semibold text-foreground tracking-[-0.01em]">
                            {chain.name}
                          </div>
                          <div className="text-[11.5px] text-muted-foreground font-normal">
                            {chain.subname}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 ml-2">
                        <span className="text-[12px] font-medium fazer-num text-muted-foreground">
                          {chainBal.toFixed(2)} USDC
                        </span>
                        <ChevronRight className="size-4 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </motion.div>
          )}

          {/* ========================================================================= */}
          {/* STEP 2A: SELECT SOCIAL PLATFORM (5 Platforms)                             */}
          {/* ========================================================================= */}
          {step === "social-select" && (
            <motion.div
              key="step-social-select"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              className="space-y-2 pt-1"
            >
              {SOCIAL_PLATFORMS.map((p) => {
                const disabled = isPlatformTemporarilyDisabled(p.id);
                return (
                  <SocialPlatformOption
                    key={p.id}
                    icon={p.icon}
                    name={p.name}
                    subtitle={p.subtitle}
                    disabled={disabled}
                    onClick={() => {
                      if (disabled) return;
                      setSelectedPlatform(p.id);
                      setTypedHandle("");
                      setCheckedHandle("");
                      flow.change({ platform: p.id, handle: "" });
                      setStep("social-handle");
                    }}
                  />
                );
              })}
            </motion.div>
          )}

          {/* ========================================================================= */}
          {/* STEP 3A: ENTER SOCIAL HANDLE & EXPLICIT CHECK                             */}
          {/* ========================================================================= */}
          {step === "social-handle" && (
            <motion.div
              key="step-social-handle"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              className="space-y-4 pt-1"
            >
              {/* Top Skeleton / Profile Preview */}
              <SocialRecipientCard
                tone={
                  isHandleChecked && isHandleFormatValid && socialLookup.status === "found"
                    ? "found"
                    : isHandleChecked && (!isHandleFormatValid || socialLookup.status === "missing" || socialLookup.status === "unknown")
                      ? "error"
                      : "idle"
                }
              >
                {isHandleChecked && isHandleFormatValid && socialLookup.status === "loading" ? (
                  <div className="flex items-center gap-3.5 animate-pulse">
                    <div className="size-11 rounded-full bg-muted shrink-0" />
                    <div className="space-y-2 flex-1">
                      <div className="h-3.5 w-28 rounded-full bg-muted" />
                      <div className="h-2.5 w-40 rounded-full bg-muted/70" />
                    </div>
                  </div>
                ) : isHandleChecked && !isHandleFormatValid ? (
                  <div className="flex items-center gap-3.5">
                    <div className="size-11 rounded-full bg-muted/70 flex items-center justify-center text-destructive shrink-0">
                      <AlertCircle className="size-5 text-destructive" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[14px] font-sans font-bold text-destructive truncate">
                        Invalid {PLATFORM_INFO[selectedPlatform].name} {PLATFORM_INFO[selectedPlatform].handleWord}
                      </p>
                      <p className="text-[11.5px] font-sans text-destructive font-medium truncate">
                        {PLATFORM_INFO[selectedPlatform].usernameRule}
                      </p>
                    </div>
                  </div>
                ) : isHandleChecked && (socialLookup.status === "missing" || socialLookup.status === "unknown") ? (
                  <div className="flex items-center gap-3.5">
                    <div className="size-11 rounded-full bg-muted/70 flex items-center justify-center text-destructive shrink-0">
                      <AlertCircle className="size-5 text-destructive" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[14px] font-sans font-bold text-destructive truncate">
                        {socialLookup.status === "missing" ? "Account not found" : "Lookup unavailable"}
                      </p>
                      <p className="text-[11.5px] font-sans text-destructive font-medium truncate">
                        {socialLookup.status === "missing"
                          ? selectedPlatform === "telegram"
                            ? notFoundText("telegram", { bot: socialLookup.bot, amount: amount || null })
                            : `No ${SOCIAL_PLATFORMS.find((p) => p.id === selectedPlatform)?.name} account matches ${atHandle(selectedPlatform, cleanTypedHandle)}`
                          : "Check the handle or try again in a moment"}
                      </p>
                    </div>
                  </div>
                ) : isHandleChecked && socialLookup.status === "found" ? (
                  <SocialRecipientFound
                    key={`verified-social-${selectedPlatform}-${cleanTypedHandle}`}
                    avatar={
                      socialLookup.profile.avatarUrl ? (
                        <SocialAvatar
                          src={socialLookup.profile.avatarUrl}
                          fallbackText={socialLookup.profile.name || socialLookup.profile.handle}
                          size={44}
                        />
                      ) : isGoogle ? (
                        <div className="size-full flex items-center justify-center bg-white dark:bg-[#12151c]">
                          <GoogleLogo className="size-6" />
                        </div>
                      ) : (
                        <div className="size-full flex items-center justify-center text-muted-foreground font-semibold text-base bg-muted">
                          {cleanTypedHandle.slice(0, 2).toUpperCase()}
                        </div>
                      )
                    }
                    platformIcon={SOCIAL_PLATFORMS.find((p) => p.id === selectedPlatform)?.icon || "/brand/x.svg"}
                    name={socialLookup.profile.name}
                    onFazer={recipientOnDots}
                    subline={
                      <>
                        {isGoogle ? socialLookup.profile.handle : isNumericAccountId(selectedPlatform, socialLookup.profile.handle) ? socialLookup.profile.handle : `@${socialLookup.profile.handle}`} · {SOCIAL_PLATFORMS.find((p) => p.id === selectedPlatform)?.name}
                      </>
                    }
                  >
                    {secondaryBlockedSocial || primaryBlockedSocial ? (
                      <div className="rounded-xl bg-muted/60 px-3 py-2 text-center text-[11.5px] text-muted-foreground">
                        {secondaryBlockedSocial
                          ? "Direct send only - send this stock to a 0x address or a Fazer Verified user."
                          : "This stock can't be sent to an unlinked account yet - send it to a 0x address or a Fazer Verified user."}
                      </div>
                    ) : isUsernameBound ? (
                      <div className="flex items-start gap-2 rounded-xl bg-muted/60 px-3 py-2 text-[11.5px] text-muted-foreground">
                        <span>
                          @{socialLookup.profile.handle} isn&apos;t on Fazer yet. To protect against
                          username squatting this payment will be private, password-protected, and
                          refundable after 24 hours. Share the password with them directly.
                        </span>
                      </div>
                    ) : socialLookup.profile.unverified ? (
                      <div className="flex items-start gap-2 rounded-xl bg-muted/60 px-3 py-2 text-[11.5px] text-muted-foreground">
                        <Info className="size-3.5 mt-0.5 shrink-0" />
                        <span>
                          Telegram ID #{socialLookup.profile.handle} hasn&apos;t connected with the
                          Fazer bot yet, please double-check the numeric ID before sending.
                        </span>
                      </div>
                    ) : null}
                  </SocialRecipientFound>
                ) : (
                  /* Empty Skeleton Body */
                  <SocialRecipientSkeleton />
                )}
              </SocialRecipientCard>

              {isHandleChecked && socialLookup.status === "found" && recipientOnDots ? (
                <p className="px-1 text-center text-[11.5px] sm:text-[12px] text-muted-foreground leading-relaxed">
                  Already on Fazer - funds go directly to their Fazer wallet, irreversible once sent.
                </p>
              ) : null}

              {/* Handle input */}
              <RecipientHandleField
                label={isGoogle ? "Google Email Address" : "Recipient Identity"}
                prefix={isGoogle ? <GoogleLogo className="size-4 shrink-0" /> : isNumericIdPlatform ? null : <RecipientAtPrefix />}
                inputProps={{
                  type: isGoogle ? "email" : "text",
                  value: typedHandle,
                  onChange: (e) => {
                    const val = isGoogle || isNumericIdPlatform ? e.target.value.trim() : e.target.value.replace(/^@/, "");
                    setTypedHandle(val);
                    setCheckedHandle("");
                    flow.change({ handle: cleanUsername(selectedPlatform, val) });
                  },
                  onKeyDown: (e) => {
                    if (e.key === "Enter" && cleanTypedHandle) {
                      e.preventDefault();
                      setCheckedHandle(cleanTypedHandle);
                      if (HANDLE_PATTERNS[selectedPlatform].test(cleanTypedHandle)) {
                        flow.checkRecipient(cleanTypedHandle);
                      }
                    }
                  },
                  placeholder: SOCIAL_PLATFORMS.find((p) => p.id === selectedPlatform)?.placeholder || "Enter handle",
                  autoFocus: true,
                }}
                onClear={() => {
                  setTypedHandle("");
                  setCheckedHandle("");
                  flow.change({ handle: "" });
                }}
                checkReady={Boolean(cleanTypedHandle)}
                checkDisabled={!cleanTypedHandle || (isHandleFormatValid && socialLookup.status === "loading")}
                checkLabel={isHandleFormatValid && socialLookup.status === "loading" ? "Checking…" : "Check"}
                onCheck={() => {
                  if (cleanTypedHandle) {
                    setCheckedHandle(cleanTypedHandle);
                    if (HANDLE_PATTERNS[selectedPlatform].test(cleanTypedHandle)) {
                      flow.checkRecipient(cleanTypedHandle);
                    }
                  }
                }}
              >
                {selectedPlatform === "discord" && (
                  <button
                    type="button"
                    onClick={() => setIsDiscordGuideOpen(true)}
                    className="mt-2.5 mx-auto flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground/80 hover:text-foreground transition-colors cursor-pointer"
                  >
                    <Info className="size-3.5" />
                    How to find Discord ID
                    <ChevronDown className="size-3.5" />
                  </button>
                )}
              </RecipientHandleField>
            </motion.div>
          )}

          {/* ========================================================================= */}
          {/* STEP 2B: SELECT CRYPTO CHAIN (Ethereum Accordion vs Solana)               */}
          {/* ========================================================================= */}
          {/* Prefilled social/email recipients on mainnet pick the asset before the keypad. */}
          {step === "social-asset" && renderAssetSelector("amount")}

          {step === "crypto-chain" && isMainnetSend && renderAssetSelector("crypto-address")}
          {step === "crypto-chain" && !isMainnetSend && (
            <motion.div
              key="step-crypto-chain"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              className="space-y-3 pt-1"
            >
              {/* Option 1: Ethereum Chain (Expandable) */}
              <div className="rounded-[22px] sm:rounded-[24px] bg-card border border-border/80 overflow-hidden transition-all shadow-xs">
                <button
                  type="button"
                  onClick={() => setIsEthereumExpanded(!isEthereumExpanded)}
                  className="w-full p-4 flex items-center justify-between hover:bg-slate-50 dark:hover:bg-slate-900/40 transition-colors cursor-pointer select-none"
                >
                  <div className="flex items-center gap-3.5">
                    <Image
                      src="/brand/ethereum.svg"
                      alt="Ethereum"
                      width={36}
                      height={36}
                      className="size-9 rounded-full shrink-0 shadow-xs object-cover"
                    />
                    <div className="text-left">
                      <div className="text-[15px] font-semibold text-foreground tracking-[-0.01em]">
                        Ethereum Chain
                      </div>
                      <div className="text-[12px] text-muted-foreground font-normal">
                        Select an EVM compatible network
                      </div>
                    </div>
                  </div>
                  <ChevronDown className={cn("size-4 text-muted-foreground/70 transition-transform duration-200", isEthereumExpanded && "rotate-180")} />
                </button>

                {/* Expanded EVM Chains List */}
                <AnimatePresence>
                  {isEthereumExpanded && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="border-t fazer-hairline bg-slate-50/60 dark:bg-secondary/50 p-2 space-y-1 max-h-52 overflow-y-auto thin-scrollbar"
                    >
                      {EVM_CHAINS.map((chain) => (
                        <button
                          key={chain.id}
                          type="button"
                          onClick={() => {
                            setSelectedCryptoChain(chain.id);
                            setCheckedAddress("");
                            setStep("crypto-address");
                          }}
                          className="w-full p-2.5 rounded-[16px] hover:bg-card border border-transparent hover:border-border/60 flex items-center justify-between transition-all cursor-pointer group"
                        >
                          <div className="flex items-center gap-3">
                            <Image
                              src={chain.icon}
                              alt={chain.name}
                              width={28}
                              height={28}
                              className="size-7 rounded-full shrink-0 shadow-2xs object-cover"
                            />
                            <div className="text-left">
                              <div className="text-[14px] font-semibold text-foreground tracking-[-0.01em]">
                                {chain.name}
                              </div>
                              <div className="text-[11.5px] text-muted-foreground font-normal">
                                {chain.subname}
                              </div>
                            </div>
                          </div>
                          <ChevronRight className="size-3.5 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all" />
                        </button>
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* Option 2: Solana Chain */}
              <button
                type="button"
                onClick={() => {
                  setSelectedCryptoChain("solana");
                  setCheckedAddress("");
                  setStep("crypto-address");
                }}
                className="w-full p-4 rounded-[22px] sm:rounded-[24px] bg-card hover:bg-slate-50 dark:hover:bg-slate-900/40 border border-border/80 hover:border-border active:scale-[0.99] transition-all flex items-center justify-between group cursor-pointer select-none shadow-xs"
              >
                <div className="flex items-center gap-3.5">
                  <Image
                    src="/brand/solana.svg"
                    alt="Solana"
                    width={36}
                    height={36}
                    className="size-9 shrink-0 object-contain"
                  />
                  <div className="text-left">
                    <div className="text-[15px] font-semibold text-foreground tracking-[-0.01em]">
                      Solana Chain
                    </div>
                    <div className="text-[12px] text-muted-foreground font-normal">
                      Direct SPL Transfer
                    </div>
                  </div>
                </div>
                <ChevronRight className="size-4 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
              </button>
            </motion.div>
          )}

          {/* ========================================================================= */}
          {/* STEP 3B: ENTER WALLET ADDRESS & ENS / PROFILE                             */}
          {/* ========================================================================= */}
          {step === "crypto-address" && (
            <motion.div
              key="step-crypto-address"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              className="space-y-4 pt-1"
            >
              {/* Top Skeleton / Verified Profile Preview */}
              <div
                className={cn(
                  "rounded-[22px] p-4 transition-all duration-300",
                  isAddressChecked && evmStatus.status === "valid"
                    ? "bg-card border border-black/[0.08] dark:border-white/[0.08] shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
                    : isAddressChecked && evmStatus.status === "invalid"
                      ? "bg-card border border-destructive/25 shadow-2xs"
                      : "bg-slate-50/70 dark:bg-secondary border border-border/70 shadow-2xs",
                )}
              >
                {isAddressChecked && (evmStatus.status === "valid" || evmStatus.status === "invalid") ? (
                  <motion.div
                    key={`verified-card-${resolvedCryptoAddress}-${evmStatus.status}`}
                    initial={{ opacity: 0, y: 2 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, ease: "easeOut" }}
                    className="flex items-center gap-3.5"
                  >
                    <div className="relative size-11 shrink-0">
                      <div
                        className={cn(
                          "size-11 rounded-full flex items-center justify-center overflow-hidden transition-colors",
                          evmStatus.status === "valid"
                            ? "bg-muted/60"
                            : "bg-muted/70 text-destructive",
                        )}
                      >
                        {evmStatus.status === "valid" ? (
                          evmStatus.ensAvatar ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={evmStatus.ensAvatar}
                              alt={evmStatus.ensName ?? "ENS Avatar"}
                              className="size-full rounded-full object-cover"
                            />
                          ) : (
                            <Image
                              src={addressPetAvatar(resolvedCryptoAddress)}
                              alt=""
                              width={44}
                              height={44}
                              className="size-full rounded-full object-cover"
                            />
                          )
                        ) : (
                          <AlertCircle className="size-5 text-destructive" aria-hidden="true" />
                        )}
                      </div>
                      {evmStatus.status === "valid" ? (
                        <Image
                          src={
                            selectedCryptoChain === "solana"
                              ? "/brand/solana.svg"
                              : EVM_CHAINS.find((c) => c.id === selectedCryptoChain)?.icon || "/brand/ethereum.svg"
                          }
                          alt=""
                          width={18}
                          height={18}
                          className="absolute -bottom-0.5 -right-0.5 size-[18px] rounded-full ring-2 ring-card object-contain"
                        />
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[14px] font-sans fazer-num font-bold text-foreground truncate">
                          {evmStatus.status === "valid" && evmStatus.ensName
                            ? evmStatus.ensName
                            : `${resolvedCryptoAddress.slice(0, 6)}...${resolvedCryptoAddress.slice(-4)}`}
                        </span>
                        {evmStatus.status === "valid" ? (
                          <BadgeCheck
                            className="size-4 fill-[#315cff] text-white shrink-0"
                            aria-label="Verified"
                          />
                        ) : null}
                      </div>
                      <div
                        className={cn(
                          "text-[11.5px] font-sans fazer-num truncate",
                          evmStatus.status === "invalid"
                            ? "text-destructive font-medium"
                            : "text-muted-foreground",
                        )}
                      >
                        {evmStatus.status === "invalid" ? evmStatus.error : resolvedCryptoAddress}
                      </div>
                    </div>
                  </motion.div>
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

              {/* Address Input */}
              <div>
                <label className="text-[12.5px] font-medium text-foreground px-1 mb-1.5 block">
                  Wallet Address
                </label>
                <div className="h-12 pl-4 pr-1.5 rounded-full border border-border/80 bg-card flex items-center gap-2.5 focus-within:border-foreground/30 focus-within:ring-2 focus-within:ring-foreground/10 transition-all shadow-2xs">
                  <Image
                    src={
                      selectedCryptoChain === "solana"
                        ? "/brand/solana.svg"
                        : EVM_CHAINS.find((c) => c.id === selectedCryptoChain)?.icon || "/brand/ethereum.svg"
                    }
                    alt=""
                    width={20}
                    height={20}
                    className="size-5 shrink-0 object-contain"
                  />
                  <input
                    type="text"
                    value={typedAddress}
                    onChange={(e) => {
                      const val = e.target.value.trim();
                      setTypedAddress(val);
                      setCheckedAddress("");
                      flow.change({ handle: val });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && cleanTypedAddress) {
                        e.preventDefault();
                        setCheckedAddress(cleanTypedAddress);
                      }
                    }}
                    placeholder={selectedCryptoChain === "solana" ? "Enter Solana address" : "Enter 0x... address or .eth"}
                    className="flex-1 bg-transparent text-[13.5px] fazer-mono font-medium text-foreground placeholder:text-muted-foreground/50 outline-none border-none min-w-0 pr-1"
                    autoFocus
                  />
                  {typedAddress && (
                    <button
                      type="button"
                      onClick={() => {
                        setTypedAddress("");
                        setCheckedAddress("");
                        flow.change({ handle: "" });
                      }}
                      aria-label="Clear address"
                      className="text-muted-foreground hover:text-foreground p-1 cursor-pointer shrink-0"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsQrScannerOpen(true)}
                    aria-label="Scan QR code"
                    title="Scan QR code"
                    className="size-8.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/70 dark:hover:bg-accent grid place-items-center transition-colors shrink-0 cursor-pointer active:scale-95"
                  >
                    <QrScanIcon className="size-4" />
                  </button>
                  <button
                    type="button"
                    disabled={!cleanTypedAddress || evmStatus.status === "loading"}
                    onClick={() => {
                      if (cleanTypedAddress) {
                        setCheckedAddress(cleanTypedAddress);
                      }
                    }}
                    className={cn(
                      "h-9 px-4 rounded-full text-[13px] font-semibold tracking-tight transition-all shrink-0 select-none flex items-center justify-center gap-1.5",
                      !cleanTypedAddress
                        ? "bg-muted/60 text-muted-foreground/50 border border-border/50 cursor-not-allowed"
                        : "bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] active:scale-95 cursor-pointer backdrop-blur-md",
                    )}
                  >
                    {evmStatus.status === "loading" ? "Checking…" : "Check"}
                  </button>
                </div>
              </div>
            </motion.div>
          )}

          {/* ========================================================================= */}
          {/* STEP 4: TOKEN SELECTION & AMOUNT (Modern Pro Keypad Layout)                */}
          {/* ========================================================================= */}
          {step === "amount" && (
            <motion.div
              key="step-amount"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              className="space-y-0 pt-0.5 text-center flex flex-col items-center w-full flex-1 justify-between"
            >
              <div className="flex flex-col items-center justify-center w-full my-auto py-4 sm:py-5">
                {prefilledFromLink ? (
                  <p
                    role="status"
                    className="mb-2 inline-flex max-w-full items-center rounded-full border border-border/80 bg-card px-3 py-1 text-[11.5px] font-medium text-muted-foreground truncate"
                  >
                    Pre-filled from link - verify recipient and amount
                  </p>
                ) : null}
                {/* 1. Big Amount Input */}
                <SendAmountDisplay amount={amount} isOverBalance={isOverBalance} />

                {/* 2. Token Pill with Overlaid Chain Badge */}
                <div className="relative inline-block mt-4">
                  <SendTokenPill
                    onClick={() => setIsTokenDropdownOpen(!isTokenDropdownOpen)}
                    tokenIcon={selectedAssetIcon}
                    chainIcon={
                      isMainnetSend
                        ? "/brand/base.svg"
                        : selectedMode === "crypto" && selectedCryptoChain === "solana"
                        ? "/brand/solana.svg"
                        : selectedMode === "crypto"
                          ? EVM_CHAINS.find((c) => c.id === selectedCryptoChain)?.icon || "/brand/arc.svg"
                          : "/brand/arc.svg"
                    }
                  >
                    <span aria-busy={balanceSlot === "loading"}>
                      {balanceSlot === "locked" ? (
                        <span className="font-semibold text-muted-foreground">Locked</span>
                      ) : (
                        <>
                          {bareTickerOf(selectedToken)}:{" "}
                          {balanceSlot === "ready" ? (
                            <strong className="font-semibold fazer-num text-foreground">{formattedBalance}</strong>
                          ) : balanceSlot === "loading" ? (
                            <Skeleton className="inline-block h-3.5 w-12 rounded-full align-middle" />
                          ) : (
                            <span className="font-semibold text-muted-foreground">--</span>
                          )}
                        </>
                      )}
                    </span>
                    {/* A 423/401 is the App Lock doing its job inside the embedded frame, never a
                        sync failure a refresh could fix - the pill stays quiet for it. */}
                    {remote.status === "failed" && remote.error?.status !== 423 && remote.error?.status !== 401 ? (
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label="Refresh balance"
                        title="Refresh balance"
                        onClick={(event) => {
                          event.stopPropagation();
                          reloadWallet?.();
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            event.stopPropagation();
                            reloadWallet?.();
                          }
                        }}
                        className="ml-0.5 inline-flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                      >
                        <RotateCw className="size-3" />
                      </span>
                    ) : null}
                  </SendTokenPill>

                  {isTokenDropdownOpen && isMainnetSend && (
                    <div className="absolute top-11 left-1/2 -translate-x-1/2 z-30 w-56 max-h-72 overflow-y-auto thin-scrollbar rounded-[22px] bg-card border border-border/80 dark:border-white/15 shadow-xl p-1.5 space-y-0.5">
                      {/* Social sends take any live Base asset; the framed verify-intent
                          overlay lists only assets with a positive balance (USDC survives
                          as the fallback when everything is zero); wallets USDC or ETH. */}
                      {(selectedMode === "social" && (onAnotherSite || focusedPay) ? heldAssetOptions(assetOptionsForMode) : assetOptionsForMode).map((asset) => (
                        <button
                          key={asset.symbol}
                          type="button"
                          onClick={() => {
                            if (asset.symbol !== selectedToken) {
                              setAmount("");
                              flow.change({ amount: "" });
                            }
                            setSelectedToken(asset.symbol);
                            setIsTokenDropdownOpen(false);
                          }}
                          className={cn(
                            "w-full px-2.5 py-2 rounded-[16px] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer",
                            selectedToken === asset.symbol ? "bg-muted text-foreground" : "hover:bg-muted/50 text-muted-foreground",
                          )}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Image src={asset.icon} alt="" width={24} height={24} unoptimized className="size-6 rounded-full shrink-0 object-cover" />
                            <div className="min-w-0">
                              <div className="text-[12.5px] font-semibold text-foreground leading-tight">{bareTickerOf(asset.symbol)}</div>
                              <div className="text-[10.5px] text-muted-foreground truncate leading-tight">{asset.name}</div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className="text-[11px] font-medium fazer-num text-muted-foreground">
                              {asset.symbol === "USDC" ? asset.balance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : formatStockAmount(asset.balance)}
                            </span>
                            {selectedToken === asset.symbol ? <Check className="size-3 text-foreground stroke-[2.5]" /> : null}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                  {isTokenDropdownOpen && !isMainnetSend && (
                    <div className="absolute top-11 left-1/2 -translate-x-1/2 z-30 w-40 rounded-[22px] bg-card border border-border/80 dark:border-white/15 shadow-xl p-1.5 space-y-0.5">
                      {TOKENS.map((t) => {
                        const isUnsupported = t.symbol === "EURC";
                        return (
                          <button
                            key={t.symbol}
                            type="button"
                            disabled={isUnsupported}
                            onClick={() => {
                              if (isUnsupported) return;
                              setSelectedToken(t.symbol);
                              setIsTokenDropdownOpen(false);
                            }}
                            className={cn(
                              "w-full px-2.5 py-2 rounded-[16px] flex items-center justify-between text-[12.5px] font-semibold transition-colors",
                              isUnsupported
                                ? "opacity-50 cursor-not-allowed text-muted-foreground"
                                : selectedToken === t.symbol
                                  ? "bg-muted text-foreground cursor-pointer"
                                  : "hover:bg-muted/50 text-muted-foreground cursor-pointer",
                            )}
                          >
                            <div className="flex items-center gap-1.5">
                              <Image src={t.icon} alt="" width={16} height={16} className="size-4 rounded-full" />
                              <span>{t.symbol}</span>
                            </div>
                            {isUnsupported ? (
                              <span className="text-[10px] font-medium text-muted-foreground">Soon</span>
                            ) : selectedToken === t.symbol ? (
                              <Check className="size-3 text-foreground stroke-[2.5]" />
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {focusedPay && recipientPending ? (
                <div role="status" className="flex items-center justify-center gap-2 text-center text-[12px] text-muted-foreground">
                  <span>
                    {socialLookup.status === "loading"
                      ? "Verifying recipient..."
                      : socialLookup.status === "missing"
                        ? `${PLATFORM_NAMES[selectedPlatform]} account not found`
                        : "Recipient verification unavailable."}
                  </span>
                  {socialLookup.status === "unknown" ? (
                    <button
                      type="button"
                      onClick={() => setRecipientRetryNonce((n) => n + 1)}
                      className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-muted/60 px-2.5 py-0.5 text-[11.5px] font-semibold text-foreground transition-colors hover:bg-muted active:scale-95 cursor-pointer"
                    >
                      <RotateCw className="size-3" aria-hidden="true" />
                      <span>Retry</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
              {/* The asset is picked on this step, so the direct-only state explains itself
                  here - the recipient-card note on the handle step only covers swipe-prefilled
                  flows where the asset was chosen before the recipient. */}
              {secondaryBlockedSocial || primaryBlockedSocial ? (
                <div className="rounded-xl bg-muted/60 px-3 py-2 text-center text-[11.5px] text-muted-foreground mx-1 mb-2">
                  {secondaryBlockedSocial
                    ? "Direct send only - send this stock to a 0x address or a Fazer Verified user."
                    : "This stock can't be sent to an unlinked account yet - send it to a 0x address or a Fazer Verified user."}
                </div>
              ) : null}
              {/* Unified Input Pad: Shared Percentage Pills + Numeric Keypad */}
              <NumericKeypad
                value={amount}
                onChange={(next) => {
                  setAmount(next);
                  flow.change({ amount: next });
                }}
                balance={overlayLocked ? 0 : Number(balance)}
                balanceUnits={overlayLocked ? 0n : exactBalanceUnits}
                decimals={selectedAssetDecimals}
                keyboardActive={step === "amount"}
                disabled={overlayLocked}
                className="mt-auto pt-2"
              />
            </motion.div>
          )}

          {/* ========================================================================= */}
          {/* STEP 4: PAYMENT PROTECTION (X Reply, Password, Private, Expiry)           */}
          {/* ========================================================================= */}
          {step === "protection" && (
            <motion.div
              key="step-protection"
              initial={{ opacity: 0, x: 14 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -14 }}
              transition={{ duration: 0.18 }}
              className="space-y-2.5 pt-1"
            >
              <div className="rounded-[22px] bg-card border border-border/80 p-3 sm:p-3.5 space-y-2 shadow-xs dark:bg-transparent dark:border-transparent dark:p-0 sm:dark:p-0 dark:space-y-3 dark:shadow-none">
                {/* 1. Claim with X Reply (Visible if X selected) */}
                {selectedMode === "social" && selectedPlatform === "x" && (
                  <div
                    className={cn(
                      "rounded-[18px] border border-border/70 bg-slate-50/70 dark:bg-secondary p-3 transition-all",
                      effectivePasswordProtected && "opacity-50"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          setOpenProtectionSection(
                            openProtectionSection === "x-reply" ? null : "x-reply"
                          )
                        }
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
                      >
                        <div className="size-7 rounded-full bg-muted/80 grid place-items-center shrink-0">
                          <MessageCircleReply className="size-3.5 text-foreground" />
                        </div>
                        <span className="text-[13.5px] font-semibold text-foreground tracking-tight">
                          Claim with X Reply
                        </span>
                        <ChevronDown
                          className={cn(
                            "size-3.5 text-muted-foreground transition-transform duration-200",
                            openProtectionSection === "x-reply" && "rotate-180"
                          )}
                        />
                      </button>

                      {/* Toggle */}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={replyClaim}
                        disabled={effectivePasswordProtected || effectivePrivatePayment || replyClaimBelowMin}
                        onClick={() => {
                          if (effectivePasswordProtected || effectivePrivatePayment || replyClaimBelowMin) return;
                          const next = !replyClaim;
                          setReplyClaim(next);
                          flow.change({ replyClaim: next });
                        }}
                        className={cn(
                          "relative w-9.5 h-5 rounded-full transition-colors shrink-0 p-0.5",
                          effectivePasswordProtected || effectivePrivatePayment || replyClaimBelowMin
                            ? "bg-muted-foreground/20 cursor-not-allowed"
                            : replyClaim
                              ? "bg-primary cursor-pointer"
                              : "bg-muted-foreground/30 cursor-pointer"
                        )}
                      >
                        <div
                          className={cn(
                            "size-4 rounded-full bg-white shadow-xs transition-transform",
                            replyClaim ? "translate-x-4.5" : "translate-x-0"
                          )}
                        />
                      </button>
                    </div>

                    {replyClaimBelowMin && !effectivePasswordProtected && !effectivePrivatePayment && (
                      <p className="mt-1.5 text-[11.5px] text-muted-foreground">
                        Available for payments worth $5 or more
                      </p>
                    )}

                    <AnimatePresence>
                      {openProtectionSection === "x-reply" && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          className="pt-2 text-[11.5px] text-muted-foreground leading-relaxed border-t fazer-hairline mt-2"
                        >
                          {effectivePasswordProtected ? (
                            <span className="text-primary font-medium">
                              Not available with password protection. Disable password protection to enable X reply claiming.
                            </span>
                          ) : (
                            <>Recipient claims on X with <span className="font-semibold text-foreground fazer-mono">@usefazer claim #code &lt;address&gt;</span>.</>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                )}

                {/* 2. Password Protection */}
                <div className="rounded-[18px] border border-border/70 bg-slate-50/70 dark:bg-secondary p-3 transition-all">
                  <div className="flex items-center justify-between gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenProtectionSection(
                          openProtectionSection === "password" ? null : "password"
                        )
                      }
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
                    >
                      <div className="size-7 rounded-full bg-muted/80 grid place-items-center shrink-0">
                        <KeyRound className="size-3.5 text-foreground" />
                      </div>
                      <span className="text-[13.5px] font-semibold text-foreground tracking-tight">
                        Password Protection
                      </span>
                      <ChevronDown
                        className={cn(
                          "size-3.5 text-muted-foreground transition-transform duration-200",
                          openProtectionSection === "password" && "rotate-180"
                        )}
                      />
                    </button>

                    {/* Toggle */}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={effectivePasswordProtected}
                      disabled={isUsernameBound}
                      onClick={() => {
                        if (isUsernameBound) return;
                        const next = !isPasswordProtected;
                        setIsPasswordProtected(next);
                        if (next) {
                          setOpenProtectionSection("password");
                          // Mutually exclusive: password protection disables X reply claiming
                          setReplyClaim(false);
                          flow.change({ replyClaim: false });
                        }
                      }}
                      className={cn(
                        "relative w-9.5 h-5 rounded-full transition-colors cursor-pointer shrink-0 p-0.5 disabled:cursor-not-allowed",
                        effectivePasswordProtected ? "bg-primary" : "bg-muted-foreground/30"
                      )}
                    >
                      <div
                        className={cn(
                          "size-4 rounded-full bg-white shadow-xs transition-transform",
                          effectivePasswordProtected ? "translate-x-4.5" : "translate-x-0"
                        )}
                      />
                    </button>
                  </div>

                  <AnimatePresence>
                    {(openProtectionSection === "password" || effectivePasswordProtected) && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        className="pt-2.5 space-y-2 border-t fazer-hairline mt-2"
                      >
                        <p className="text-[11.5px] text-muted-foreground leading-relaxed">
                          Recipient must enter this secret password before submitting their payout address.
                          {replyClaim && (
                            <span className="text-primary block font-medium mt-1">
                              Enabling password protection automatically disables Claim by X Reply.
                            </span>
                          )}
                        </p>
                        {effectivePasswordProtected && (
                          <div className="space-y-2 pt-1">
                            {/* 1st Box: Enter Password */}
                            <div className="relative">
                              <input
                                type={showPassword ? "text" : "password"}
                                value={protectionPassword}
                                onChange={(e) => setProtectionPassword(e.target.value)}
                                placeholder="Enter password (min 8 characters)"
                                maxLength={32}
                                className={cn(
                                  "w-full h-9.5 pl-3 pr-11 rounded-xl bg-secondary text-[13px] text-foreground fazer-mono placeholder:text-muted-foreground/50 outline-none transition-all",
                                  protectionPassword.length === 0
                                    ? "border border-border/80 dark:border-white/[0.08] focus:border-primary focus:ring-1 focus:ring-primary/20 dark:focus:border-primary/70 dark:focus:ring-[3px] dark:focus:ring-primary/15"
                                    : protectionPassword.length < 8
                                      ? "border border-destructive focus:border-destructive focus:ring-1 focus:ring-destructive/20"
                                      : "border border-success/80 focus:border-success focus:ring-1 focus:ring-success/20"
                                )}
                              />
                              <button
                                type="button"
                                onClick={() => setShowPassword(!showPassword)}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors p-1 cursor-pointer"
                                aria-label={showPassword ? "Hide password" : "Show password"}
                              >
                                {showPassword ? (
                                  <EyeOff className="size-3.5" />
                                ) : (
                                  <Eye className="size-3.5" />
                                )}
                              </button>
                            </div>

                            {/* 2nd Box: Re-enter Password */}
                            <div className="relative">
                              <input
                                type={showConfirmPassword ? "text" : "password"}
                                value={confirmPassword}
                                onChange={(e) => setConfirmPassword(e.target.value)}
                                placeholder="Re-enter password"
                                maxLength={32}
                                className={cn(
                                  "w-full h-9.5 pl-3 pr-11 rounded-xl bg-secondary text-[13px] text-foreground fazer-mono placeholder:text-muted-foreground/50 outline-none transition-all",
                                  confirmPassword.length === 0
                                    ? "border border-border/80 dark:border-white/[0.08] focus:border-primary focus:ring-1 focus:ring-primary/20 dark:focus:border-primary/70 dark:focus:ring-[3px] dark:focus:ring-primary/15"
                                    : confirmPassword !== protectionPassword
                                      ? "border border-destructive focus:border-destructive focus:ring-1 focus:ring-destructive/20"
                                      : "border border-success/80 focus:border-success focus:ring-1 focus:ring-success/20"
                                )}
                              />
                              <button
                                type="button"
                                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors p-1 cursor-pointer"
                                aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                              >
                                {showConfirmPassword ? (
                                  <EyeOff className="size-3.5" />
                                ) : (
                                  <Eye className="size-3.5" />
                                )}
                              </button>
                            </div>

                            {/* Validation Feedback */}
                            {protectionPassword.length > 0 && protectionPassword.length < 8 && (
                              <p className="text-[11px] text-destructive font-medium px-1">
                                Password must be at least 8 characters ({protectionPassword.length}/8)
                              </p>
                            )}
                            {protectionPassword.length >= 8 && confirmPassword.length > 0 && confirmPassword !== protectionPassword && (
                              <p className="text-[11px] text-destructive font-medium px-1">
                                Passwords do not match
                              </p>
                            )}
                            {protectionPassword.length >= 8 && confirmPassword === protectionPassword && (
                              <p className="text-[11px] text-success font-medium px-1 flex items-center gap-1">
                                <Check className="size-3 stroke-[2.5]" />
                                Password confirmed
                              </p>
                            )}
                          </div>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {/* 3. Private Payment Mode */}
                <div className="rounded-[18px] border border-border/70 bg-slate-50/70 dark:bg-secondary p-3 transition-all">
                  <div className="flex items-center justify-between gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenProtectionSection(
                          openProtectionSection === "private" ? null : "private"
                        )
                      }
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
                    >
                      <div className="size-7 rounded-full bg-muted/80 grid place-items-center shrink-0">
                        <EyeOff className="size-3.5 text-foreground" />
                      </div>
                      <span className="text-[13.5px] font-semibold text-foreground tracking-tight">
                        Private Payment
                      </span>
                      <ChevronDown
                        className={cn(
                          "size-3.5 text-muted-foreground transition-transform duration-200",
                          openProtectionSection === "private" && "rotate-180"
                        )}
                      />
                    </button>

                    {/* Toggle */}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={effectivePrivatePayment}
                      disabled={isUsernameBound}
                      onClick={() => {
                        if (isUsernameBound) return;
                        const next = !isPrivatePayment;
                        setIsPrivatePayment(next);
                        if (next) {
                          setReplyClaim(false);
                          flow.change({ replyClaim: false });
                        }
                      }}
                      className={cn(
                        "relative w-9.5 h-5 rounded-full transition-colors cursor-pointer shrink-0 p-0.5 disabled:cursor-not-allowed",
                        effectivePrivatePayment ? "bg-primary" : "bg-muted-foreground/30"
                      )}
                    >
                      <div
                        className={cn(
                          "size-4 rounded-full bg-white shadow-xs transition-transform",
                          effectivePrivatePayment ? "translate-x-4.5" : "translate-x-0"
                        )}
                      />
                    </button>
                  </div>

                  {selectedPlatform === "x" && (
                    <p className="text-[11px] text-muted-foreground mt-1.5 leading-snug">
                      Visible on X profile unless Private Mode is on.
                    </p>
                  )}

                  <AnimatePresence>
                    {openProtectionSection === "private" && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        className="pt-2 text-[11.5px] text-muted-foreground leading-relaxed border-t fazer-hairline mt-2"
                      >
                        Hidden from public search and X profiles.
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {/* 4. Expiry Time */}
                <div className="rounded-[18px] border border-border/70 bg-slate-50/70 dark:bg-secondary p-3 transition-all">
                  <div className="flex items-center justify-between gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenProtectionSection(
                          openProtectionSection === "expiry" ? null : "expiry"
                        )
                      }
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
                    >
                      <div className="size-7 rounded-full bg-muted/80 grid place-items-center shrink-0">
                        <Clock className="size-3.5 text-foreground" />
                      </div>
                      <span className="text-[13.5px] font-semibold text-foreground tracking-tight">
                        Expiry Time
                      </span>
                      <ChevronDown
                        className={cn(
                          "size-3.5 text-muted-foreground transition-transform duration-200",
                          openProtectionSection === "expiry" && "rotate-180"
                        )}
                      />
                    </button>

                    {/* Pill / Value Selector */}
                    <div className="relative">
                      <button
                        type="button"
                        disabled={isUsernameBound}
                        onClick={() => setIsExpiryDropdownOpen(!isExpiryDropdownOpen)}
                        className="h-7 px-2.5 rounded-full bg-card dark:bg-accent border border-border/80 text-[12px] font-semibold text-foreground flex items-center gap-1.5 shadow-2xs hover:bg-muted/50 dark:hover:bg-accent/80 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        <span>{effectiveExpiryHours === 24 ? "24 hrs" : `${effectiveExpiryHours / 24} days`}</span>
                        {isUsernameBound ? null : <ChevronDown className="size-3 text-muted-foreground" />}
                      </button>

                      {isExpiryDropdownOpen && (
                        <div className="absolute right-0 bottom-full mb-2 z-30 w-36 rounded-[28px] bg-card border border-border shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)] p-2 space-y-1 select-none">
                          {[
                            { label: "24 hrs", val: 24 },
                            { label: "3 days", val: 72 },
                            { label: "7 days", val: 168 },
                            { label: "14 days", val: 336 },
                          ].map((opt) => (
                            <button
                              key={opt.val}
                              type="button"
                              onClick={() => {
                                setExpiryHours(opt.val);
                                setIsExpiryDropdownOpen(false);
                              }}
                              className={cn(
                                "w-full px-3.5 py-2.5 rounded-[18px] text-left text-[12.5px] font-semibold transition-colors cursor-pointer flex items-center justify-between",
                                expiryHours === opt.val
                                  ? "bg-muted text-foreground"
                                  : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                              )}
                            >
                              <span>{opt.label}</span>
                              {expiryHours === opt.val && <Check className="size-3.5 text-primary" />}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <AnimatePresence>
                    {openProtectionSection === "expiry" && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        className="pt-2 text-[11.5px] text-muted-foreground leading-relaxed border-t fazer-hairline mt-2"
                      >
                        Unclaimed payments auto-refund after expiry.
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </motion.div>
          )}

          {/* ========================================================================= */}
          {/* STEP 5: REVIEW & CONFIRM                                                  */}
          {/* ========================================================================= */}
          {step === "review" && (
            <motion.div
              key="step-review"
              initial={{ opacity: 0, x: 14 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -14 }}
              transition={{ duration: 0.18 }}
              className="space-y-3.5 pt-1"
            >
              <SendReviewCard amount={amount || "0.00"} token={bareTickerOf(selectedToken)}>
                {/* Recipient Row */}
                <SendReviewRow label="To Recipient">
                  <div className="flex items-center gap-2 font-semibold text-[13.5px] text-foreground tracking-[-0.01em]">
                    {selectedMode === "fazer" ? (
                      <button
                        type="button"
                        onClick={() => setIsFazerProfileDrawerOpen(true)}
                        className="inline-flex items-center gap-2 h-7.5 pl-1 pr-2.5 rounded-full bg-slate-100/90 dark:bg-accent hover:bg-slate-200/80 dark:hover:bg-accent/80 border border-border/80 text-[13px] font-semibold text-foreground transition-all cursor-pointer shadow-2xs active:scale-95 group"
                      >
                        <div className="size-5 rounded-full overflow-hidden shrink-0 border border-border/70 bg-muted">
                          {selectedFazerUser?.avatar ? (
                            <Image
                              src={selectedFazerUser.avatar}
                              alt=""
                              width={20}
                              height={20}
                              className="size-full object-cover"
                            />
                          ) : (
                            <div className="size-full flex items-center justify-center font-bold text-foreground text-[10px]">
                              {selectedFazerUser?.name?.[0] || "F"}
                            </div>
                          )}
                        </div>
                        <span>{selectedFazerUser?.handle || "@user"}</span>
                        <ChevronRight className="size-3 text-muted-foreground group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
                      </button>
                    ) : (
                      <>
                        <Image
                          src={
                            selectedMode === "social"
                              ? SOCIAL_PLATFORMS.find((p) => p.id === selectedPlatform)?.icon || "/brand/x.svg"
                              : selectedCryptoChain === "solana"
                                ? "/brand/solana.svg"
                                : EVM_CHAINS.find((c) => c.id === selectedCryptoChain)?.icon || "/brand/ethereum.svg"
                          }
                          alt=""
                          width={18}
                          height={18}
                          className="size-4.5 object-contain shrink-0"
                        />
                        {selectedMode === "crypto" ? (
                          <div className="flex items-center gap-1.5">
                            <a
                              href={(() => {
                                const cfg = selectedCryptoChain
                                  ? cctpChainsForMode(networkMode)[selectedCryptoChain as CctpChainId]
                                  : undefined;
                                if (!cfg) return "#";
                                const base = cfg.explorerTxPrefix.replace(/\/tx\/$/, "/address/");
                                return `${base}${resolvedCryptoAddress}${cfg.explorerTxSuffix ?? ""}`;
                              })()}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="View recipient on block explorer"
                              className="hover:underline underline-offset-2 transition-colors"
                            >
                              {evmStatus.status === "valid" && evmStatus.ensName
                                ? evmStatus.ensName
                                : `${resolvedCryptoAddress.slice(0, 6)}...${resolvedCryptoAddress.slice(-4)}`}
                            </a>
                            <button
                              type="button"
                              onClick={() => {
                                void navigator.clipboard
                                  .writeText(resolvedCryptoAddress)
                                  .then(() => {
                                    setIsRecipientCopied(true);
                                    toast.success("Address copied");
                                    setTimeout(() => setIsRecipientCopied(false), 1500);
                                  })
                                  .catch(() => toast.error("Failed to copy address"));
                              }}
                              title="Copy address"
                              aria-label="Copy recipient address"
                              className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
                            >
                              {isRecipientCopied ? (
                                <Check className="size-3.5 text-success" />
                              ) : (
                                <Copy className="size-3.5" />
                              )}
                            </button>
                          </div>
                        ) : (
                          <span>
                            {socialRecipientDisplay}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </SendReviewRow>

                {/* Discord recipients route by the unspoofable numeric user ID even though every
                    label shows the resolved username, so the review names both: the sender verifies
                    the familiar handle above and the exact snowflake the payment settles to here. */}
                {selectedMode === "social" && selectedPlatform === "discord" ? (
                  <SendReviewRow label="Discord ID">
                    <span className="text-[13px] font-semibold text-foreground tracking-[-0.01em] whitespace-nowrap text-right fazer-num">
                      {cleanTypedHandle}
                    </span>
                  </SendReviewRow>
                ) : null}

                {/* Delivery Mode / Settlement Chain */}
                <SendReviewRow label={selectedMode === "fazer" ? "Network" : "Delivery Mode"}>
                  <span className="text-[13px] font-semibold text-foreground tracking-[-0.01em] whitespace-nowrap text-right">
                    {selectedMode === "fazer"
                      ? (EVM_CHAINS.find((c) => c.id === selectedCryptoChain)?.name || primaryChainName).replace(" Network", "")
                      : selectedMode === "social"
                        ? recipientOnDots
                          ? "Direct to Fazer Wallet"
                          : replyClaim
                            ? "Claim by X Reply"
                            : "Payment Link"
                        : "Direct Blockchain Transfer"}
                  </span>
                </SendReviewRow>

                {/* Protection Badges in Review: clean monochromatic subtle pills */}
                {!recipientOnDots && (effectivePasswordProtected || effectivePrivatePayment || (selectedMode === "social" && effectiveExpiryHours !== 168)) && (
                  <SendReviewRow label="Protection">
                    <div className="flex items-center gap-1.5 flex-wrap justify-end">
                      {effectivePasswordProtected && (
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-muted/80 dark:bg-accent text-foreground border border-border/60">
                          Password
                        </span>
                      )}
                      {effectivePrivatePayment && (
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-muted/80 dark:bg-accent text-foreground border border-border/60">
                          Private
                        </span>
                      )}
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-muted/80 dark:bg-accent text-foreground border border-border/60">
                        {effectiveExpiryHours === 24 ? "24h Expiry" : `${effectiveExpiryHours / 24}d Expiry`}
                      </span>
                    </div>
                  </SendReviewRow>
                )}

                {/* Dynamic Fee & Exact Receive Breakdown */}
                <div className="space-y-2 pt-0.5">
                  <SendReviewFeeRow label="Recipient Receives">
                    {isLoadingSendQuote && !sendQuote ? (
                      <Skeleton className="h-4 w-20 rounded-full" />
                    ) : (
                      <SendReviewAmount>
                        {sendQuote ? sendQuote.recipientReceiveUsdc : amount || "0.00"} {bareTickerOf(selectedToken)}
                      </SendReviewAmount>
                    )}
                  </SendReviewFeeRow>

                  <SendReviewFeeRow label="Network Fee">
                    {isLoadingSendQuote && !sendQuote ? (
                      <Skeleton className="h-4 w-16 rounded-full" />
                    ) : !sendQuote || networkFeeIsFree(sendQuote) ? (
                      isMainnetSend ? (
                        <span className="text-[13px] font-semibold text-foreground whitespace-nowrap">Base network gas</span>
                      ) : (
                        <SendReviewFree>Free · Sponsored</SendReviewFree>
                      )
                    ) : (
                      <span className="text-[13px] font-semibold text-foreground fazer-num whitespace-nowrap">
                        {sendQuote.sourceGasFeeUsdc} USDC
                        <span className="text-[11px] font-medium text-muted-foreground">
                          {" "}({sendQuote.feeMode === "added_on_top" ? "added on top" : "deducted"})
                        </span>
                      </span>
                    )}
                  </SendReviewFeeRow>
                  <SendReviewFeeRow label="Fazer Fee">
                    {isLoadingSendQuote && !sendQuote ? (
                      <Skeleton className="h-4 w-16 rounded-full" />
                    ) : !sendQuote ? (
                      isMainnetSend ? (
                        <span className="text-[13px] font-semibold text-foreground whitespace-nowrap">0.05%</span>
                      ) : (
                        <SendReviewFree>{fazerFeeDisplay(sendQuote, selectedToken).text}</SendReviewFree>
                      )
                    ) : fazerFeeDisplay(sendQuote).free ? (
                      <SendReviewFree>{fazerFeeDisplay(sendQuote, selectedToken).text}</SendReviewFree>
                    ) : (
                      <span className="text-[13px] font-semibold text-foreground fazer-num whitespace-nowrap">
                        {sendQuote.platformFeeUsdc} {bareTickerOf(selectedToken)}{" "}
                        <span className="text-[11px] font-medium text-muted-foreground">
                          ({fazerFeeDisplay(sendQuote).percent} · {sendQuote.feeMode === "deducted_from_amount" ? "deducted" : "added on top"})
                        </span>
                      </span>
                    )}
                  </SendReviewFeeRow>

                  <SendReviewTotalRow label="Total Deducted">
                    {isLoadingSendQuote && !sendQuote ? (
                      <Skeleton className="h-4 w-24 rounded-full" />
                    ) : (
                      <SendReviewAmount>
                        {sendQuote ? sendQuote.walletDebitUsdc : amount || "0.00"} {bareTickerOf(selectedToken)}
                      </SendReviewAmount>
                    )}
                  </SendReviewTotalRow>

                  {sendQuote && sendQuote.feeMode === "sponsored" && sendQuote.arcQuota ? (
                    <p className="text-[11.5px] text-muted-foreground pt-0.5 whitespace-nowrap">
                      {sendQuote.arcQuota.remaining}/{sendQuote.arcQuota.limit} sponsored sends left · resets 00:00 UTC
                    </p>
                  ) : null}

                  {sendQuote && !sendQuote.arcQuota.isFreeAvailable && sendQuote.chain === "arc" ? (
                    <p className="text-[11.5px] text-muted-foreground pt-0.5">
                      Daily free Arc limit reached (50/50 · resets 00:00 UTC), exact Arc gas covered in USDC, 0% Fazer fee.
                    </p>
                  ) : null}

                  {sendQuote && !sendQuote.canExecute && sendQuote.blockMessage ? (
                    <p className="text-[12px] font-medium text-destructive pt-0.5">
                      {sendQuote.blockMessage}
                    </p>
                  ) : null}
                </div>
              </SendReviewCard>
            </motion.div>
          )}

          {/* ========================================================================= */}
          {/* STEP 6: PAYMENT STATUS (Success)                                          */}
          {/* ========================================================================= */}
          {step === "status" && (() => {
            if (sentPaymentStatus === "confirmed") {
              const homeChainMeta = isMainnetSend
                ? { name: "Base", icon: "/brand/base.svg" }
                : { name: "Arc Network", icon: "/brand/arc-network.svg" };
              const receiptChainMeta = isMainnetSend
                ? homeChainMeta
                : selectedMode === "crypto" || selectedMode === "fazer"
                ? selectedCryptoChain === "solana"
                  ? { name: "Solana Devnet", icon: "/brand/solana.svg" }
                  : EVM_CHAINS.find((c) => c.id === selectedCryptoChain) ?? homeChainMeta
                : homeChainMeta;
              const receiptRecipient = selectedMode === "fazer"
                ? `${selectedFazerUser?.name || "Fazer User"} (${selectedFazerUser?.handle || "@user"})`
                : selectedMode === "social"
                  ? socialRecipientDisplay
                  : evmStatus.status === "valid" && evmStatus.ensName
                    ? evmStatus.ensName
                    : `${resolvedCryptoAddress.slice(0, 6)}...${resolvedCryptoAddress.slice(-4)}`;
              const receiptNetworkFee = networkFeeIsFree(settledSummary && { feeMode: settledSummary.feeMode, sourceGasFeeUnits: settledSummary.sourceGasFeeUnits ?? "0" })
                ? isMainnetSend ? "Base network gas" : "Free · Sponsored"
                : `${settledSummary?.sourceGasFeeUsdc} USDC`;
              // A null summary must never read "Free - Sponsored" on mainnet: the send fee rate
              // is static there, so fall back to it rather than lying about sponsorship.
              const receiptFazerFee = settledSummary
                ? fazerFeeDisplay(settledSummary, selectedToken).text
                : isMainnetSend
                  ? "0.05%"
                  : "Free · Sponsored";

              return (
                <motion.div
                  key={`step-status-${sentPaymentId || "latest"}`}
                  initial={reducedMotion ? false : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.16, 1, 0.3, 1] }}
                  className="pt-1 pb-2 text-center"
                >
                  <FazerReceiptCard
                    showHeader={false}
                    title="Successfully Sent"
                    subtitle={<>{settledSummary ? settledSummary.recipientReceiveUsdc : amount} {bareTickerOf(selectedToken)} sent to {receiptRecipient}</>}
                    network={receiptChainMeta}
                    networkFee={receiptNetworkFee}
                    fazerFee={receiptFazerFee}
                    txHash={{ hash: mockTxHash, explorerUrl: mockTxHash ? cryptoExplorerUrl || txUrl(mockTxHash, primaryChain, networkMode) : null, pendingLabel: `Confirming on ${primaryChainName}...` }}
                    expandedRows={[
                      { label: "Recipient Received", value: <>{settledSummary ? settledSummary.recipientReceiveUsdc : amount} {bareTickerOf(selectedToken)}</> },
                      { label: "Sent to", value: receiptRecipient },
                      ...(sentClaimCode ? [{ label: "Code", value: `#${sentClaimCode}`, copyValue: `#${sentClaimCode}`, mono: true }] : []),
                      ...(settledSummary && settledSummary.feeMode !== "sponsored" ? [{ label: "Total Deducted", value: <>{settledSummary.walletDebitUsdc} {bareTickerOf(selectedToken)}</> }] : []),
                      { label: "Timestamp", value: new Date().toLocaleString() },
                      ...(sentPaymentId ? [{ label: "Reference ID", value: sentPaymentId, copyValue: sentPaymentId, mono: true }] : []),
                    ]}
                    claimLink={selectedMode === "social" && generatedClaimUrl ? { url: generatedClaimUrl, telegramShareUrl } : undefined}
                    onDone={onDone ?? handleStartOver}
                    hideActions
                  />
                </motion.div>
              );
            }

            return (
              <motion.div
                key={`step-status-${sentPaymentId || "latest"}`}
                initial={reducedMotion ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.16, 1, 0.3, 1] }}
                className="pt-1 pb-2 text-center"
              >
                {sentPaymentStatus === "pending" ? (
                  <FazerReceiptCard
                    showHeader={false}
                    title={`Confirming on ${primaryChainName}`}
                    subtitle={
                      pollStopReason === "locked"
                        ? "Unlock Fazer to check confirmation status."
                        : pollStopReason === "timeout"
                          ? `Still confirming on ${primaryChainName}. Tap Check Status or view it in Activity.`
                          : pollStopReason === "error"
                            ? "Could not refresh confirmation status. Tap Check Status to retry."
                            : "Waiting for on-chain confirmation..."
                    }
                    status="pending"
                    network={{ name: primaryChainName === "Base" ? "Base" : "Arc Network", icon: primaryChainName === "Base" ? "/brand/base.svg" : "/brand/arc-network.svg" }}
                    networkFee={networkFeeIsFree(settledSummary && { feeMode: settledSummary.feeMode, sourceGasFeeUnits: settledSummary.sourceGasFeeUnits ?? "0" }) ? (isMainnetSend ? "Base network gas" : "Free · Sponsored") : `${settledSummary?.sourceGasFeeUsdc} USDC`}
                    fazerFee={settledSummary ? fazerFeeDisplay(settledSummary, selectedToken).text : isMainnetSend ? "0.05%" : "Free · Sponsored"}
                    txHash={{ hash: mockTxHash, explorerUrl: mockTxHash ? cryptoExplorerUrl || txUrl(mockTxHash, primaryChain, networkMode) : null, pendingLabel: `Confirming on ${primaryChainName}...` }}
                    expandedRows={[
                      { label: "Recipient Amount", value: <>{settledSummary ? settledSummary.recipientReceiveUsdc : amount} {bareTickerOf(selectedToken)}</> },
                      { label: "Sent to", value: selectedMode === "social" ? socialRecipientDisplay : selectedMode === "fazer" ? (selectedFazerUser?.handle || "@user") : "Crypto address" },
                      { label: "Timestamp", value: new Date().toLocaleString() },
                      ...(sentPaymentId ? [{ label: "Reference ID", value: sentPaymentId, copyValue: sentPaymentId, mono: true }] : []),
                    ]}
                  />
                ) : (
                  <div className="space-y-2.5">
                    <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-muted/70 text-destructive">
                      <AlertCircle className="size-7" aria-hidden="true" />
                    </div>
                    <div>
                      <h3 className="text-[20px] font-bold text-foreground tracking-tight">Payment Failed</h3>
                      <p className="text-[13.5px] text-muted-foreground mt-0.5 max-w-sm mx-auto">
                        This payment failed on-chain. Your balance was not deducted.
                      </p>
                    </div>
                  </div>
                )}
              </motion.div>
            );
          })()}
        </AnimatePresence>
      </div>

      {/* Action Button Bar: Rendered only when an action button exists */}
      {(step === "social-handle" ||
        step === "crypto-address" ||
        step === "amount" ||
        step === "protection" ||
        step === "review" ||
        step === "status") && (
          <SendFooterBar>
            {step === "social-handle" && (
              <SendWizardButton
                disabled={!isHandleChecked || !isHandleFormatValid || socialLookup.status !== "found"}
                onClick={() => setStep("amount")}
              >
                <span>Next</span>
                <ChevronRight className="size-4 ml-1" />
              </SendWizardButton>
            )}

            {step === "crypto-address" && (
              <SendWizardButton
                disabled={!isAddressChecked || !isAddressValid || evmStatus.status === "loading" || evmStatus.status === "invalid"}
                onClick={() => setStep("amount")}
              >
                <span>Next</span>
                <ChevronRight className="size-4 ml-1" />
              </SendWizardButton>
            )}

            {step === "amount" && (
              <SendWizardButton
                disabled={amountBlocked}
                onClick={() => {
                  if (amountBlocked) return;
                  if (selectedMode === "social" && !recipientOnDots) {
                    setStep("protection");
                  } else {
                    setStep("review");
                  }
                }}
              >
                <span>{selectedMode === "social" && !recipientOnDots ? "Next" : "Review"}</span>
                <ChevronRight className="size-4 ml-1" />
              </SendWizardButton>
            )}

            {step === "protection" && (
              <SendWizardButton
                disabled={passwordInvalid}
                onClick={() => setStep("review")}
              >
                <span>Review</span>
                <ChevronRight className="size-4 ml-1" />
              </SendWizardButton>
            )}

            {step === "review" && (
              <div ref={setReviewFooter} className="w-full max-w-sm mx-auto space-y-3 flex flex-col items-center">
                {reviewCovered ? (
                  <p className="w-full rounded-2xl border border-border bg-muted/60 px-3.5 py-2.5 text-center text-[12.5px] leading-snug text-foreground">
                    {"Something is covering the payment window, so Send waits until it's in plain view."}
                  </p>
                ) : null}
                <OutboundCooldownBanner className="w-full" />
                <SpendLimitAlert
                  open={isCryptoOverDailyLimit}
                  dailyLimit={spendSettings.dailyLimitStr}
                  remaining={spendSettings.remainingStr}
                  amount={amount}
                  onCancel={() => {
                    setAmount("");
                    flow.change({ amount: "" });
                    setStep("amount");
                  }}
                />
                {(() => {
                  const isSending = flow.phase === "sending" || isCryptoSending;
                  const isLimitActionable = !isSending && isCryptoOverDailyLimit;
                  // Every transfer authenticates like Google Pay - passkey, PIN, or 2FA on any amount.
                  const requiresStepUp = onAnotherSite || parsedAmountUnits > 0n;
                  const waitingOnPasskey =
                    flow.phase === "passkey" || cryptoApprover.phase === "passkey";
                  const waitingOnPasswordOnly =
                    (flow.phase === "password" || cryptoApprover.phase === "password") &&
                    cryptoApprover.ask !== null &&
                    !cryptoApprover.ask.canUsePasskey;
                  // The live sheet view wins while it is open (a passkey user who falls back to
                  // the PIN pad flips the copy to match); otherwise the smart default decides.
                  const waitingMethod =
                    stepUpView === "passkey" || stepUpView === "pin" || stepUpView === "password"
                      ? stepUpView
                      : stepUpSmartDefault;
                  const waitingOnApproval =
                    waitingOnPasskey ||
                    flow.phase === "password" ||
                    cryptoApprover.phase === "password" ||
                    Boolean(cryptoApprover.ask) ||
                    (isSending && requiresStepUp && !approvalSubmitted);
                  const quoteBlocked = Boolean(sendQuote && !sendQuote.canExecute);
                  const quoteChecking = Boolean(isLoadingSendQuote && !sendQuote);
                  const cooldownBlocked = outboundCooldown.active;
                  const notPlain = onAnotherSite && !reviewPlain;
                  const recipientBlocked = focusedPay && recipientPending;
                  const gasChecking = sendGasRequired && !sendGasPreflight;
                  const gasBlocked = sendGasRequired && Boolean(sendGasPreflight && !sendGasPreflight.canExecute);
                  return (
                    <>
                    {sendGasPreflight?.route === "INSUFFICIENT_GAS" && sendGasPreflight.message ? (
                      <p className="w-full text-center text-[12.5px] font-medium text-destructive">
                        {sendGasPreflight.message}
                        <button type="button" onClick={() => setIsReceiveDrawerOpen(true)} className="underline font-semibold ml-1 cursor-pointer">Receive ETH</button>
                      </p>
                    ) : null}
                    <button
                      type="button"
                      disabled={isSending || quoteChecking || quoteBlocked || gasChecking || gasBlocked || cooldownBlocked || notPlain || recipientBlocked}
                      onClick={
                        isLimitActionable
                          ? () => openQuickSettings("spending")
                          : handleConfirmSend
                      }
                      className={cn(
                        "h-11 px-9 min-w-[180px] rounded-full text-[14px] font-semibold tracking-tight transition-all select-none flex items-center justify-center",
                        isLimitActionable
                          ? "bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 hover:bg-slate-200/80 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-300 border border-slate-200/60 dark:border-white/5 cursor-pointer active:scale-95"
                          : isSending || quoteChecking || quoteBlocked || gasChecking || gasBlocked || cooldownBlocked || notPlain || recipientBlocked
                            ? "bg-slate-100 dark:bg-secondary text-slate-400 dark:text-[#6b7280] cursor-not-allowed border border-slate-200/60 dark:border-white/[0.06]"
                            : "bg-theme-btn text-white shadow-none hover:brightness-110 active:scale-95 cursor-pointer",
                      )}
                    >
                      {isSending ? (
                        <>
                          <RotateCw className="size-4 animate-spin mr-1.5" />
                          <span>
                            {waitingOnPasswordOnly
                              ? cryptoApprover.ask?.isPin
                                ? "Enter Payment PIN…"
                                : "Waiting for password…"
                              : waitingOnApproval
                                ? waitingMethod === "pin"
                                  ? "Enter Payment PIN…"
                                  : waitingMethod === "password"
                                    ? "Enter your password…"
                                    : waitingMethod === "passkey"
                                      ? "Complete passkey…"
                                      : "Complete verification…"
                                : "Sending..."}
                          </span>
                        </>
                      ) : cooldownBlocked ? (
                        <span>Outbound transfers paused</span>
                      ) : quoteChecking || gasChecking ? (
                        <span>Verifying fees...</span>
                      ) : isLimitActionable ? (
                        <span>Exceeds daily limit</span>
                      ) : quoteBlocked ? (
                        <span>Cannot send</span>
                      ) : (
                        <span>Confirm &amp; Send</span>
                      )}
                    </button>
                    </>
                  );
                })()}
                {onAnotherSite ? (
                  <a
                    href={openOnFazerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 pt-0.5 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span>Continue on Fazer</span>
                    <ChevronRight className="size-3.5" aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            )}

            {step === "status" && sentPaymentStatus === "confirmed" && (
              <FazerReceiptActions onDone={onDone ?? handleStartOver} />
            )}
            {step === "status" && sentPaymentStatus !== "confirmed" && (() => {
              const showPlatformRow = shouldShowReceiptPlatformRow(selectedMode, selectedPlatform);
              const receiptRowCount =
                6 +
                (settledSummary && settledSummary.feeMode !== "sponsored" ? 1 : 0) +
                (showPlatformRow ? 1 : 0);
              return (
                <motion.div
                  {...receiptFooterMotion(receiptRowCount, reducedMotion)}
                  className="flex items-center justify-center"
                >
                  {sentPaymentStatus === "failed" ? (
                    <div className="flex items-center justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setStep("review")}
                        className="h-10 px-6 rounded-full bg-theme-btn text-white active:scale-[0.98] text-[13.5px] font-semibold tracking-tight transition-all cursor-pointer"
                      >
                        Try Again
                      </button>
                      <button
                        type="button"
                        onClick={handleStartOver}
                        className="h-10 px-6 rounded-full bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] active:scale-[0.98] text-[13.5px] font-semibold tracking-tight transition-all cursor-pointer"
                      >
                        Start Over
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-center gap-2.5">
                      {pollStopReason ? (
                        <button
                          type="button"
                          onClick={() => {
                            setPollStopReason(null);
                            setPollRetryNonce((n) => n + 1);
                          }}
                          className="h-10 px-6 rounded-full bg-theme-btn text-white active:scale-[0.98] text-[13.5px] font-semibold tracking-tight transition-all cursor-pointer"
                        >
                          Check Status
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={onDone ?? handleStartOver}
                        className="h-10 px-8 rounded-full bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] active:scale-[0.98] text-[13.5px] font-semibold tracking-tight transition-all cursor-pointer"
                      >
                        Done
                      </button>
                    </div>
                  )}
                </motion.div>
              );
            })()}
          </SendFooterBar>
        )}
      {/* Fazer Contact Profile Drawer in Fazer_Wizard Style */}
      {selectedFazerUser && (
        <ChatContactProfileDrawer
          isOpen={isFazerProfileDrawerOpen}
          onClose={() => setIsFazerProfileDrawerOpen(false)}
          friend={{
            id: selectedFazerUser.id,
            name: selectedFazerUser.name,
            handle: selectedFazerUser.handle,
            avatar: selectedFazerUser.avatar,
            isOnline: true,
            isVerified: selectedFazerUser.isVerified,
          }}
        />
      )}
      <DrawerPortal isOpen={Boolean(activeVerifyIntent)} onClose={() => setActiveVerifyIntent(null)} zIndex="z-[150]">
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Verify Payment"
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          className="relative z-10 max-h-[92dvh] w-full max-w-lg overflow-y-auto no-scrollbar rounded-t-[28px] border-t border-border bg-card shadow-2xl"
        >
          <div className="mx-auto mt-3 h-1.5 w-11 shrink-0 rounded-full bg-muted-foreground/25" aria-hidden="true" />
          {renderedVerifyIntent ? (
            <VerifyIntentView
              embedded
              intentId={renderedVerifyIntent.intentId}
              surface="extension"
              claimPassword={renderedVerifyIntent.claimPassword}
              onResult={handleVerifyResult}
              recipientDisplay={selectedMode === "social" && resolvedSocialHandle ? `@${resolvedSocialHandle}` : null}
            />
          ) : null}
        </motion.div>
      </DrawerPortal>
      <FloatingApprovalSheet approver={cryptoApprover} />
      <QrScannerOverlay
        isOpen={isQrScannerOpen}
        onClose={() => setIsQrScannerOpen(false)}
        onScan={handleQrScanned}
        onOpenMyQr={() => setIsReceiveDrawerOpen(true)}
      />
      <ReceiveDrawer
        isOpen={isReceiveDrawerOpen}
        onClose={() => {
          setIsReceiveDrawerOpen(false);
          setSendPreflightNonce((n) => n + 1);
        }}
      />
      <DiscordIdGuide
        isOpen={isDiscordGuideOpen}
        onClose={() => setIsDiscordGuideOpen(false)}
      />
    </SendWizardFrame>
  );
}

const DISCORD_ID_STEPS = [
  "Go to your Discord Settings → Advanced (it's under App Settings).",
  "Turn on Developer Mode.",
  "Open anyone's profile and choose Copy User ID (right-click on desktop, or the ⋮ menu on mobile), just like in the picture above.",
];

function DiscordIdGuide({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return (
    <DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-[140]">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="How to find a Discord ID"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />
        <div className="flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3">
          <p className="text-[15px] font-semibold tracking-[-0.01em]">How to find a Discord ID</p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="px-5 sm:px-6 pb-[max(28px,env(safe-area-inset-bottom))]">
          {/* eslint-disable-next-line @next/next/no-img-element -- local asset, preloaded on platform select so the sheet paints instantly */}
          <img
            src="/help/discord-user-id.png"
            alt="Discord profile menu showing Copy User ID"
            width={1024}
            height={789}
            className="w-full h-auto rounded-2xl border border-border/60"
          />
          <ol className="mt-4 space-y-3">
            {DISCORD_ID_STEPS.map((step, i) => (
              <li key={i} className="flex items-start gap-2.5">
                <span className="size-5 rounded-full bg-muted text-[11px] font-bold text-muted-foreground flex items-center justify-center shrink-0 mt-px">
                  {i + 1}
                </span>
                <p className="text-[13px] leading-snug text-muted-foreground">{step}</p>
              </li>
            ))}
          </ol>
        </div>
      </motion.div>
    </DrawerPortal>
  );
}

/**
 * Watches prefill query parameters via useSearchParams so they re-fire on client-side navigation
 * even when the wizard is already mounted (it never re-mounts). The TMA consumption callback is
 * optional, so ordinary `/send` pages keep their URLs unchanged. Must stay inside Suspense.
 */
function SendPrefillWatcher({
  onFazerPrefill,
  onSocialPrefill,
  onCryptoPrefill,
}: {
  onFazerPrefill: (raw: string | null) => void;
  onSocialPrefill: (platform: string | null, handle: string | null, amount: string | null) => boolean;
  onCryptoPrefill: (address: string | null, chain: string | null, amount: string | null) => boolean;
}) {
  const searchParams = useSearchParams();
  const notifyTmaPrefillConsumed = useContext(TmaSendPrefillConsumptionContext);
  const queryString = searchParams.toString();
  const fazer = searchParams.get("fazer");
  const platform = searchParams.get("platform");
  const to = searchParams.get("to");
  const source = searchParams.get("source");
  const address = searchParams.get("address");
  const chain = searchParams.get("chain");
  const amount = searchParams.get("amount");
  const notifiedTmaKeyRef = useRef<string | null>(null);

  useEffect(() => {
    void onFazerPrefill(fazer);
  }, [fazer, onFazerPrefill]);

  useEffect(() => {
    const socialConsumed = onSocialPrefill(platform, to, amount);
    const cryptoConsumed = onCryptoPrefill(address, chain, amount);
    if (!platform && !to && !source && !address && !chain && !amount) {
      notifiedTmaKeyRef.current = null;
      return;
    }
    if (!notifyTmaPrefillConsumed || notifiedTmaKeyRef.current === queryString) return;
    // A plain startapp=send carries only `source`: there is no prefill to apply, but opening the
    // empty wizard still consumes the deep link. Recipient and address payloads count only after
    // their matching apply function accepted them above.
    const emptyConsumed = source !== null && !platform && !to && !chain && !address && !amount;
    if (!socialConsumed && !cryptoConsumed && !emptyConsumed) return;
    notifiedTmaKeyRef.current = queryString;
    notifyTmaPrefillConsumed(queryString);
  }, [
    platform,
    to,
    source,
    address,
    chain,
    amount,
    queryString,
    onSocialPrefill,
    onCryptoPrefill,
    notifyTmaPrefillConsumed,
  ]);
  return null;
}
