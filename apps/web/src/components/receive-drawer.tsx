"use client";

import { Check, ChevronLeft, ChevronRight, Copy, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useEffect, useState, useSyncExternalStore } from "react";
import { DrawerPortal } from "@/components/drawer-shell";
import { QrCode } from "@/components/qr-code";
import { ReceiveQrEmblem } from "@/components/receive-qr-emblem";
import { UsdcCoin } from "@/components/usdc";
import { FazerMark } from "@/components/wordmark";
import { CCTP_CHAIN_LIST } from "@/lib/cctp-chains";
import { useNetworkMode } from "@/lib/network-mode-client";
import { useLiveWallet } from "@/lib/use-live-wallet";

type ReceiveNetwork = "evm" | "solana";

const SUPPORTED_EVM_CHAINS = CCTP_CHAIN_LIST.filter((c) => !c.isSolana);

const emptySubscribe = () => () => {};

export function ReceiveDrawer({
  isOpen,
  onClose,
  address,
  solanaAddress: propSolanaAddress,
  zIndex = "z-50",
}: {
  isOpen: boolean;
  onClose: () => void;
  address?: string | null;
  solanaAddress?: string | null;
  zIndex?: string;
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
    onClose();
  };

  useEffect(() => {
    if (isOpen && selectedNetwork === "solana" && !solanaAddress) {
      reload();
    }
  }, [isOpen, selectedNetwork, solanaAddress, reload]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        setSelectedNetwork(null);
        setCopied(false);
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
    try {
      await navigator.clipboard.writeText(activeAddress);
      setCopied(true);
    } catch {
      // ignore
    }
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
            <div className="flex flex-col items-center text-center pt-0.5">
              <div className="mt-2 inline-flex items-center justify-center gap-2 rounded-full bg-muted/70 border border-border/70 px-4 py-1.5 text-[14px] font-semibold text-foreground">
                <Image src="/brand/base.svg" alt="Base" width={22} height={22} className="size-5.5 rounded-full object-contain shrink-0" />
                <span>Base</span>
              </div>

              <p className="mt-2 max-w-[300px] text-center text-xs text-muted-foreground">
                Send only USDC, ETH, or supported tokenized stocks on Base.
              </p>

              <div className="relative mt-4 p-3.5 sm:p-4 rounded-[26px] bg-white shadow-sm border border-slate-200/80 dark:border-white/10">
                {evmAddress ? (
                  <div className="relative size-[176px] sm:size-[204px] flex items-center justify-center">
                    <QrCode value={evmAddress} label="Base wallet QR code" className="size-full rounded-xl" />
                    <ReceiveQrEmblem />
                  </div>
                ) : (
                  <div className="size-[176px] sm:size-[204px] bg-slate-100 dark:bg-slate-800 rounded-xl animate-pulse" />
                )}
              </div>

              <div className="mt-4 w-full rounded-2xl bg-muted/50 px-2.5 sm:px-3.5 py-3 border border-border/60 flex flex-col items-center text-center">
                <span className="text-[11px] font-medium text-muted-foreground block mb-0.5">Wallet Address</span>
                <span className="fazer-mono text-[10.5px] sm:text-[12.5px] text-foreground font-medium whitespace-nowrap select-all tracking-tighter sm:tracking-tight block" title={evmAddress ?? undefined}>
                  {evmAddress || "Provisioning address..."}
                </span>
              </div>

              <button
                type="button"
                disabled={!evmAddress}
                onClick={handleCopy}
                className="mt-4 px-8 h-10 min-w-[160px] rounded-full bg-theme-btn text-white font-semibold text-[14px] shadow-sm hover:opacity-90 active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer select-none disabled:opacity-50"
              >
                {copied ? <Check className="size-4 text-white stroke-[2.5]" /> : <Copy className="size-4 stroke-[2]" />}
                <span>{copied ? "Copied" : "Copy Address"}</span>
              </button>
            </div>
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
      <AnimatePresence>
        {copied ? (
          <div className="absolute inset-x-0 bottom-24 z-20 flex justify-center pointer-events-none px-4">
          <motion.div
            initial={{ y: 60, opacity: 0, scale: 0.95 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 60, opacity: 0, scale: 0.95 }}
            transition={{ type: "spring", stiffness: 450, damping: 30 }}
          >
            <div className="flex items-center justify-center rounded-full bg-white/95 dark:bg-secondary/95 text-foreground dark:text-white backdrop-blur-2xl border border-black/10 dark:border-white/20 shadow-[0_16px_36px_rgba(0,0,0,0.12),0_4px_16px_rgba(0,0,0,0.06)] px-6 py-2.5 text-[14px] font-semibold">
              <span>
                {selectedNetwork === "solana" ? "Solana Address Copied" : "EVM Address Copied"}
              </span>
            </div>
          </motion.div>
          </div>
        ) : null}
      </AnimatePresence>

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
                <div className="flex items-center justify-center">
                  <UsdcCoin size={36} />
                </div>

                <div
                  className="mt-2 inline-flex items-center justify-center gap-2 rounded-full bg-muted/60 border border-border/60 px-3 py-1 text-xs font-medium text-muted-foreground"
                  aria-label={selectedNetwork === "solana" ? "Solana network" : "EVM networks"}
                >
                  {selectedNetwork === "solana" ? (
                    <>
                      <Image
                        src="/brand/solana.svg"
                        alt="Solana Devnet"
                        title="Solana Devnet"
                        width={16}
                        height={16}
                        className="size-4 rounded-full object-contain shrink-0"
                      />
                      <span>Solana Devnet</span>
                    </>
                  ) : (
                    <>
                      <span>EVM Networks</span>
                      <div className="flex items-center gap-1 shrink-0">
                        {SUPPORTED_EVM_CHAINS.map((chain) => (
                          <Image
                            key={chain.id}
                            src={chain.icon}
                            alt={chain.shortName}
                            title={chain.shortName}
                            width={16}
                            height={16}
                            className="size-4 rounded-full bg-background object-contain"
                          />
                        ))}
                      </div>
                    </>
                  )}
                </div>

                {selectedNetwork === "evm" && hasSeparateEvmAddress ? (
                  <div className="mt-2.5 inline-flex items-center gap-1 p-1 rounded-full bg-muted/70 border border-border/60">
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
                ) : null}

                <div className="relative mt-3 p-3.5 sm:p-4 rounded-[26px] bg-white shadow-sm border border-slate-200/80 dark:border-white/10">
                  {activeAddress ? (
                    <div className="relative size-[148px] sm:size-[176px] flex items-center justify-center">
                      <QrCode value={activeAddress} label="Wallet QR Code" className="size-full rounded-xl" />
                      <div className="absolute inset-0 m-auto size-9 sm:size-10 rounded-xl bg-theme-badge p-1.5 sm:p-2 flex items-center justify-center shadow-lg border-2 border-white">
                        <FazerMark className="size-full text-white" />
                      </div>
                    </div>
                  ) : (
                    <div className="size-[148px] sm:size-[176px] bg-slate-100 dark:bg-slate-800 rounded-xl animate-pulse" />
                  )}
                </div>

                <div className="mt-3 w-full rounded-2xl bg-muted/50 px-3.5 py-2.5 border border-border/60 text-left">
                  <span className="text-[11px] font-medium text-muted-foreground block mb-0.5">
                    Wallet Address
                  </span>
                  <span
                    className="fazer-mono text-xs sm:text-[13px] text-foreground font-medium truncate block select-all tracking-tight"
                    title={activeAddress ?? undefined}
                  >
                    {activeAddress || "Provisioning address..."}
                  </span>
                </div>

                <div className="mt-3 flex justify-center w-full">
                  <button
                    type="button"
                    disabled={!activeAddress}
                    onClick={handleCopy}
                    className="px-8 h-10 min-w-[160px] rounded-full bg-theme-btn text-white font-semibold text-[14px] shadow-sm hover:opacity-90 active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer select-none disabled:opacity-50"
                  >
                    {copied ? <Check className="size-4 text-white stroke-[2.5]" /> : <Copy className="size-4 stroke-[2]" />}
                    <span>{copied ? "Copied" : "Copy Address"}</span>
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>
    </DrawerPortal>
  );
}
