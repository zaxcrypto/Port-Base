"use client";

import { Check, ChevronLeft, ChevronRight, Copy, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { DottedQrCode } from "@/components/qr-code";
import { ReceiveQrEmblem } from "@/components/receive-qr-emblem";
import { CCTP_CHAIN_LIST } from "@/lib/cctp-chains";
import { useNetworkMode } from "@/lib/network-mode-client";
import { useLiveWallet } from "@/lib/use-live-wallet";

type ReceiveNetwork = "evm" | "solana";

const SUPPORTED_EVM_CHAINS = CCTP_CHAIN_LIST.filter((c) => !c.isSolana);

const emptySubscribe = () => () => {};


function shortWalletAddress(value: string) {
  return value.length > 12 ? `${value.slice(0, 4)}...${value.slice(-4)}` : value;
}

export async function copyTextReliable(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback for iOS WKWebView / Telegram Mini App.
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function ReceiveQrPanel({
  address,
  copied,
  pulseKey,
  onCopy,
  icons,
  caption,
  toggle,
  emblemIcon,
  emblemAlt,
}: {
  address: string | null;
  copied: boolean;
  pulseKey: number;
  onCopy: () => void;
  icons: ReactNode;
  caption?: string;
  toggle?: ReactNode;
  emblemIcon?: string | null;
  emblemAlt?: string;
}) {
  return (
    <div className="flex flex-col items-center text-center pt-0.5">
      {toggle}
      <div className="mt-3 w-full max-w-[340px] rounded-[32px] bg-white dark:bg-[#12151c] border border-slate-200/80 dark:border-white/10 shadow-sm px-5 pt-5 pb-4 flex flex-col items-center">
        {address ? (
          <div className="relative w-full aspect-square text-[#0f1419] dark:text-white/95">
            <DottedQrCode value={address} label="Wallet QR code" className="size-full" active={copied} pulseKey={pulseKey} />
            <ReceiveQrEmblem fixedIcon={emblemIcon} fixedAlt={emblemAlt} />
          </div>
        ) : (
          <div className="w-full aspect-square rounded-2xl bg-slate-100 dark:bg-white/5 animate-pulse" />
        )}
        <button
          type="button"
          onClick={onCopy}
          disabled={!address}
          aria-label="Copy wallet address"
          title="Copy address"
          className="mt-3 fazer-mono text-[10px] sm:text-[11px] font-medium text-neutral-500 dark:text-white/55 tracking-tighter whitespace-nowrap hover:text-neutral-800 dark:hover:text-white/85 active:scale-[0.98] transition-all cursor-pointer"
        >
          {address ? (
            <span
              className="relative inline-flex items-center overflow-hidden transition-[width] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]"
              style={{
                width: copied
                  ? `${address.length + 0.5}ch`
                  : `${shortWalletAddress(address).length + 0.5}ch`,
              }}
            >
              <span
                aria-hidden={copied}
                className={`whitespace-nowrap transition-opacity duration-300 ${copied ? "opacity-0" : "opacity-100"}`}
              >
                {shortWalletAddress(address)}
              </span>
              <span
                aria-hidden={!copied}
                className={`absolute inset-x-0 top-0 whitespace-nowrap transition-opacity duration-300 ${copied ? "opacity-100" : "opacity-0"}`}
              >
                {address}
              </span>
            </span>
          ) : (
            "Provisioning address..."
          )}
        </button>
      </div>

      <div className="mt-4 flex items-center justify-center gap-1.5">{icons}</div>
      {caption ? (
        <p className="mt-2 whitespace-nowrap text-[11.5px] leading-snug text-muted-foreground">{caption}</p>
      ) : null}

      <button
        type="button"
        disabled={!address}
        onClick={onCopy}
        className="mt-4 w-full max-w-[340px] h-12 rounded-full bg-theme-btn text-white font-semibold text-[15px] tracking-[-0.01em] shadow-sm hover:opacity-90 active:scale-[0.98] transition-all flex items-center justify-center gap-2 cursor-pointer select-none disabled:opacity-50"
      >
        {copied ? <Check className="size-4.5 text-white stroke-[2.5]" /> : <Copy className="size-4.5 stroke-[2]" />}
        <span>{copied ? "Copied" : "Copy Address"}</span>
      </button>
    </div>
  );
}

export function ReceiveDrawer({
  isOpen,
  onClose,
  address,
  solanaAddress: propSolanaAddress,
  zIndex = "z-50",
  emblemIcon = null,
  emblemAlt,
}: {
  isOpen: boolean;
  onClose: () => void;
  address?: string | null;
  solanaAddress?: string | null;
  zIndex?: string;
  /** Swipe-to-receive pins the swiped asset's artwork in the QR centre. */
  emblemIcon?: string | null;
  emblemAlt?: string;
}) {
  const { remote: liveRemote, reload } = useLiveWallet({
    enabled: isOpen,
    includeMultiChain: false,
    includeNotifications: false,
    subscribeStream: false,
  });
  const liveWallet = liveRemote.status === "ready" ? liveRemote.data.wallet : null;
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [selectedNetwork, setSelectedNetwork] = useState<ReceiveNetwork | null>(null);
  const [evmScope, setEvmScope] = useState<"arc" | "other">("arc");
  const [copied, setCopied] = useState(false);
  const [copyPulseKey, setCopyPulseKey] = useState(0);

  const evmAddress = address || liveWallet?.address || null;
  const evmChainAddress = liveWallet?.evmChainAddress || null;
  const hasSeparateEvmAddress = Boolean(
    evmAddress &&
      evmChainAddress &&
      evmChainAddress.toLowerCase() !== evmAddress.toLowerCase(),
  );
  const solanaAddress = propSolanaAddress || liveWallet?.solanaAddress || null;
  const [networkMode] = useNetworkMode();
  const activeAddress =
    selectedNetwork === "solana"
      ? solanaAddress
      : hasSeparateEvmAddress && evmScope === "other"
        ? evmChainAddress
        : evmAddress;

  const handleClose = () => {
    setSelectedNetwork(null);
    setEvmScope("arc");
    setCopied(false);
    setCopyPulseKey(0);
    onClose();
  };

  useEffect(() => {
    if (isOpen && selectedNetwork === "solana" && !solanaAddress) {
      reload();
    }
  }, [isOpen, selectedNetwork, solanaAddress, reload]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        setSelectedNetwork(null);
        setCopied(false);
        setCopyPulseKey(0);
        onClose();
      }
    };
    if (isOpen) {
      window.addEventListener("keydown", handleKeyDown);
    }
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const handleCopy = async () => {
    if (!activeAddress) return;
    const copyPromise = copyTextReliable(activeAddress);
    setCopied(true);
    setCopyPulseKey((k) => k + 1);
    await copyPromise;
  };

  if (!mounted) return null;

  if (networkMode === "mainnet") {
    return (
      <DrawerPortal isOpen={isOpen} onClose={handleClose} zIndex={zIndex}>
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Receive"
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "100%" }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[92dvh] transform-gpu"
        >
          <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />
          <div className="flex items-center justify-between px-5 sm:px-6 pt-2.5 pb-1.5 shrink-0">
            <span className="text-[17px] font-semibold tracking-[-0.01em]">Receive</span>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close"
              className="p-1.5 -mr-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/80 transition-colors cursor-pointer"
            >
              <X className="size-5" />
            </button>
          </div>

          <div className="flex-1 min-h-0 px-5 sm:px-6 pb-6 pt-1 overflow-y-auto overscroll-contain thin-scrollbar">
            <ReceiveQrPanel
              emblemIcon={emblemIcon}
              emblemAlt={emblemAlt}
              address={evmAddress}
              copied={copied}
              pulseKey={copyPulseKey}
              onCopy={handleCopy}
              icons={
                <Image
                  src="/brand/base.svg"
                  alt="Base"
                  title="Base"
                  width={26}
                  height={26}
                  className="size-6.5 rounded-full object-contain"
                />
              }
              caption="Send only USDC, ETH, or tokenized stocks on Base."
            />
          </div>
        </motion.div>
      </DrawerPortal>
    );
  }

  return (
    <DrawerPortal isOpen={isOpen} onClose={handleClose} zIndex={zIndex}>

      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Receive USDC"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[92dvh] transform-gpu"
      >

        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-2.5 shrink-0" />

        {/* Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 pt-2.5 pb-1.5 shrink-0">
          <div className="flex items-center gap-2">
            {selectedNetwork ? (
              <button
                type="button"
                onClick={() => {
                  setSelectedNetwork(null);
                  setCopied(false);
                  setCopyPulseKey(0);
                }}
                aria-label="Back to network selection"
                className="p-1.5 -ml-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/80 transition-colors cursor-pointer"
              >
                <ChevronLeft className="size-5" />
              </button>
            ) : null}
            <span className="text-[17px] font-semibold tracking-[-0.01em]">
              Receive USDC
            </span>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close"
            className="p-1.5 -mr-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/80 transition-colors cursor-pointer"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 px-5 sm:px-6 pb-5 sm:pb-6 pt-1 overflow-y-auto overscroll-contain thin-scrollbar">
          <AnimatePresence mode="wait" initial={false}>
            {selectedNetwork === null ? (
              <motion.div
                key="receive-select"
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -8 }}
                transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                className="space-y-3 pt-1"
              >

                {/* Option 1: EVM */}
                <button
                  type="button"
                  onClick={() => setSelectedNetwork("evm")}
                  className="w-full p-4 sm:p-4.5 rounded-[22px] sm:rounded-[24px] bg-card hover:bg-slate-50 dark:hover:bg-slate-900/40 border border-border/80 hover:border-border active:scale-[0.99] transition-all flex items-center justify-between group shadow-xs cursor-pointer select-none text-left"
                >
                  <div className="min-w-0 pr-3">
                    <span className="text-[15px] sm:text-[16px] font-semibold text-foreground tracking-[-0.01em] block">
                      EVM Network
                    </span>
                    <span className="text-xs text-muted-foreground block mt-0.5 truncate">
                      Arc, Base, Arbitrum, Optimism, Polygon, Ethereum
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="flex items-center -space-x-1.5">
                      {SUPPORTED_EVM_CHAINS.map((chain) => (
                        <Image
                          key={chain.id}
                          src={chain.icon}
                          alt={chain.shortName}
                          title={chain.shortName}
                          width={20}
                          height={20}
                          className="size-5 rounded-full ring-[1.5px] ring-card bg-background object-contain"
                        />
                      ))}
                    </div>
                    <ChevronRight className="size-4 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all" />
                  </div>
                </button>

                {/* Option 2: Solana */}
                <button
                  type="button"
                  onClick={() => setSelectedNetwork("solana")}
                  className="w-full p-4 sm:p-4.5 rounded-[22px] sm:rounded-[24px] bg-card hover:bg-slate-50 dark:hover:bg-slate-900/40 border border-border/80 hover:border-border active:scale-[0.99] transition-all flex items-center justify-between group shadow-xs cursor-pointer select-none text-left"
                >
                  <div className="min-w-0 pr-3">
                    <span className="text-[15px] sm:text-[16px] font-semibold text-foreground tracking-[-0.01em] block">
                      Solana Network
                    </span>
                    <span className="text-xs text-muted-foreground block mt-0.5">
                      Solana Devnet
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Image
                      src="/brand/solana.svg"
                      alt="Solana"
                      width={24}
                      height={24}
                      className="size-6 rounded-full ring-2 ring-card bg-background object-contain"
                    />
                    <ChevronRight className="size-4 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all" />
                  </div>
                </button>
              </motion.div>
            ) : (
              <motion.div
                key={`receive-${selectedNetwork}`}
                initial={{ opacity: 0, x: 8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 8 }}
                transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                className="flex flex-col items-center text-center pt-0.5"
              >
                <ReceiveQrPanel
              emblemIcon={emblemIcon}
              emblemAlt={emblemAlt}
                  address={activeAddress}
                  copied={copied}
                  pulseKey={copyPulseKey}
                  onCopy={handleCopy}
                  icons={
                    selectedNetwork === "solana" ? (
                      <Image
                        src="/brand/solana.svg"
                        alt="Solana Devnet"
                        title="Solana Devnet"
                        width={24}
                        height={24}
                        className="size-6 rounded-full object-contain"
                      />
                    ) : (
                      <>
                        {SUPPORTED_EVM_CHAINS.map((chain) => (
                          <Image
                            key={chain.id}
                            src={chain.icon}
                            alt={chain.shortName}
                            title={chain.shortName}
                            width={24}
                            height={24}
                            className="size-6 rounded-full bg-background object-contain"
                          />
                        ))}
                      </>
                    )
                  }
                  caption={
                    selectedNetwork === "solana"
                      ? "This address supports assets on Solana Devnet."
                      : "One address across all supported EVM test networks."
                  }
                  toggle={
                    selectedNetwork === "evm" && hasSeparateEvmAddress ? (
                      <div className="mt-1 inline-flex items-center gap-1 p-1 rounded-full bg-muted/70 border border-border/60">
                        <button
                          type="button"
                          onClick={() => {
                            setEvmScope("arc");
                            setCopied(false);
                          }}
                          className={`px-3.5 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                            evmScope === "arc"
                              ? "bg-theme-btn text-white shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          Arc
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEvmScope("other");
                            setCopied(false);
                          }}
                          className={`px-3.5 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                            evmScope === "other"
                              ? "bg-theme-btn text-white shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          Base / Eth / Arb / OP
                        </button>
                      </div>
                    ) : null
                  }
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
